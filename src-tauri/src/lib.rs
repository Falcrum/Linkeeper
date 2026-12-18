mod ai;
mod backup;
mod bridge;
mod browsers;
mod library;
mod linkcheck;
mod model;
mod ops;
mod procs;
mod removals;
mod scan;
mod urlnorm;
mod writeback;

use backup::{Backup, Reason};
use model::Library;
use serde::Serialize;
use std::path::PathBuf;
use tauri::{Emitter, Manager};

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct AppInfo {
    name: String,
    version: String,
    os: &'static str,
    arch: &'static str,
}

/// Ścieżki danych aplikacji w %APPDATA%\com.falcrum.linkeeper.
struct Paths {
    db: PathBuf,
    backups: PathBuf,
}

/// Stan sprawdzania linków: jedno naraz, z możliwością przerwania.
#[derive(Default)]
struct LinkCheckState {
    running: std::sync::atomic::AtomicBool,
    cancel: std::sync::Arc<std::sync::atomic::AtomicBool>,
}

/// Wynik sprawdzenia uznajemy za świeży przez tydzień.
const CHECK_FRESH_MS: i64 = 7 * 24 * 60 * 60 * 1000;

type CmdResult<T> = Result<T, String>;

fn err(e: impl std::fmt::Display) -> String {
    format!("{e:#}")
}

async fn blocking<T: Send + 'static>(f: impl FnOnce() -> anyhow::Result<T> + Send + 'static) -> CmdResult<T> {
    tauri::async_runtime::spawn_blocking(f).await.map_err(err)?.map_err(|e| format!("{e:#}"))
}

/// Codzienna automatyczna kopia: robimy ją, jeśli ostatnia jest starsza niż doba.
const AUTO_BACKUP_EVERY_MS: i64 = 24 * 60 * 60 * 1000;

#[tauri::command]
fn app_info(app: tauri::AppHandle) -> AppInfo {
    let pkg = app.package_info();
    AppInfo {
        name: pkg.name.clone(),
        version: pkg.version.to_string(),
        os: std::env::consts::OS,
        arch: std::env::consts::ARCH,
    }
}

/// Zwraca ostatnio zapisaną bibliotekę (pustą, jeśli nie było jeszcze skanu).
#[tauri::command]
async fn get_library(paths: tauri::State<'_, Paths>) -> CmdResult<Library> {
    let db = paths.db.clone();
    blocking(move || library::load(&library::open(&db)?)).await
}

/// Skanuje wszystkie przeglądarki, zapisuje wynik i zwraca nową bibliotekę.
/// Postęp wysyła zdarzeniami `scan-progress`. Raz na dobę robi przy okazji automatyczną kopię.
#[tauri::command]
async fn scan_browsers(app: tauri::AppHandle, paths: tauri::State<'_, Paths>) -> CmdResult<Library> {
    let (db, backups) = (paths.db.clone(), paths.backups.clone());
    blocking(move || {
        let lib = scan::scan_all(|p| {
            let _ = app.emit("scan-progress", p);
        });
        let mut conn = library::open(&db)?;
        library::store_scan(&mut conn, &lib)?;

        let last = backup::list(&backups)?.first().map(|b| b.created_at).unwrap_or(0);
        if model::now_ms() - last > AUTO_BACKUP_EVERY_MS {
            let profiles = browsers::discover();
            if !profiles.is_empty() && backup::create(&backups, &profiles, Reason::Auto).is_ok() {
                let _ = backup::prune(&backups, backup::KEEP_AUTO);
                let _ = app.emit("backups-changed", ());
            }
        }
        // Zwracamy bibliotekę z nałożonymi zmianami użytkownika.
        library::load(&conn)
    })
    .await
}

/// Dodaje zmianę do historii i zwraca bibliotekę po zmianie.
#[tauri::command]
async fn apply_op(label: String, op: ops::Op, paths: tauri::State<'_, Paths>) -> CmdResult<Library> {
    let db = paths.db.clone();
    blocking(move || {
        let mut conn = library::open(&db)?;
        library::push_op(&mut conn, &label, &op)?;
        library::load(&conn)
    })
    .await
}

#[tauri::command]
async fn undo(paths: tauri::State<'_, Paths>) -> CmdResult<Library> {
    let db = paths.db.clone();
    blocking(move || {
        let conn = library::open(&db)?;
        library::undo(&conn)?;
        library::load(&conn)
    })
    .await
}

#[tauri::command]
async fn redo(paths: tauri::State<'_, Paths>) -> CmdResult<Library> {
    let db = paths.db.clone();
    blocking(move || {
        let conn = library::open(&db)?;
        library::redo(&conn)?;
        library::load(&conn)
    })
    .await
}

#[tauri::command]
async fn ai_key_status() -> CmdResult<ai::KeyStatus> {
    blocking(ai::status).await
}

#[tauri::command]
async fn ai_set_key(key: String) -> CmdResult<ai::KeyStatus> {
    blocking(move || {
        ai::set_key(&key)?;
        ai::status()
    })
    .await
}

#[tauri::command]
async fn ai_clear_key() -> CmdResult<()> {
    blocking(ai::clear_key).await
}

/// Jedno zapytanie do Claude ze ustrukturyzowaną odpowiedzią (JSON wg schematu).
#[tauri::command]
async fn ai_complete(request: ai::CompleteRequest) -> CmdResult<ai::CompleteResponse> {
    ai::complete(request).await.map_err(err)
}

#[tauri::command]
async fn get_link_checks(paths: tauri::State<'_, Paths>) -> CmdResult<Vec<linkcheck::CheckResult>> {
    let db = paths.db.clone();
    blocking(move || library::load_checks(&library::open(&db)?)).await
}

/// Sprawdza unikalne adresy z biblioteki. `only` – tylko te klucze (ponowne sprawdzenie),
/// `force` – także te sprawdzone w ostatnim tygodniu. Postęp: zdarzenia `linkcheck-progress`.
/// Zwraca wszystkie zapisane wyniki.
#[tauri::command]
async fn check_links(
    app: tauri::AppHandle,
    force: bool,
    only: Option<Vec<String>>,
    paths: tauri::State<'_, Paths>,
    state: tauri::State<'_, LinkCheckState>,
) -> CmdResult<Vec<linkcheck::CheckResult>> {
    use std::sync::atomic::Ordering;
    if state.running.swap(true, Ordering::SeqCst) {
        return Err("Sprawdzanie linków już trwa.".into());
    }
    state.cancel.store(false, Ordering::SeqCst);
    let db = paths.db.clone();
    let cancel = state.cancel.clone();

    let result = async {
        let db2 = db.clone();
        let items = blocking(move || {
            let conn = library::open(&db2)?;
            let lib = library::load(&conn)?;
            let fresh: std::collections::HashSet<String> = if force {
                Default::default()
            } else {
                library::load_checks(&conn)?
                    .into_iter()
                    .filter(|c| model::now_ms() - c.checked_at < CHECK_FRESH_MS)
                    .map(|c| c.url_key)
                    .collect()
            };
            let mut seen = std::collections::HashSet::new();
            let items: Vec<(String, String)> = lib
                .nodes
                .into_iter()
                .filter_map(|n| Some((n.url_key?, n.url?)))
                .filter(|(k, _)| match &only {
                    Some(o) => o.contains(k),
                    None => true,
                })
                .filter(|(k, _)| only.is_some() || !fresh.contains(k))
                .filter(|(k, _)| seen.insert(k.clone()))
                .collect();
            Ok(items)
        })
        .await?;

        let results = linkcheck::check_all(items, cancel, |p| {
            let _ = app.emit("linkcheck-progress", p);
        })
        .await
        .map_err(err)?;

        let all = blocking(move || {
            let mut conn = library::open(&db)?;
            library::save_checks(&mut conn, &results)?;
            library::load_checks(&conn)
        })
        .await?;
        Ok::<_, String>(all)
    }
    .await;

    state.running.store(false, Ordering::SeqCst);
    result
}

#[tauri::command]
fn cancel_link_check(state: tauri::State<'_, LinkCheckState>) {
    state.cancel.store(true, std::sync::atomic::Ordering::SeqCst);
}

fn defs_for(keys: &[String]) -> Vec<&'static browsers::BrowserDef> {
    browsers::BROWSERS.iter().filter(|d| keys.iter().any(|k| k == d.id || k == d.name)).collect()
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct CloseResult {
    /// Id przeglądarek, które były uruchomione i zostały zamknięte – do ponownego uruchomienia.
    closed: Vec<String>,
    /// Nazwy przeglądarek, których nie udało się zamknąć.
    still_running: Vec<String>,
}

/// Zamyka przeglądarki (po id lub nazwie): najpierw grzecznie, po kilku sekundach siłą.
#[tauri::command]
async fn close_browsers(browsers: Vec<String>) -> CmdResult<CloseResult> {
    blocking(move || {
        let defs = defs_for(&browsers);
        let pairs: Vec<(&str, &str)> = defs.iter().map(|d| (d.id, d.exe)).collect();
        let was_running = backup::running(&pairs);
        let exes: Vec<&str> = defs.iter().filter(|d| was_running.iter().any(|r| r == d.id)).map(|d| d.exe).collect();
        let left = procs::close(&exes, std::time::Duration::from_secs(8));
        let closed = defs
            .iter()
            .filter(|d| was_running.iter().any(|r| r == d.id) && !left.iter().any(|e| e.eq_ignore_ascii_case(d.exe)))
            .map(|d| d.id.to_string())
            .collect();
        let still_running = defs.iter().filter(|d| left.iter().any(|e| e.eq_ignore_ascii_case(d.exe))).map(|d| d.name.to_string()).collect();
        Ok(CloseResult { closed, still_running })
    })
    .await
}

/// Uruchamia ponownie przeglądarki zamknięte wcześniej przez `close_browsers`.
#[tauri::command]
fn launch_browsers(browsers: Vec<String>) {
    let mut exes: Vec<&str> = defs_for(&browsers).iter().map(|d| d.exe).collect();
    exes.dedup();
    for e in exes {
        procs::launch(e);
    }
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct PlanItem {
    key: String,
    browser: String,
    browser_name: String,
    profile_name: String,
    removed_urls: usize,
    removed_folders: usize,
    updated_urls: usize,
    renamed: usize,
    moved: usize,
    new_folders: usize,
    added: usize,
    running: bool,
    /// Profil nadal istnieje na dysku.
    found: bool,
    /// W tym profilu działa rozszerzenie – można zapisać bez zamykania przeglądarki.
    extension: bool,
    /// Zmiany dla tego profilu czekają już na rozszerzenie.
    queued: bool,
    /// Profil ma synchronizację zakładek z kontem – zapis prosto do pliku zostanie cofnięty.
    account_sync: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct SyncPlan {
    items: Vec<PlanItem>,
    pending_ops: usize,
}

fn build_plan(db: &std::path::Path) -> anyhow::Result<(SyncPlan, std::collections::BTreeMap<String, writeback::Changes>)> {
    let conn = library::open(db)?;
    let (sources, base) = library::load_scan(&conn)?;
    let ops = library::load_ops(&conn)?;
    // Podgląd planu tylko czyta – potwierdzanie zmian robi `library::confirm_applied` po skanie.
    let pending_ops = ops.iter().filter(|o| !o.undone && !o.synced).count();
    let changes = writeback::diff(&base, &ops);
    let seen = bridge::seen_sources(&conn)?;
    let queued = bridge::pending_sources(&conn)?;
    let profiles = browsers::discover();
    let defs: Vec<(&str, &str)> = browsers::BROWSERS.iter().map(|d| (d.id, d.exe)).collect();
    let running = backup::running(&defs);
    let items = changes
        .iter()
        .filter_map(|(key, c)| {
            let s = sources.iter().find(|s| &s.key == key)?;
            Some(PlanItem {
                key: key.clone(),
                browser: s.browser.clone(),
                browser_name: s.browser_name.clone(),
                profile_name: s.profile_name.clone(),
                removed_urls: c.removed_urls,
                removed_folders: c.removed_folders,
                updated_urls: c.set_url.len(),
                renamed: c.set_title.len(),
                moved: c.moves.len(),
                new_folders: c.new_folders.len(),
                added: c.new_urls.len(),
                running: running.iter().any(|r| r == &s.browser),
                found: profiles.iter().any(|p| &p.key() == key),
                extension: seen.contains_key(key) && bridge::supports(s.engine),
                queued: queued.contains(key),
                account_sync: s.engine == model::Engine::Chromium && browsers::chromium::account_sync(std::path::Path::new(&s.bookmarks_path)),
            })
        })
        .collect();
    Ok((SyncPlan { items, pending_ops }, changes))
}

/// Co zostanie zapisane do której przeglądarki (i czy jest teraz uruchomiona).
#[tauri::command]
async fn sync_plan(paths: tauri::State<'_, Paths>) -> CmdResult<SyncPlan> {
    let db = paths.db.clone();
    blocking(move || {
        rescan_if_extension_wrote(&db)?;
        Ok(build_plan(&db)?.0)
    })
    .await
}

/// Rozszerzenie zmieniło zakładki po ostatnim skanie – skanujemy, zanim policzymy różnicę.
fn rescan_if_extension_wrote(db: &std::path::Path) -> anyhow::Result<()> {
    let mut conn = library::open(db)?;
    if bridge::finished_since_scan(&conn)? {
        let lib = scan::scan_all(|_| {});
        library::store_scan(&mut conn, &lib)?;
    }
    Ok(())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct WriteResult {
    key: String,
    browser_name: String,
    profile_name: String,
    ok: bool,
    error: Option<String>,
    removed: usize,
    updated: usize,
    renamed: usize,
    moved: usize,
    folders_created: usize,
    added: usize,
    skipped_urls: usize,
    /// Zmiany, których ponowny odczyt profilu nie potwierdził (np. folder docelowy zniknął).
    unconfirmed: usize,
    /// Przekazane rozszerzeniu – zostanie zastosowane w ciągu ok. 30 s.
    queued: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct WriteReport {
    results: Vec<WriteResult>,
    backup_id: String,
    /// Wszystko zapisane – zmiany oznaczone jako zsynchronizowane.
    synced: bool,
    library: Library,
}

/// Zapisuje oczekujące zmiany do przeglądarek: kopia zapasowa → zapis → ponowny skan.
#[tauri::command]
async fn write_to_browsers(
    app: tauri::AppHandle,
    paths: tauri::State<'_, Paths>,
    via_extension: Option<Vec<String>>,
    skip: Option<Vec<String>>,
) -> CmdResult<WriteReport> {
    let (db, root) = (paths.db.clone(), paths.backups.clone());
    let via: std::collections::HashSet<String> = via_extension.unwrap_or_default().into_iter().collect();
    let skip: std::collections::HashSet<String> = skip.unwrap_or_default().into_iter().collect();
    blocking(move || {
        rescan_if_extension_wrote(&db)?;
        let (mut plan, changes) = build_plan(&db)?;
        // Profile pominięte przez użytkownika: ich zmiany czekają dalej (historia nie jest oznaczana jako zapisana).
        let skipped: Vec<PlanItem> = plan.items.iter().filter(|i| skip.contains(&i.key)).cloned().collect();
        plan.items.retain(|i| !skip.contains(&i.key));
        if plan.items.is_empty() {
            anyhow::bail!(if skipped.is_empty() { "Brak zmian do zapisania." } else { "Wszystkie profile ze zmianami są pominięte." });
        }
        let via_ext = |i: &PlanItem| i.extension && via.contains(&i.key);
        let running: Vec<String> = plan.items.iter().filter(|i| i.running && !via_ext(i)).map(|i| i.browser_name.clone()).collect();
        if !running.is_empty() {
            let mut r = running;
            r.dedup();
            anyhow::bail!("RUNNING:{}", r.join(", "));
        }
        let profiles: Vec<_> = browsers::discover().into_iter().filter(|p| changes.contains_key(&p.key())).collect();
        if profiles.is_empty() {
            anyhow::bail!("Nie znalazłem na dysku żadnego z profili do zapisania – zeskanuj przeglądarki ponownie.");
        }

        // Zapamiętujemy, co usuwamy sami – żeby przy kolejnym skanie nie uznać tego za usunięte ręcznie.
        {
            let conn = library::open(&db)?;
            let (_, base) = library::load_scan(&conn)?;
            let after = ops::apply(base.clone(), &library::load_ops(&conn)?);
            let keys: std::collections::HashSet<&str> = plan.items.iter().map(|i| i.key.as_str()).collect();
            let pick = |ns: &[model::Node]| ns.iter().filter(|n| keys.contains(n.source.as_str())).cloned().collect::<Vec<_>>();
            removals::note_own(&conn, &pick(&base), &pick(&after))?;
        }

        // Kopia PRZED jakąkolwiek zmianą. Bez niej nie zapisujemy niczego.
        let snapshot = backup::create(&root, &profiles, Reason::BeforeWrite)?;
        let _ = app.emit("backups-changed", ());

        let mut results = Vec::new();
        for item in &plan.items {
            let mut res = WriteResult {
                key: item.key.clone(),
                browser_name: item.browser_name.clone(),
                profile_name: item.profile_name.clone(),
                ok: false,
                error: None,
                removed: 0,
                updated: 0,
                renamed: 0,
                moved: 0,
                folders_created: 0,
                added: 0,
                skipped_urls: 0,
                queued: false,
                unconfirmed: 0,
            };
            let backed_up = snapshot.entries.iter().any(|e| e.source_key == item.key);
            let profile = profiles.iter().find(|p| p.key() == item.key);
            let outcome = match (profile, backed_up) {
                (None, _) => Err(anyhow::anyhow!("profil nie istnieje już na dysku")),
                (_, false) => Err(anyhow::anyhow!("nie udało się zrobić kopii zapasowej tego profilu – pominięto")),
                (Some(p), true) if via_ext(item) => {
                    // Przez rozszerzenie: odkładamy zmiany do kolejki, przeglądarka może zostać otwarta.
                    let c = &changes[&item.key];
                    let enqueued = std::fs::read_to_string(&p.bookmarks_path)
                        .map_err(anyhow::Error::from)
                        .and_then(|text| bridge::chromium_ids(&text))
                        .and_then(|ids| bridge::enqueue(&library::open(&db)?, &item.key, bridge::actions(c, &ids)));
                    res.queued = enqueued.is_ok();
                    enqueued.map(|_| writeback::Applied {
                        removed: c.removed_urls,
                        updated: c.set_url.len(),
                        renamed: c.set_title.len(),
                        moved: c.moves.len(),
                        folders_created: c.new_folders.len(),
                        added: c.new_urls.len(),
                        skipped_urls: 0,
                    })
                }
                (Some(p), true) => match p.browser.engine {
                    model::Engine::Chromium => writeback::write_chromium(&p.bookmarks_path, &changes[&item.key]),
                    model::Engine::Gecko => writeback::write_gecko(&p.bookmarks_path, &changes[&item.key]),
                },
            };
            match outcome {
                Ok(a) => {
                    res.ok = true;
                    res.removed = a.removed;
                    res.updated = a.updated;
                    res.renamed = a.renamed;
                    res.moved = a.moved;
                    res.folders_created = a.folders_created;
                    res.added = a.added;
                    res.skipped_urls = a.skipped_urls;
                }
                Err(e) => res.error = Some(format!("{e:#}")),
            }
            results.push(res);
        }

        // Zmiany w kolejce rozszerzenia nie są jeszcze w przeglądarce – historia zostaje „do zapisu”,
        // a po ich zastosowaniu `build_plan` sam ją uporządkuje.
        for item in &skipped {
            results.push(WriteResult {
                key: item.key.clone(),
                browser_name: item.browser_name.clone(),
                profile_name: item.profile_name.clone(),
                ok: false,
                error: Some("pominięto – zmiany czekają na zapis".into()),
                removed: 0,
                updated: 0,
                renamed: 0,
                moved: 0,
                folders_created: 0,
                added: 0,
                skipped_urls: 0,
                queued: false,
                unconfirmed: 0,
            });
        }
        // Potwierdzenie z ponownego odczytu: co z planu nadal różni się od przeglądarek.
        let lib = scan::scan_all(|_| {});
        let mut conn = library::open(&db)?;
        library::store_scan(&mut conn, &lib)?;
        let (fresh_sources, base) = library::load_scan(&conn)?;
        let residual = writeback::diff(&base, &library::load_ops(&conn)?);
        for r in results.iter_mut().filter(|r| r.ok && !r.queued) {
            if let Some(e) = fresh_sources.iter().find(|s| s.key == r.key).and_then(|s| s.error.as_ref()) {
                r.ok = false;
                r.error = Some(format!("nie udało się odczytać profilu po zapisie: {e}"));
                continue;
            }
            r.unconfirmed = residual.get(&r.key).map(writeback::Changes::count).unwrap_or(0);
        }
        let synced = !library::load_ops(&conn)?.iter().any(|o| !o.undone && !o.synced);
        Ok(WriteReport { results, backup_id: snapshot.id, synced, library: library::load(&conn)? })
    })
    .await
}

#[tauri::command]
async fn list_backups(paths: tauri::State<'_, Paths>) -> CmdResult<Vec<Backup>> {
    let root = paths.backups.clone();
    blocking(move || backup::list(&root)).await
}

/// Ręczna kopia wszystkich wykrytych profili.
#[tauri::command]
async fn create_backup(paths: tauri::State<'_, Paths>) -> CmdResult<Backup> {
    let root = paths.backups.clone();
    blocking(move || {
        let profiles = browsers::discover();
        if profiles.is_empty() {
            anyhow::bail!("nie znaleziono żadnej przeglądarki z zakładkami");
        }
        backup::create(&root, &profiles, Reason::Manual)
    })
    .await
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct RestoreResult {
    restored: Vec<String>,
    /// Kopia stanu sprzed przywrócenia – pozwala cofnąć przywrócenie.
    safety_backup_id: Option<String>,
}

/// Przywraca kopię (wszystkie profile albo tylko `only`).
/// Błąd zaczynający się od `RUNNING:` oznacza, że trzeba zamknąć wymienione przeglądarki.
#[tauri::command]
async fn restore_backup(id: String, only: Vec<String>, paths: tauri::State<'_, Paths>) -> CmdResult<RestoreResult> {
    let root = paths.backups.clone();
    blocking(move || {
        let b = backup::load(&root, &id)?;
        let chosen: Vec<_> = b.entries.iter().filter(|e| only.is_empty() || only.contains(&e.source_key)).collect();
        if chosen.is_empty() {
            anyhow::bail!("nic do przywrócenia");
        }

        let defs: Vec<(&str, &str)> = chosen
            .iter()
            .filter_map(|e| browsers::BROWSERS.iter().find(|d| d.id == e.browser))
            .map(|d| (d.name, d.exe))
            .collect();
        let running = backup::running(&defs);
        if !running.is_empty() {
            anyhow::bail!("RUNNING:{}", running.join(", "));
        }

        // Najpierw kopia tego, co jest teraz – żeby przywrócenie dało się cofnąć.
        let keys: Vec<&str> = chosen.iter().map(|e| e.source_key.as_str()).collect();
        let current: Vec<_> = browsers::discover().into_iter().filter(|p| keys.contains(&p.key().as_str())).collect();
        let safety = if current.is_empty() { None } else { Some(backup::create(&root, &current, Reason::BeforeRestore)?) };

        let restored = backup::restore_files(&root, &b, &only)?;
        let _ = backup::prune(&root, backup::KEEP_AUTO);
        Ok(RestoreResult { restored, safety_backup_id: safety.map(|s| s.id) })
    })
    .await
}

#[tauri::command]
async fn delete_backup(id: String, paths: tauri::State<'_, Paths>) -> CmdResult<()> {
    let root = paths.backups.clone();
    blocking(move || backup::delete(&root, &id)).await
}

/// Otwiera folder kopii (konkretnej albo wszystkich) w Eksploratorze.
#[tauri::command]
fn open_backup_folder(id: Option<String>, paths: tauri::State<'_, Paths>) -> CmdResult<()> {
    let dir = match id {
        Some(id) => backup::dir_of(&paths.backups, &id).map_err(err)?,
        None => {
            std::fs::create_dir_all(&paths.backups).map_err(err)?;
            paths.backups.clone()
        }
    };
    std::process::Command::new("explorer").arg(dir).spawn().map_err(err)?;
    Ok(())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ExtensionProfile {
    source_key: String,
    last_seen: i64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ExtensionInfo {
    extension_id: &'static str,
    folder: String,
    profiles: Vec<ExtensionProfile>,
    jobs: Vec<bridge::Job>,
}

/// Stan rozszerzenia: gdzie leży, w których profilach działa, co czeka w kolejce.
#[tauri::command]
async fn extension_info(app: tauri::AppHandle, paths: tauri::State<'_, Paths>) -> CmdResult<ExtensionInfo> {
    let db = paths.db.clone();
    let folder = app.path().resource_dir().map_err(err)?.join("extension");
    blocking(move || {
        let conn = library::open(&db)?;
        let mut profiles: Vec<ExtensionProfile> = bridge::seen_sources(&conn)?.into_iter().map(|(source_key, last_seen)| ExtensionProfile { source_key, last_seen }).collect();
        profiles.sort_by(|a, b| a.source_key.cmp(&b.source_key));
        Ok(ExtensionInfo { extension_id: bridge::EXTENSION_ID, folder: folder.to_string_lossy().trim_start_matches(r"\\?\").to_string(), profiles, jobs: bridge::jobs(&conn, 20)? })
    })
    .await
}

#[tauri::command]
fn open_extension_folder(app: tauri::AppHandle) -> CmdResult<()> {
    let dir = app.path().resource_dir().map_err(err)?.join("extension");
    std::process::Command::new("explorer").arg(dir).spawn().map_err(err)?;
    Ok(())
}

/// Zapisuje plik tekstowy (np. listę zakładek dla czatu AI) w folderze Pobrane i zwraca jego ścieżkę.
#[tauri::command]
fn save_text_file(app: tauri::AppHandle, name: String, content: String) -> CmdResult<String> {
    let safe: String = name.chars().map(|c| if c.is_alphanumeric() || "-_. ".contains(c) { c } else { '_' }).collect();
    let safe = safe.trim_start_matches('.').to_string();
    if safe.is_empty() {
        return Err("nieprawidłowa nazwa pliku".into());
    }
    let dir = app.path().download_dir().or_else(|_| app.path().document_dir()).map_err(err)?;
    std::fs::create_dir_all(&dir).map_err(err)?;
    let path = dir.join(safe);
    std::fs::write(&path, content).map_err(err)?;
    Ok(path.to_string_lossy().into_owned())
}

/// Usuwa wpis o zakładce usuniętej w przeglądarce (użytkownik nie chce jej już widzieć).
#[tauri::command]
async fn forget_removal(source_key: String, url_key: String, paths: tauri::State<'_, Paths>) -> CmdResult<Library> {
    let db = paths.db.clone();
    blocking(move || {
        let conn = library::open(&db)?;
        removals::forget(&conn, &source_key, &url_key)?;
        library::load(&conn)
    })
    .await
}

/// Otwiera Eksplorator z zaznaczonym plikiem.
#[tauri::command]
fn reveal_file(path: String) -> CmdResult<()> {
    let mut cmd = std::process::Command::new("explorer");
    // Eksplorator wymaga „/select,"ścieżka"” w jednym, nieprzerobionym argumencie.
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.raw_arg(format!("/select,\"{path}\""));
    }
    #[cfg(not(windows))]
    cmd.arg(&path);
    cmd.spawn().map_err(err)?;
    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // Przeglądarka uruchomiła nas jako host rozszerzenia – bez okna, rozmowa przez stdin/stdout.
    if bridge::is_host_invocation() {
        bridge::run_host();
        return;
    }
    tauri::Builder::default()
        // Drugie uruchomienie (np. skrót w menu Start) pokazuje już otwarte okno zamiast nowego.
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            if let Some(w) = app.get_webview_window("main") {
                let _ = w.unminimize();
                let _ = w.show();
                let _ = w.set_focus();
            }
        }))
        // Zapamiętuje rozmiar i położenie okna. Widoczność zostawiamy aplikacji – okno pokazuje
        // się dopiero po pierwszym renderze, bez mignięcia pustym tłem.
        .plugin(
            tauri_plugin_window_state::Builder::default()
                .with_state_flags(
                    tauri_plugin_window_state::StateFlags::all()
                        & !tauri_plugin_window_state::StateFlags::VISIBLE
                        & !tauri_plugin_window_state::StateFlags::DECORATIONS,
                )
                .build(),
        )
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .setup(|app| {
            let dir = app.path().app_data_dir()?;
            app.manage(Paths { db: dir.join("library.db"), backups: dir.join("backups") });
            // Rejestracja hosta rozszerzenia (HKCU, bez uprawnień administratora) – w tle.
            std::thread::spawn(move || {
                let _ = bridge::register(&dir);
            });
            app.manage(LinkCheckState::default());
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            app_info,
            save_text_file,
            reveal_file,
            forget_removal,
            get_library,
            scan_browsers,
            apply_op,
            undo,
            redo,
            ai_key_status,
            ai_set_key,
            ai_clear_key,
            ai_complete,
            get_link_checks,
            check_links,
            cancel_link_check,
            sync_plan,
            write_to_browsers,
            close_browsers,
            launch_browsers,
            list_backups,
            create_backup,
            restore_backup,
            delete_backup,
            open_backup_folder,
            extension_info,
            open_extension_folder
        ])
        .run(tauri::generate_context!())
        .expect("błąd podczas uruchamiania aplikacji");
}
