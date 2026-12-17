//! Kopie zapasowe plików zakładek przeglądarek.
//!
//! Zasada: Linkeeper niczego nie zmienia w przeglądarce, zanim nie zrobi kopii.
//! Każda kopia to katalog `backups/<id>/` z plikami profili i `manifest.json`.
//!
//! - Chromium: kopia 1:1 pliku `Bookmarks`.
//! - Gecko: spójny snapshot `places.sqlite` (z uwzględnieniem WAL) przez `VACUUM INTO`.
//!
//! Przywrócenie samo w sobie też jest zmianą, więc najpierw robi kopię bieżącego stanu.
use crate::browsers::{chromium, gecko, FoundProfile};
use crate::model::{now_ms, Engine, NodeKind};
use anyhow::{bail, Context, Result};
use rusqlite::Connection;
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

/// Ile automatycznych kopii trzymamy (ręczne nie są usuwane automatycznie).
pub const KEEP_AUTO: usize = 20;
const MANIFEST: &str = "manifest.json";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum Reason {
    /// Utworzona przez użytkownika.
    Manual,
    /// Codzienna kopia przy skanowaniu.
    Auto,
    /// Przed zapisem zmian do przeglądarek.
    BeforeWrite,
    /// Przed przywróceniem innej kopii.
    BeforeRestore,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Entry {
    pub source_key: String,
    pub browser: String,
    pub browser_name: String,
    pub profile_name: String,
    pub engine: Engine,
    /// Skąd plik pochodzi – tam wraca przy przywracaniu.
    pub original_path: String,
    /// Nazwa pliku w katalogu kopii.
    pub file: String,
    pub bytes: u64,
    pub bookmarks: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Backup {
    pub id: String,
    pub created_at: i64,
    pub reason: Reason,
    pub entries: Vec<Entry>,
    pub total_bytes: u64,
    /// Profile, których nie udało się skopiować (klucz → błąd).
    #[serde(default)]
    pub failed: Vec<(String, String)>,
}

/// Tworzy kopię wskazanych profili w `root/<id>/`.
pub fn create(root: &Path, profiles: &[FoundProfile], reason: Reason) -> Result<Backup> {
    let created_at = now_ms();
    let id = format!("{created_at}-{}", reason_slug(reason));
    let dir = root.join(&id);
    std::fs::create_dir_all(&dir).with_context(|| format!("nie można utworzyć {}", dir.display()))?;

    let mut entries = Vec::new();
    let mut failed = Vec::new();
    for (i, p) in profiles.iter().enumerate() {
        let file = format!("{i:02}-{}-{}", p.browser.id, file_name_for(p.browser.engine));
        match snapshot(p, &dir.join(&file)) {
            Ok((bytes, bookmarks)) => entries.push(Entry {
                source_key: p.key(),
                browser: p.browser.id.into(),
                browser_name: p.browser.name.into(),
                profile_name: p.display_name.clone(),
                engine: p.browser.engine,
                original_path: p.bookmarks_path.display().to_string(),
                file,
                bytes,
                bookmarks,
            }),
            Err(e) => failed.push((p.key(), format!("{e:#}"))),
        }
    }
    if entries.is_empty() && !profiles.is_empty() {
        let _ = std::fs::remove_dir_all(&dir);
        bail!("nie udało się skopiować żadnego profilu: {failed:?}");
    }

    let backup = Backup { total_bytes: entries.iter().map(|e| e.bytes).sum(), id, created_at, reason, entries, failed };
    std::fs::write(dir.join(MANIFEST), serde_json::to_vec_pretty(&backup)?)?;
    Ok(backup)
}

fn file_name_for(engine: Engine) -> &'static str {
    match engine {
        Engine::Chromium => "Bookmarks",
        Engine::Gecko => "places.sqlite",
    }
}

fn reason_slug(r: Reason) -> &'static str {
    match r {
        Reason::Manual => "manual",
        Reason::Auto => "auto",
        Reason::BeforeWrite => "before-write",
        Reason::BeforeRestore => "before-restore",
    }
}

/// Kopiuje plik profilu do `dest`, zwraca (rozmiar, liczba zakładek).
/// Liczenie zakładek jest jednocześnie sprawdzeniem, że kopia da się odczytać.
fn snapshot(p: &FoundProfile, dest: &Path) -> Result<(u64, usize)> {
    let count = match p.browser.engine {
        Engine::Chromium => {
            std::fs::copy(&p.bookmarks_path, dest).with_context(|| format!("kopiowanie {}", p.bookmarks_path.display()))?;
            let nodes = chromium::read_file(&p.key(), dest)?;
            nodes.iter().filter(|n| n.kind == NodeKind::Url).count()
        }
        Engine::Gecko => {
            snapshot_sqlite(&p.bookmarks_path, dest)?;
            let conn = Connection::open(dest)?;
            let nodes = gecko::read_conn(&p.key(), &conn)?;
            nodes.iter().filter(|n| n.kind == NodeKind::Url).count()
        }
    };
    Ok((std::fs::metadata(dest)?.len(), count))
}

/// Spójna kopia bazy SQLite, także gdy przeglądarka jest otwarta:
/// kopiujemy plik + WAL do katalogu tymczasowego, a potem `VACUUM INTO` składa jeden plik.
fn snapshot_sqlite(src: &Path, dest: &Path) -> Result<()> {
    let tmp = tempdir_in_temp()?;
    let result = (|| -> Result<()> {
        let db = tmp.join("places.sqlite");
        std::fs::copy(src, &db).with_context(|| format!("kopiowanie {}", src.display()))?;
        let wal = sibling(src, "-wal");
        if wal.is_file() {
            std::fs::copy(&wal, sibling(&db, "-wal"))?;
        }
        let conn = Connection::open(&db)?;
        let dest_str = dest.to_str().context("niepoprawna ścieżka kopii")?;
        conn.execute("VACUUM INTO ?1", [dest_str])?;
        Ok(())
    })();
    let _ = std::fs::remove_dir_all(&tmp);
    result
}

fn sibling(path: &Path, suffix: &str) -> PathBuf {
    let mut s = path.as_os_str().to_owned();
    s.push(suffix);
    PathBuf::from(s)
}

fn tempdir_in_temp() -> Result<PathBuf> {
    let dir = std::env::temp_dir().join(format!("linkeeper-bak-{}-{}", std::process::id(), now_ms()));
    std::fs::create_dir_all(&dir)?;
    Ok(dir)
}

/// Lista kopii, od najnowszej.
pub fn list(root: &Path) -> Result<Vec<Backup>> {
    let mut out = Vec::new();
    let Ok(rd) = std::fs::read_dir(root) else { return Ok(out) };
    for entry in rd.flatten() {
        let manifest = entry.path().join(MANIFEST);
        if let Ok(bytes) = std::fs::read(&manifest) {
            if let Ok(b) = serde_json::from_slice::<Backup>(&bytes) {
                out.push(b);
            }
        }
    }
    out.sort_by_key(|b| std::cmp::Reverse(b.created_at));
    Ok(out)
}

pub fn dir_of(root: &Path, id: &str) -> Result<PathBuf> {
    // Ochrona przed `..` i ścieżkami absolutnymi w id.
    if id.is_empty() || id.contains(['/', '\\', ':']) || id.contains("..") {
        bail!("niepoprawny identyfikator kopii");
    }
    let dir = root.join(id);
    if !dir.join(MANIFEST).is_file() {
        bail!("nie ma kopii {id}");
    }
    Ok(dir)
}

pub fn load(root: &Path, id: &str) -> Result<Backup> {
    let dir = dir_of(root, id)?;
    Ok(serde_json::from_slice(&std::fs::read(dir.join(MANIFEST))?)?)
}

pub fn delete(root: &Path, id: &str) -> Result<()> {
    let dir = dir_of(root, id)?;
    std::fs::remove_dir_all(dir)?;
    Ok(())
}

/// Usuwa najstarsze kopie automatyczne ponad limit. Ręcznych nie rusza.
pub fn prune(root: &Path, keep_auto: usize) -> Result<usize> {
    let mut removed = 0;
    let autos: Vec<_> = list(root)?.into_iter().filter(|b| b.reason != Reason::Manual).collect();
    for b in autos.iter().skip(keep_auto) {
        if delete(root, &b.id).is_ok() {
            removed += 1;
        }
    }
    Ok(removed)
}

/// Przywraca wybrane wpisy kopii (wszystkie, gdy `only` jest puste) na ich oryginalne miejsca.
/// Wywołujący musi wcześniej upewnić się, że przeglądarki są zamknięte, i zrobić kopię bieżącego stanu.
pub fn restore_files(root: &Path, backup: &Backup, only: &[String]) -> Result<Vec<String>> {
    let dir = dir_of(root, &backup.id)?;
    let mut restored = Vec::new();
    for e in backup.entries.iter().filter(|e| only.is_empty() || only.contains(&e.source_key)) {
        let src = dir.join(&e.file);
        let target = PathBuf::from(&e.original_path);
        if !src.is_file() {
            bail!("brak pliku kopii {}", src.display());
        }
        if let Some(parent) = target.parent() {
            if !parent.is_dir() {
                bail!("profil {} już nie istnieje ({})", e.profile_name, parent.display());
            }
        }
        // Zapis atomowy: najpierw plik obok, potem podmiana.
        let tmp = sibling(&target, ".linkeeper-restore");
        std::fs::copy(&src, &tmp).with_context(|| format!("zapis {}", tmp.display()))?;
        if e.engine == Engine::Gecko {
            // Stary WAL nałożyłby się na przywróconą bazę i ją uszkodził.
            for suffix in ["-wal", "-shm"] {
                let f = sibling(&target, suffix);
                if f.exists() {
                    std::fs::remove_file(&f).with_context(|| format!("usuwanie {}", f.display()))?;
                }
            }
        }
        std::fs::rename(&tmp, &target).with_context(|| format!("podmiana {}", target.display()))?;
        restored.push(e.source_key.clone());
    }
    Ok(restored)
}

/// Które z podanych przeglądarek są teraz uruchomione (po nazwie procesu).
pub fn running(defs: &[(&str, &str)]) -> Vec<String> {
    let procs = process_names();
    let mut out: Vec<String> = defs
        .iter()
        .filter(|(_, exe)| procs.iter().any(|p| p.eq_ignore_ascii_case(exe)))
        .map(|(name, _)| name.to_string())
        .collect();
    out.dedup();
    out
}

#[cfg(windows)]
pub(crate) fn process_names() -> Vec<String> {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    let Ok(out) = std::process::Command::new("tasklist")
        .args(["/FO", "CSV", "/NH"])
        .creation_flags(CREATE_NO_WINDOW)
        .output()
    else {
        return Vec::new();
    };
    String::from_utf8_lossy(&out.stdout)
        .lines()
        .filter_map(|l| l.split(',').next())
        .map(|s| s.trim_matches('"').to_string())
        .collect()
}

#[cfg(not(windows))]
pub(crate) fn process_names() -> Vec<String> {
    Vec::new()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::browsers::BROWSERS;

    fn def(id: &str) -> &'static crate::browsers::BrowserDef {
        BROWSERS.iter().find(|b| b.id == id).unwrap()
    }

    fn make_firefox_db(path: &Path, title: &str) {
        let c = Connection::open(path).unwrap();
        c.execute_batch(&format!(
            "PRAGMA journal_mode=WAL;
             CREATE TABLE moz_places (id INTEGER PRIMARY KEY, url TEXT, title TEXT);
             CREATE TABLE moz_bookmarks (id INTEGER PRIMARY KEY, type INTEGER, fk INTEGER, parent INTEGER,
                position INTEGER, title TEXT, dateAdded INTEGER, guid TEXT);
             INSERT INTO moz_places VALUES (1,'https://www.ventusky.com/','Ventusky');
             INSERT INTO moz_bookmarks VALUES
               (1,2,NULL,0,0,'',0,'root________'),
               (3,2,NULL,1,0,'toolbar',0,'toolbar_____'),
               (11,1,1,3,0,'{title}',0,'bmVentusky0');"
        ))
        .unwrap();
        // Połączenie zostaje otwarte w teście wywołującym tylko na czas zapisu.
    }

    fn setup() -> (tempfile::TempDir, Vec<FoundProfile>) {
        let tmp = tempfile::tempdir().unwrap();
        let chrome_dir = tmp.path().join("chrome/Default");
        let ff_dir = tmp.path().join("ff/abc.default");
        std::fs::create_dir_all(&chrome_dir).unwrap();
        std::fs::create_dir_all(&ff_dir).unwrap();
        std::fs::write(chrome_dir.join("Bookmarks"), include_str!("../tests/fixtures/chromium_bookmarks.json")).unwrap();
        make_firefox_db(&ff_dir.join("places.sqlite"), "Ventusky");
        let profiles = vec![
            FoundProfile { browser: def("chrome"), dir_name: "Default".into(), display_name: "Kamil".into(), bookmarks_path: chrome_dir.join("Bookmarks") },
            FoundProfile { browser: def("firefox"), dir_name: "abc.default".into(), display_name: "default".into(), bookmarks_path: ff_dir.join("places.sqlite") },
        ];
        (tmp, profiles)
    }

    #[test]
    fn create_list_and_count() {
        let (tmp, profiles) = setup();
        let root = tmp.path().join("backups");
        let b = create(&root, &profiles, Reason::Manual).unwrap();
        assert_eq!(b.entries.len(), 2);
        assert_eq!(b.entries[0].bookmarks, 3);
        assert_eq!(b.entries[1].bookmarks, 1);
        assert!(b.failed.is_empty());
        assert_eq!(list(&root).unwrap(), vec![b]);
    }

    #[test]
    fn restore_brings_back_original_content() {
        let (tmp, profiles) = setup();
        let root = tmp.path().join("backups");
        let b = create(&root, &profiles, Reason::BeforeWrite).unwrap();

        // „Zmiana” w przeglądarkach po zrobieniu kopii.
        std::fs::write(&profiles[0].bookmarks_path, r#"{"roots":{}}"#).unwrap();
        std::fs::remove_file(&profiles[1].bookmarks_path).unwrap();
        let _ = std::fs::remove_file(sibling(&profiles[1].bookmarks_path, "-wal"));
        let _ = std::fs::remove_file(sibling(&profiles[1].bookmarks_path, "-shm"));
        make_firefox_db(&profiles[1].bookmarks_path, "ZMIENIONE");

        let restored = restore_files(&root, &b, &[]).unwrap();
        assert_eq!(restored.len(), 2);

        let chrome = chromium::read_file("c", &profiles[0].bookmarks_path).unwrap();
        assert_eq!(chrome.iter().filter(|n| n.kind == NodeKind::Url).count(), 3);
        let ff = gecko::read_conn("f", &Connection::open(&profiles[1].bookmarks_path).unwrap()).unwrap();
        assert!(ff.iter().any(|n| n.title == "Ventusky"));
        assert!(!ff.iter().any(|n| n.title == "ZMIENIONE"));
    }

    #[test]
    fn restore_only_selected_sources() {
        let (tmp, profiles) = setup();
        let root = tmp.path().join("backups");
        let b = create(&root, &profiles, Reason::Manual).unwrap();
        std::fs::write(&profiles[0].bookmarks_path, "zmienione").unwrap();
        let restored = restore_files(&root, &b, &["firefox:abc.default".into()]).unwrap();
        assert_eq!(restored, vec!["firefox:abc.default".to_string()]);
        assert_eq!(std::fs::read_to_string(&profiles[0].bookmarks_path).unwrap(), "zmienione");
    }

    #[test]
    fn prune_keeps_manual_and_newest_auto() {
        let (tmp, profiles) = setup();
        let root = tmp.path().join("backups");
        let manual = create(&root, &profiles[..1], Reason::Manual).unwrap();
        for _ in 0..4 {
            std::thread::sleep(std::time::Duration::from_millis(3));
            create(&root, &profiles[..1], Reason::Auto).unwrap();
        }
        assert_eq!(prune(&root, 2).unwrap(), 2);
        let left = list(&root).unwrap();
        assert_eq!(left.len(), 3);
        assert!(left.iter().any(|b| b.id == manual.id));
    }

    #[test]
    fn rejects_path_traversal_ids() {
        let tmp = tempfile::tempdir().unwrap();
        assert!(dir_of(tmp.path(), "../etc").is_err());
        assert!(dir_of(tmp.path(), "C:\\Windows").is_err());
        assert!(delete(tmp.path(), "").is_err());
    }
}
