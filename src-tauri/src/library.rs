//! Biblioteka główna – lokalna baza SQLite z ostatnim skanem wszystkich przeglądarek.
//!
//! Dzięki niej aplikacja startuje od razu z danymi, a kolejne fazy (duplikaty, reorganizacja)
//! pracują na jednym, spójnym zbiorze zamiast na plikach przeglądarek.
use crate::model::{now_ms, Engine, Library, Node, NodeKind, Source};
use crate::linkcheck::{CheckResult, Status};
use crate::ops::{Op, OpRecord};
use anyhow::Result;
use rusqlite::{params, Connection};
use std::path::Path;

const SCHEMA_VERSION: i64 = 7;

pub fn open(path: &Path) -> Result<Connection> {
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir)?;
    }
    let conn = Connection::open(path)?;
    conn.pragma_update(None, "journal_mode", "WAL")?;
    conn.pragma_update(None, "foreign_keys", "ON")?;
    migrate(&conn)?;
    Ok(conn)
}

fn migrate(conn: &Connection) -> Result<()> {
    let v: i64 = conn.pragma_query_value(None, "user_version", |r| r.get(0))?;
    if v < 1 {
        conn.execute_batch(
            "CREATE TABLE IF NOT EXISTS sources (
                key TEXT PRIMARY KEY,
                browser TEXT NOT NULL,
                browser_name TEXT NOT NULL,
                engine TEXT NOT NULL,
                profile_name TEXT NOT NULL,
                profile_dir TEXT NOT NULL,
                bookmarks_path TEXT NOT NULL,
                scanned_at INTEGER NOT NULL,
                error TEXT,
                ord INTEGER NOT NULL
             );
             CREATE TABLE IF NOT EXISTS nodes (
                id TEXT PRIMARY KEY,
                source TEXT NOT NULL REFERENCES sources(key) ON DELETE CASCADE,
                parent_id TEXT,
                kind TEXT NOT NULL,
                title TEXT NOT NULL,
                url TEXT,
                url_key TEXT,
                date_added INTEGER,
                position INTEGER NOT NULL,
                root TEXT,
                ord INTEGER NOT NULL
             );
             CREATE INDEX IF NOT EXISTS nodes_source ON nodes(source);
             CREATE INDEX IF NOT EXISTS nodes_url_key ON nodes(url_key);",
        )?;
    }
    if v < 2 {
        conn.execute_batch(
            "CREATE TABLE IF NOT EXISTS ops (
                seq INTEGER PRIMARY KEY AUTOINCREMENT,
                label TEXT NOT NULL,
                payload TEXT NOT NULL,
                created_at INTEGER NOT NULL,
                undone INTEGER NOT NULL DEFAULT 0
             );",
        )?;
    }
    if v < 3 {
        conn.execute_batch(
            "CREATE TABLE IF NOT EXISTS link_checks (
                url_key TEXT PRIMARY KEY,
                url TEXT NOT NULL,
                status TEXT NOT NULL,
                code INTEGER,
                final_url TEXT,
                reason TEXT NOT NULL,
                checked_at INTEGER NOT NULL
             );",
        )?;
    }
    if v < 4 {
        conn.execute_batch("ALTER TABLE ops ADD COLUMN synced INTEGER NOT NULL DEFAULT 0;")?;
    }
    if v < 5 {
        crate::bridge::migrate(conn)?;
    }
    if v < 6 {
        crate::removals::migrate(conn)?;
    }
    if v < 7 {
        crate::bridge::migrate_skipped(conn)?;
    }
    conn.pragma_update(None, "user_version", SCHEMA_VERSION)?;
    Ok(())
}

/// Zastępuje całą zawartość biblioteki wynikiem nowego skanu (w jednej transakcji).
pub fn replace_all(conn: &mut Connection, lib: &Library) -> Result<()> {
    let tx = conn.transaction()?;
    tx.execute("DELETE FROM nodes", [])?;
    tx.execute("DELETE FROM sources", [])?;
    {
        let mut s = tx.prepare(
            "INSERT INTO sources (key, browser, browser_name, engine, profile_name, profile_dir, bookmarks_path, scanned_at, error, ord)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
        )?;
        for (i, src) in lib.sources.iter().enumerate() {
            s.execute(params![
                src.key,
                src.browser,
                src.browser_name,
                engine_str(src.engine),
                src.profile_name,
                src.profile_dir,
                src.bookmarks_path,
                src.scanned_at,
                src.error,
                i as i64
            ])?;
        }
        let mut n = tx.prepare(
            "INSERT OR REPLACE INTO nodes (id, source, parent_id, kind, title, url, url_key, date_added, position, root, ord)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)",
        )?;
        for (i, node) in lib.nodes.iter().enumerate() {
            n.execute(params![
                node.id,
                node.source,
                node.parent_id,
                kind_str(node.kind),
                node.title,
                node.url,
                node.url_key,
                node.date_added,
                node.position,
                node.root,
                i as i64
            ])?;
        }
    }
    tx.commit()?;
    Ok(())
}

pub fn load(conn: &Connection) -> Result<Library> {
    let (sources, nodes) = load_scan(conn)?;
    let mut lib = Library::with_ops(sources, nodes, load_ops(conn)?);
    lib.removals = crate::removals::load(conn)?;
    Ok(lib)
}

/// Zapisuje nowy skan, wcześniej odnotowując zakładki usunięte w samych przeglądarkach.
///
/// Profil, którego nie udało się odczytać, zachowuje zakładki z ostatniego udanego skanu
/// (z nowym opisem błędu) – inaczej czekające zmiany straciłyby punkt odniesienia.
/// Na koniec potwierdza zmiany, które odczyt pokazał już w przeglądarkach.
pub fn store_scan(conn: &mut Connection, lib: &Library) -> Result<()> {
    let (old_sources, old) = load_scan(conn)?;
    crate::removals::record_scan(conn, &old_sources, &old, &lib.sources, &lib.nodes)?;
    let merged = keep_last_good(&old_sources, &old, lib);
    replace_all(conn, &merged)?;
    confirm_applied(conn)?;
    Ok(())
}

fn keep_last_good(old_sources: &[Source], old: &[Node], lib: &Library) -> Library {
    let mut sources = lib.sources.clone();
    let mut nodes = lib.nodes.clone();
    for s in sources.iter_mut().filter(|s| s.error.is_some()) {
        let Some(prev) = old_sources.iter().find(|o| o.key == s.key) else { continue };
        let kept: Vec<Node> = old.iter().filter(|n| n.source == s.key).cloned().collect();
        if kept.is_empty() {
            continue;
        }
        nodes.retain(|n| n.source != s.key);
        nodes.extend(kept);
        // Czas ostatniego UDANEGO odczytu – od niego liczymy, czy coś zmieniło się później.
        s.scanned_at = prev.scanned_at;
    }
    Library::with_ops(sources, nodes, Vec::new())
}

/// Oznacza czekające zmiany jako zapisane, gdy odczyt przeglądarek nie pokazuje już żadnej
/// różnicy. Profil nieczytelny zachowuje ostatni udany skan (`keep_last_good`), więc jego
/// niezapisane zmiany nadal widać w różnicy i nie zostaną potwierdzone. Podgląd planu niczego nie oznacza.
pub fn confirm_applied(conn: &Connection) -> Result<bool> {
    let (_, base) = load_scan(conn)?;
    let ops = load_ops(conn)?;
    if !ops.iter().any(|o| !o.undone && !o.synced) {
        return Ok(false);
    }
    if !crate::writeback::diff(&base, &ops).is_empty() {
        return Ok(false);
    }
    mark_synced(conn)?;
    Ok(true)
}

/// Surowy wynik ostatniego skanu – bez nałożonych zmian użytkownika.
pub fn load_scan(conn: &Connection) -> Result<(Vec<Source>, Vec<Node>)> {
    let mut s = conn.prepare(
        "SELECT key, browser, browser_name, engine, profile_name, profile_dir, bookmarks_path, scanned_at, error
         FROM sources ORDER BY ord",
    )?;
    let sources = s
        .query_map([], |r| {
            Ok(Source {
                key: r.get(0)?,
                browser: r.get(1)?,
                browser_name: r.get(2)?,
                engine: if r.get::<_, String>(3)? == "gecko" { Engine::Gecko } else { Engine::Chromium },
                profile_name: r.get(4)?,
                profile_dir: r.get(5)?,
                bookmarks_path: r.get(6)?,
                scanned_at: r.get(7)?,
                error: r.get(8)?,
            })
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;

    let mut n = conn.prepare(
        "SELECT id, source, parent_id, kind, title, url, url_key, date_added, position, root FROM nodes ORDER BY ord",
    )?;
    let nodes = n
        .query_map([], |r| {
            Ok(Node {
                id: r.get(0)?,
                source: r.get(1)?,
                parent_id: r.get(2)?,
                kind: if r.get::<_, String>(3)? == "folder" { NodeKind::Folder } else { NodeKind::Url },
                title: r.get(4)?,
                url: r.get(5)?,
                // Klucz liczymy na nowo, żeby zmiana reguł normalizacji nie wyglądała jak usunięcie zakładek.
                url_key: r.get::<_, Option<String>>(5)?.as_deref().and_then(crate::urlnorm::url_key).or(r.get(6)?),
                date_added: r.get(7)?,
                position: r.get(8)?,
                root: r.get(9)?,
            })
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;

    Ok((sources, nodes))
}

fn engine_str(e: Engine) -> &'static str {
    match e {
        Engine::Chromium => "chromium",
        Engine::Gecko => "gecko",
    }
}

fn kind_str(k: NodeKind) -> &'static str {
    match k {
        NodeKind::Folder => "folder",
        NodeKind::Url => "url",
    }
}

pub fn load_ops(conn: &Connection) -> Result<Vec<OpRecord>> {
    let mut s = conn.prepare("SELECT seq, label, payload, created_at, undone, synced FROM ops ORDER BY seq")?;
    let rows = s.query_map([], |r| {
        Ok((
            r.get::<_, i64>(0)?,
            r.get::<_, String>(1)?,
            r.get::<_, String>(2)?,
            r.get::<_, i64>(3)?,
            r.get::<_, i64>(4)? != 0,
            r.get::<_, i64>(5)? != 0,
        ))
    })?;
    let mut out = Vec::new();
    for row in rows {
        let (seq, label, payload, created_at, undone, synced) = row?;
        // Nieznany format (np. z nowszej wersji) pomijamy zamiast psuć całą bibliotekę.
        if let Ok(op) = serde_json::from_str::<Op>(&payload) {
            out.push(OpRecord { seq, label, op, created_at, undone, synced });
        }
    }
    Ok(out)
}

/// Oznacza wszystkie oczekujące zmiany jako zapisane do przeglądarek.
pub fn mark_synced(conn: &Connection) -> Result<usize> {
    Ok(conn.execute("UPDATE ops SET synced = 1 WHERE undone = 0 AND synced = 0", [])?)
}

/// Dodaje operację. Nowa zmiana kasuje możliwość ponowienia cofniętych.
pub fn push_op(conn: &mut Connection, label: &str, op: &Op) -> Result<()> {
    let tx = conn.transaction()?;
    tx.execute("DELETE FROM ops WHERE undone = 1", [])?;
    tx.execute(
        "INSERT INTO ops (label, payload, created_at) VALUES (?1, ?2, ?3)",
        params![label, serde_json::to_string(op)?, now_ms()],
    )?;
    tx.commit()?;
    Ok(())
}

/// Cofa ostatnią aktywną operację. Zwraca jej etykietę.
pub fn undo(conn: &Connection) -> Result<Option<String>> {
    let last: Option<(i64, String)> = conn
        .query_row("SELECT seq, label FROM ops WHERE undone = 0 AND synced = 0 ORDER BY seq DESC LIMIT 1", [], |r| Ok((r.get(0)?, r.get(1)?)))
        .ok();
    if let Some((seq, label)) = last {
        conn.execute("UPDATE ops SET undone = 1 WHERE seq = ?1", [seq])?;
        return Ok(Some(label));
    }
    Ok(None)
}

/// Ponawia najwcześniejszą cofniętą operację. Zwraca jej etykietę.
pub fn redo(conn: &Connection) -> Result<Option<String>> {
    let first: Option<(i64, String)> = conn
        .query_row("SELECT seq, label FROM ops WHERE undone = 1 ORDER BY seq ASC LIMIT 1", [], |r| Ok((r.get(0)?, r.get(1)?)))
        .ok();
    if let Some((seq, label)) = first {
        conn.execute("UPDATE ops SET undone = 0 WHERE seq = ?1", [seq])?;
        return Ok(Some(label));
    }
    Ok(None)
}

/// Zapisuje wyniki sprawdzania linków (nadpisuje starsze dla tych samych adresów).
pub fn save_checks(conn: &mut Connection, results: &[CheckResult]) -> Result<()> {
    let tx = conn.transaction()?;
    {
        let mut st = tx.prepare(
            "INSERT OR REPLACE INTO link_checks (url_key, url, status, code, final_url, reason, checked_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
        )?;
        for r in results {
            st.execute(params![r.url_key, r.url, r.status.as_str(), r.code, r.final_url, r.reason, r.checked_at])?;
        }
    }
    tx.commit()?;
    Ok(())
}

pub fn load_checks(conn: &Connection) -> Result<Vec<CheckResult>> {
    let mut st = conn.prepare("SELECT url_key, url, status, code, final_url, reason, checked_at FROM link_checks")?;
    let rows = st.query_map([], |r| {
        Ok(CheckResult {
            url_key: r.get(0)?,
            url: r.get(1)?,
            status: Status::parse(&r.get::<_, String>(2)?),
            code: r.get(3)?,
            final_url: r.get(4)?,
            reason: r.get(5)?,
            checked_at: r.get(6)?,
        })
    })?;
    Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::browsers::chromium;

    #[test]
    fn roundtrip_preserves_everything() {
        let dir = tempfile::tempdir().unwrap();
        let mut conn = open(&dir.path().join("lib.db")).unwrap();
        let nodes = chromium::parse("chrome:Default", include_str!("../tests/fixtures/chromium_bookmarks.json")).unwrap();
        let src = Source {
            key: "chrome:Default".into(),
            browser: "chrome".into(),
            browser_name: "Google Chrome".into(),
            engine: Engine::Chromium,
            profile_name: "Kamil".into(),
            profile_dir: "Default".into(),
            bookmarks_path: "C:/x/Bookmarks".into(),
            scanned_at: 1,
            error: None,
        };
        let lib = Library::new(vec![src], nodes.clone());
        assert_eq!(lib.stats.bookmarks, 3);
        assert_eq!(lib.stats.unique, 2, "ventusky.com występuje dwa razy");
        assert_eq!(lib.stats.duplicates, 1);
        assert_eq!(lib.stats.redundant, 1);

        replace_all(&mut conn, &lib).unwrap();
        let back = load(&conn).unwrap();
        assert_eq!(back.nodes, nodes);
        assert_eq!(back.sources[0].profile_name, "Kamil");

        // Ponowny zapis zastępuje, a nie dokleja.
        replace_all(&mut conn, &lib).unwrap();
        assert_eq!(load(&conn).unwrap().nodes.len(), nodes.len());
    }

    #[test]
    fn ops_survive_rescan_and_undo_redo_works() {
        let dir = tempfile::tempdir().unwrap();
        let mut conn = open(&dir.path().join("lib.db")).unwrap();
        let nodes = chromium::parse("chrome:Default", include_str!("../tests/fixtures/chromium_bookmarks.json")).unwrap();
        let src = Source {
            key: "chrome:Default".into(),
            browser: "chrome".into(),
            browser_name: "Google Chrome".into(),
            engine: Engine::Chromium,
            profile_name: "Kamil".into(),
            profile_dir: "Default".into(),
            bookmarks_path: "x".into(),
            scanned_at: 1,
            error: None,
        };
        let scan = Library::new(vec![src], nodes.clone());
        replace_all(&mut conn, &scan).unwrap();

        let dup = nodes.iter().find(|n| n.title == "Ventusky").unwrap().id.clone();
        push_op(&mut conn, "Usuń duplikat", &Op::Remove { ids: vec![dup.clone()] }).unwrap();
        let lib = load(&conn).unwrap();
        assert_eq!(lib.stats.bookmarks, 2);
        assert_eq!(lib.stats.duplicates, 0);

        // Ponowny skan nie gubi zmian.
        replace_all(&mut conn, &scan).unwrap();
        assert_eq!(load(&conn).unwrap().stats.bookmarks, 2);

        assert_eq!(undo(&conn).unwrap().as_deref(), Some("Usuń duplikat"));
        assert_eq!(load(&conn).unwrap().stats.bookmarks, 3);
        assert_eq!(undo(&conn).unwrap(), None);

        assert_eq!(redo(&conn).unwrap().as_deref(), Some("Usuń duplikat"));
        assert_eq!(load(&conn).unwrap().stats.bookmarks, 2);

        // Nowa zmiana po cofnięciu kasuje historię do ponowienia.
        undo(&conn).unwrap();
        push_op(&mut conn, "Inna", &Op::Remove { ids: vec![] }).unwrap();
        assert_eq!(redo(&conn).unwrap(), None);
        assert_eq!(load(&conn).unwrap().ops.len(), 1);
    }

    #[test]
    fn failed_read_keeps_last_good_scan_and_confirms_only_after_a_real_read() {
        let dir = tempfile::tempdir().unwrap();
        let mut conn = open(&dir.path().join("lib.db")).unwrap();
        let nodes = chromium::parse("chrome:Default", include_str!("../tests/fixtures/chromium_bookmarks.json")).unwrap();
        let src = |scanned_at: i64, error: Option<&str>| Source {
            key: "chrome:Default".into(),
            browser: "chrome".into(),
            browser_name: "Google Chrome".into(),
            engine: Engine::Chromium,
            profile_name: "Kamil".into(),
            profile_dir: "Default".into(),
            bookmarks_path: "x".into(),
            scanned_at,
            error: error.map(str::to_string),
        };
        store_scan(&mut conn, &Library::new(vec![src(1, None)], nodes.clone())).unwrap();
        let dup = nodes.iter().find(|n| n.title == "Ventusky").unwrap().id.clone();
        push_op(&mut conn, "Usuń duplikat", &Op::Remove { ids: vec![dup.clone()] }).unwrap();

        // Profil chwilowo nieczytelny: zakładki z ostatniego udanego skanu zostają, zmiana dalej czeka.
        store_scan(&mut conn, &Library::new(vec![src(2, Some("plik zablokowany"))], vec![])).unwrap();
        let (sources, base) = load_scan(&conn).unwrap();
        assert_eq!(base.len(), nodes.len());
        assert_eq!((sources[0].scanned_at, sources[0].error.as_deref()), (1, Some("plik zablokowany")));
        assert!(load_ops(&conn).unwrap().iter().all(|o| !o.synced));

        // Udany odczyt pokazuje, że duplikatu już nie ma – dopiero wtedy zmiana jest potwierdzona.
        let applied: Vec<Node> = nodes.iter().filter(|n| n.id != dup).cloned().collect();
        store_scan(&mut conn, &Library::new(vec![src(3, None)], applied)).unwrap();
        assert!(load_ops(&conn).unwrap().iter().all(|o| o.synced));
    }

    #[test]
    fn link_checks_roundtrip_and_replace() {
        let dir = tempfile::tempdir().unwrap();
        let mut conn = open(&dir.path().join("lib.db")).unwrap();
        let mut r = CheckResult {
            url_key: "a.com/x".into(),
            url: "https://a.com/x".into(),
            status: Status::Dead,
            code: Some(404),
            final_url: None,
            reason: "404".into(),
            checked_at: 1,
        };
        save_checks(&mut conn, std::slice::from_ref(&r)).unwrap();
        r.status = Status::Ok;
        r.code = Some(200);
        save_checks(&mut conn, std::slice::from_ref(&r)).unwrap();
        let all = load_checks(&conn).unwrap();
        assert_eq!(all, vec![r]);
    }
}
