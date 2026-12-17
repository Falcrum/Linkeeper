//! Most do rozszerzenia przeglądarki (Linkeeper Connector).
//!
//! Zapis prosto do pliku `Bookmarks` działa, ale synchronizacja konta Chrome/Edge/Opery nie wie
//! o takiej zmianie i potrafi ją cofnąć – do tego przeglądarka musi być zamknięta.
//! Rozszerzenie stosuje te same zmiany przez API zakładek przeglądarki: bez zamykania i tak,
//! jakby użytkownik zrobił je ręcznie, więc synchronizacja je rozumie.
//!
//! Przepływ: aplikacja odkłada zmiany do kolejki (`ext_jobs`) → przeglądarka co 30 s uruchamia
//! Linkeeper jako „native messaging host” → host rozpoznaje profil po adresach zakładek,
//! przekazuje oczekujące zadania i zapisuje wynik.
use crate::model::{now_ms, Engine};
use crate::writeback::Changes;
use anyhow::{Context, Result};
use rusqlite::{params, Connection, OptionalExtension};
use serde::Serialize;
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};

pub const HOST_NAME: &str = "com.falcrum.linkeeper";
pub const EXTENSION_ID: &str = "dombnjniimipkfkgjklcgfpacnioabjl";
const APP_IDENTIFIER: &str = "com.falcrum.linkeeper";
/// Rozszerzenie uznajemy za zainstalowane w profilu, jeśli odezwało się w tym czasie.
pub const SEEN_WINDOW_MS: i64 = 14 * 24 * 3600 * 1000;
/// Limit wiadomości host → przeglądarka to 1 MB; zostawiamy zapas.
const MAX_ACTIONS_PER_JOB: usize = 2500;

/// Klucze rejestru, w których przeglądarki z rodziny Chromium szukają hostów.
/// Opera, Vivaldi i Brave czytają klucz Chrome.
const REGISTRY_KEYS: &[&str] = &[
    r"HKCU\Software\Google\Chrome\NativeMessagingHosts",
    r"HKCU\Software\Microsoft\Edge\NativeMessagingHosts",
    r"HKCU\Software\Chromium\NativeMessagingHosts",
    r"HKCU\Software\BraveSoftware\Brave-Browser\NativeMessagingHosts",
];

/* ------------------------------- kolejka ------------------------------- */

pub fn migrate(conn: &Connection) -> Result<()> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS ext_profiles (
            source_key TEXT PRIMARY KEY,
            last_seen INTEGER NOT NULL,
            version TEXT
         );
         CREATE TABLE IF NOT EXISTS ext_jobs (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            source_key TEXT NOT NULL,
            payload TEXT NOT NULL,
            actions INTEGER NOT NULL,
            status TEXT NOT NULL,
            created_at INTEGER NOT NULL,
            finished_at INTEGER,
            applied INTEGER,
            errors TEXT
         );",
    )?;
    Ok(())
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Job {
    pub id: i64,
    pub source_key: String,
    pub actions: usize,
    /// `pending` | `done` | `failed` | `superseded`
    pub status: String,
    pub created_at: i64,
    pub finished_at: Option<i64>,
    pub applied: Option<usize>,
    pub errors: Vec<String>,
    /// Zmiany, których przeglądarka nie pozwala rozszerzeniu zrobić (np. Szybkie wybieranie Opery).
    pub skipped: usize,
}

/// Dodaje kolumnę `skipped` (schemat 7).
pub fn migrate_skipped(conn: &Connection) -> Result<()> {
    conn.execute_batch("ALTER TABLE ext_jobs ADD COLUMN skipped INTEGER NOT NULL DEFAULT 0;")?;
    Ok(())
}

/// Czy rozszerzenie zmieniło coś w przeglądarkach po ostatnim skanie – wtedy plan trzeba
/// liczyć od nowego skanu, inaczej te same zmiany poszłyby drugi raz.
pub fn finished_since_scan(conn: &Connection) -> Result<bool> {
    let n: i64 = conn.query_row(
        "SELECT COUNT(*) FROM ext_jobs j JOIN sources s ON s.key = j.source_key
         WHERE j.status IN ('done', 'failed') AND j.finished_at > s.scanned_at",
        [],
        |r| r.get(0),
    )?;
    Ok(n > 0)
}

/// Akcje dla rozszerzenia – identyfikatory takie, jakich używa API zakładek przeglądarki.
pub fn actions(changes: &Changes, ids: &HashMap<String, String>) -> Vec<Value> {
    let map = |id: &str| -> String {
        if id.starts_with(crate::ops::NEW_PREFIX) {
            format!("tmp:{id}")
        } else {
            ids.get(id).cloned().unwrap_or_else(|| id.to_string())
        }
    };
    let mut out = Vec::new();
    for (id, title) in &changes.set_title {
        out.push(json!({ "t": "title", "id": map(id), "title": title }));
    }
    for (id, url) in &changes.set_url {
        out.push(json!({ "t": "url", "id": map(id), "url": url }));
    }
    for f in &changes.new_folders {
        out.push(json!({ "t": "folder", "tmp": map(&f.id), "parent": map(&f.parent), "title": f.title }));
    }
    for u in &changes.new_urls {
        out.push(json!({ "t": "add", "parent": map(&u.parent), "title": u.title, "url": u.url }));
    }
    for (id, parent) in &changes.moves {
        out.push(json!({ "t": "move", "id": map(id), "parent": map(parent) }));
    }
    for id in &changes.remove {
        out.push(json!({ "t": "remove", "id": map(id) }));
    }
    out
}

/// guid → id z pliku `Bookmarks` (API Chromium używa numerycznych id).
pub fn chromium_ids(json_text: &str) -> Result<HashMap<String, String>> {
    let v: Value = serde_json::from_str(json_text).context("plik zakładek nie jest poprawnym JSON-em")?;
    let mut out = HashMap::new();
    fn walk(v: &Value, out: &mut HashMap<String, String>) {
        if let Some(id) = v.get("id").and_then(Value::as_str) {
            if let Some(g) = v.get("guid").and_then(Value::as_str) {
                out.insert(g.to_string(), id.to_string());
            }
            out.insert(id.to_string(), id.to_string());
        }
        if let Some(c) = v.get("children").and_then(Value::as_array) {
            for k in c {
                walk(k, out);
            }
        }
    }
    if let Some(roots) = v.get("roots").and_then(Value::as_object) {
        for r in roots.values() {
            walk(r, &mut out);
        }
    }
    Ok(out)
}

/// Dodaje zadania dla profilu. Starsze oczekujące zadania tego profilu są zbędne – nowe
/// zawiera pełną różnicę względem ostatniego skanu.
pub fn enqueue(conn: &Connection, source_key: &str, actions: Vec<Value>) -> Result<usize> {
    conn.execute("UPDATE ext_jobs SET status = 'superseded', finished_at = ?1 WHERE source_key = ?2 AND status = 'pending'", params![now_ms(), source_key])?;
    let chunks: Vec<&[Value]> = actions.chunks(MAX_ACTIONS_PER_JOB).collect();
    for chunk in &chunks {
        conn.execute(
            "INSERT INTO ext_jobs (source_key, payload, actions, status, created_at) VALUES (?1, ?2, ?3, 'pending', ?4)",
            params![source_key, serde_json::to_string(chunk)?, chunk.len() as i64, now_ms()],
        )?;
    }
    Ok(chunks.len())
}

pub fn jobs(conn: &Connection, limit: usize) -> Result<Vec<Job>> {
    let mut s = conn.prepare("SELECT id, source_key, actions, status, created_at, finished_at, applied, errors, skipped FROM ext_jobs ORDER BY id DESC LIMIT ?1")?;
    let rows = s.query_map([limit as i64], |r| {
        let errors: Option<String> = r.get(7)?;
        Ok(Job {
            id: r.get(0)?,
            source_key: r.get(1)?,
            actions: r.get::<_, i64>(2)? as usize,
            status: r.get(3)?,
            created_at: r.get(4)?,
            finished_at: r.get(5)?,
            applied: r.get::<_, Option<i64>>(6)?.map(|v| v as usize),
            errors: errors.and_then(|e| serde_json::from_str(&e).ok()).unwrap_or_default(),
            skipped: r.get::<_, i64>(8)? as usize,
        })
    })?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

pub fn pending_sources(conn: &Connection) -> Result<HashSet<String>> {
    let mut s = conn.prepare("SELECT DISTINCT source_key FROM ext_jobs WHERE status = 'pending'")?;
    let rows = s.query_map([], |r| r.get(0))?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

/// Profile, w których rozszerzenie odezwało się niedawno.
pub fn seen_sources(conn: &Connection) -> Result<HashMap<String, i64>> {
    let mut s = conn.prepare("SELECT source_key, last_seen FROM ext_profiles WHERE last_seen > ?1")?;
    let rows = s.query_map([now_ms() - SEEN_WINDOW_MS], |r| Ok((r.get(0)?, r.get(1)?)))?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

/* ------------------------- rozpoznawanie profilu ------------------------- */

/// Profil, z którego mówi rozszerzenie: ten, którego adresy zakładek najbardziej pokrywają się
/// z adresami przysłanymi przez rozszerzenie. Podpowiedź z user-agenta rozstrzyga remisy.
pub fn identify(conn: &Connection, urls: &[String], ua: &str) -> Result<Option<String>> {
    let theirs: HashSet<&str> = urls.iter().map(String::as_str).collect();
    let mut s = conn.prepare("SELECT s.key, s.browser, n.url FROM sources s JOIN nodes n ON n.source = s.key WHERE s.engine = 'chromium' AND n.url IS NOT NULL")?;
    let mut per: HashMap<String, (String, HashSet<String>)> = HashMap::new();
    let rows = s.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, String>(2)?)))?;
    for row in rows {
        let (key, browser, url) = row?;
        per.entry(key).or_insert_with(|| (browser, HashSet::new())).1.insert(url);
    }
    let hint = if ua.contains("Edg/") {
        Some("edge")
    } else if ua.contains("OPR/") {
        Some("opera")
    } else {
        None
    };
    let mut best: Option<(f64, String)> = None;
    for (key, (browser, ours)) in per {
        let inter = ours.iter().filter(|u| theirs.contains(u.as_str())).count() as f64;
        let union = (ours.len() + theirs.len()) as f64 - inter;
        if union == 0.0 {
            continue;
        }
        let mut score = inter / union;
        if hint.is_some_and(|h| browser.starts_with(h)) {
            score += 0.05;
        }
        let better = match &best {
            None => true,
            Some((b, _)) => score > *b,
        };
        if better {
            best = Some((score, key));
        }
    }
    Ok(best.filter(|(s, _)| *s >= 0.6).map(|(_, k)| k))
}

/* ------------------------------- host ------------------------------- */

/// Czy ten proces uruchomiła przeglądarka jako host (przekazuje origin rozszerzenia).
pub fn is_host_invocation() -> bool {
    std::env::args().skip(1).any(|a| a.starts_with("chrome-extension://"))
}

pub fn data_dir() -> Option<PathBuf> {
    std::env::var_os("APPDATA").map(|a| PathBuf::from(a).join(APP_IDENTIFIER))
}

fn read_msg(r: &mut impl Read) -> Result<Option<Value>> {
    let mut len = [0u8; 4];
    match r.read_exact(&mut len) {
        Ok(()) => {}
        Err(e) if e.kind() == std::io::ErrorKind::UnexpectedEof => return Ok(None),
        Err(e) => return Err(e.into()),
    }
    let n = u32::from_ne_bytes(len) as usize;
    let mut buf = vec![0; n];
    r.read_exact(&mut buf)?;
    Ok(Some(serde_json::from_slice(&buf)?))
}

fn write_msg(w: &mut impl Write, v: &Value) -> Result<()> {
    let b = serde_json::to_vec(v)?;
    w.write_all(&(b.len() as u32).to_ne_bytes())?;
    w.write_all(&b)?;
    w.flush()?;
    Ok(())
}

/// Obsługa jednej rozmowy z rozszerzeniem (wydzielona od stdin/stdout – dla testów).
pub fn serve(db: &Path, input: &mut impl Read, output: &mut impl Write) -> Result<()> {
    let conn = crate::library::open(db)?;
    conn.busy_timeout(std::time::Duration::from_secs(5))?;
    let Some(hello) = read_msg(input)? else { return Ok(()) };
    let urls: Vec<String> = hello.get("urls").and_then(Value::as_array).map(|a| a.iter().filter_map(|u| u.as_str().map(str::to_string)).collect()).unwrap_or_default();
    let ua = hello.get("ua").and_then(Value::as_str).unwrap_or_default();
    let version = hello.get("version").and_then(Value::as_str).unwrap_or_default();

    let Some(source) = identify(&conn, &urls, ua)? else {
        write_msg(output, &json!({ "type": "welcome", "profile": null, "jobs": 0 }))?;
        return Ok(());
    };
    conn.execute(
        "INSERT INTO ext_profiles (source_key, last_seen, version) VALUES (?1, ?2, ?3)
         ON CONFLICT(source_key) DO UPDATE SET last_seen = excluded.last_seen, version = excluded.version",
        params![source, now_ms(), version],
    )?;
    let profile: Option<String> = conn
        .query_row("SELECT browser_name || ' · ' || profile_name FROM sources WHERE key = ?1", [&source], |r| r.get(0))
        .optional()?;
    let pending: Vec<(i64, String)> = {
        let mut s = conn.prepare("SELECT id, payload FROM ext_jobs WHERE source_key = ?1 AND status = 'pending' ORDER BY id")?;
        let rows = s.query_map([&source], |r| Ok((r.get(0)?, r.get(1)?)))?;
        rows.collect::<rusqlite::Result<_>>()?
    };
    write_msg(output, &json!({ "type": "welcome", "profile": profile, "jobs": pending.len() }))?;

    for (id, payload) in pending {
        let actions: Value = serde_json::from_str(&payload)?;
        write_msg(output, &json!({ "type": "job", "jobId": id, "actions": actions }))?;
        let Some(done) = read_msg(input)? else { break };
        if done.get("type").and_then(Value::as_str) != Some("done") {
            break;
        }
        let ok = done.get("ok").and_then(Value::as_bool).unwrap_or(false);
        let applied = done.get("applied").and_then(Value::as_i64).unwrap_or(0);
        let skipped = done.get("skipped").and_then(Value::as_i64).unwrap_or(0);
        let errors = done.get("errors").cloned().unwrap_or(json!([]));
        conn.execute(
            "UPDATE ext_jobs SET status = ?1, finished_at = ?2, applied = ?3, errors = ?4, skipped = ?5 WHERE id = ?6",
            params![if ok { "done" } else { "failed" }, now_ms(), applied, errors.to_string(), skipped, id],
        )?;
        write_msg(output, &json!({ "type": "ack", "jobId": id }))?;
    }
    Ok(())
}

/// Punkt wejścia, gdy przeglądarka uruchomi Linkeeper jako host.
pub fn run_host() {
    let Some(dir) = data_dir() else { return };
    let mut stdin = std::io::stdin().lock();
    let mut stdout = std::io::stdout().lock();
    if let Err(e) = serve(&dir.join("library.db"), &mut stdin, &mut stdout) {
        let _ = std::fs::write(dir.join("native-host-error.log"), format!("{e:#}"));
    }
}

/* ----------------------------- rejestracja ----------------------------- */

/// Zapisuje manifest hosta i rejestruje go dla przeglądarek Chromium (tylko HKCU).
/// Wywoływane przy każdym starcie aplikacji – ścieżka do exe może się zmienić po aktualizacji.
pub fn register(data_dir: &Path) -> Result<PathBuf> {
    let exe = std::env::current_exe()?;
    let dir = data_dir.join("native-host");
    std::fs::create_dir_all(&dir)?;
    let manifest = dir.join(format!("{HOST_NAME}.json"));
    let body = json!({
        "name": HOST_NAME,
        "description": "Linkeeper desktop app",
        "path": exe,
        "type": "stdio",
        "allowed_origins": [format!("chrome-extension://{EXTENSION_ID}/")],
    });
    let text = serde_json::to_string_pretty(&body)?;
    if std::fs::read_to_string(&manifest).ok().as_deref() != Some(text.as_str()) {
        std::fs::write(&manifest, text)?;
    }
    let path = manifest.to_string_lossy().to_string();
    for key in REGISTRY_KEYS {
        crate::procs::run_hidden("reg", &["add", &format!(r"{key}\{HOST_NAME}"), "/ve", "/t", "REG_SZ", "/d", &path, "/f"]);
    }
    Ok(manifest)
}

/// Rozszerzenie działa tylko w przeglądarkach z rodziny Chromium.
pub fn supports(engine: Engine) -> bool {
    engine == Engine::Chromium
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::writeback::NewFolder;

    fn frame(v: Value) -> Vec<u8> {
        let b = serde_json::to_vec(&v).unwrap();
        let mut out = (b.len() as u32).to_ne_bytes().to_vec();
        out.extend(b);
        out
    }

    fn read_all(mut bytes: &[u8]) -> Vec<Value> {
        let mut out = Vec::new();
        while let Some(v) = read_msg(&mut bytes).unwrap() {
            out.push(v);
        }
        out
    }

    #[test]
    fn actions_map_guids_to_api_ids_and_temp_folders() {
        let ch = Changes {
            set_title: [("g-a".to_string(), "Meteo".to_string())].into(),
            new_folders: vec![NewFolder { id: "new:Pogoda".into(), parent: "g-bar".into(), title: "Pogoda".into() }],
            moves: vec![("g-a".into(), "new:Pogoda".into())],
            remove: vec!["g-old".into()],
            ..Default::default()
        };
        let ids: HashMap<String, String> = [("g-a", "7"), ("g-bar", "1"), ("g-old", "9")].iter().map(|(a, b)| (a.to_string(), b.to_string())).collect();
        let a = actions(&ch, &ids);
        assert_eq!(a[0], json!({ "t": "title", "id": "7", "title": "Meteo" }));
        assert_eq!(a[1], json!({ "t": "folder", "tmp": "tmp:new:Pogoda", "parent": "1", "title": "Pogoda" }));
        assert_eq!(a[2], json!({ "t": "move", "id": "7", "parent": "tmp:new:Pogoda" }));
        assert_eq!(a[3], json!({ "t": "remove", "id": "9" }));
    }

    #[test]
    fn chromium_ids_reads_guids() {
        let json = include_str!("../tests/fixtures/chromium_bookmarks.json");
        let ids = chromium_ids(json).unwrap();
        assert!(ids.len() >= 7);
        assert!(ids.values().all(|v| v.parse::<u64>().is_ok()));
    }

    fn seeded() -> (tempfile::TempDir, PathBuf) {
        let dir = tempfile::tempdir().unwrap();
        let db = dir.path().join("library.db");
        let conn = crate::library::open(&db).unwrap();
        conn.execute_batch(
            "INSERT INTO sources VALUES ('chrome:Default','chrome','Google Chrome','chromium','Osobisty','Default','x',0,NULL,0);
             INSERT INTO sources VALUES ('edge:Default','edge','Microsoft Edge','chromium','Domyślny','Default','y',0,NULL,1);
             INSERT INTO nodes VALUES ('chrome:Default/a','chrome:Default',NULL,'url','A','https://a.pl/',NULL,0,0,NULL,0);
             INSERT INTO nodes VALUES ('chrome:Default/b','chrome:Default',NULL,'url','B','https://b.pl/',NULL,0,1,NULL,1);
             INSERT INTO nodes VALUES ('chrome:Default/c','chrome:Default',NULL,'url','C','https://c.pl/',NULL,0,2,NULL,2);
             INSERT INTO nodes VALUES ('edge:Default/x','edge:Default',NULL,'url','X','https://x.pl/',NULL,0,0,NULL,3);",
        )
        .unwrap();
        (dir, db)
    }

    #[test]
    fn identify_picks_best_overlap_and_refuses_strangers() {
        let (_d, db) = seeded();
        let conn = crate::library::open(&db).unwrap();
        let urls = |v: &[&str]| v.iter().map(|s| s.to_string()).collect::<Vec<_>>();
        assert_eq!(identify(&conn, &urls(&["https://a.pl/", "https://b.pl/", "https://c.pl/"]), "Chrome").unwrap().as_deref(), Some("chrome:Default"));
        assert_eq!(identify(&conn, &urls(&["https://x.pl/"]), "Edg/140").unwrap().as_deref(), Some("edge:Default"));
        assert_eq!(identify(&conn, &urls(&["https://zzz.pl/"]), "").unwrap(), None);
    }

    #[test]
    fn serve_hands_out_pending_jobs_and_records_results() {
        let (_d, db) = seeded();
        {
            let conn = crate::library::open(&db).unwrap();
            enqueue(&conn, "chrome:Default", vec![json!({ "t": "remove", "id": "1" })]).unwrap();
            // Nowsze zadanie zastępuje starsze.
            enqueue(&conn, "chrome:Default", vec![json!({ "t": "remove", "id": "2" })]).unwrap();
        }
        let mut input = frame(json!({ "type": "hello", "ua": "Chrome", "version": "1.0.0", "urls": ["https://a.pl/", "https://b.pl/", "https://c.pl/"] }));
        let conn = crate::library::open(&db).unwrap();
        let id: i64 = conn.query_row("SELECT id FROM ext_jobs WHERE status = 'pending'", [], |r| r.get(0)).unwrap();
        input.extend(frame(json!({ "type": "done", "jobId": id, "ok": true, "applied": 1, "skipped": 2, "errors": [] })));
        assert!(!finished_since_scan(&conn).unwrap());
        let mut out = Vec::new();
        serve(&db, &mut input.as_slice(), &mut out).unwrap();

        let msgs = read_all(&out);
        assert_eq!(msgs[0]["type"], "welcome");
        assert_eq!(msgs[0]["jobs"], 1);
        assert_eq!(msgs[0]["profile"], "Google Chrome · Osobisty");
        assert_eq!(msgs[1]["actions"][0]["id"], "2");
        assert_eq!(msgs[2]["type"], "ack");

        let all = jobs(&conn, 10).unwrap();
        assert_eq!(all.iter().map(|j| j.status.as_str()).collect::<Vec<_>>(), vec!["done", "superseded"]);
        assert_eq!(all[0].skipped, 2);
        // Rozszerzenie zmieniło przeglądarkę po skanie – plan trzeba liczyć od nowego skanu.
        assert!(finished_since_scan(&conn).unwrap());
        assert!(seen_sources(&conn).unwrap().contains_key("chrome:Default"));
        assert!(pending_sources(&conn).unwrap().is_empty());
    }

    #[test]
    fn serve_tells_unknown_profiles_there_is_nothing() {
        let (_d, db) = seeded();
        let input = frame(json!({ "type": "hello", "urls": ["https://nope.pl/"] }));
        let mut out = Vec::new();
        serve(&db, &mut input.as_slice(), &mut out).unwrap();
        let msgs = read_all(&out);
        assert_eq!(msgs, vec![json!({ "type": "welcome", "profile": null, "jobs": 0 })]);
    }
}
