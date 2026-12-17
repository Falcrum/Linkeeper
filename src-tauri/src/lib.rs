mod ai;
mod backup;
mod browsers;
mod library;
mod model;
mod ops;
mod scan;
mod urlnorm;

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
        library::replace_all(&mut conn, &lib)?;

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

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .setup(|app| {
            let dir = app.path().app_data_dir()?;
            app.manage(Paths { db: dir.join("library.db"), backups: dir.join("backups") });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            app_info,
            get_library,
            scan_browsers,
            apply_op,
            undo,
            redo,
            ai_key_status,
            ai_set_key,
            ai_clear_key,
            ai_complete,
            list_backups,
            create_backup,
            restore_backup,
            delete_backup,
            open_backup_folder
        ])
        .run(tauri::generate_context!())
        .expect("błąd podczas uruchamiania aplikacji");
}
