//! Biblioteka główna – lokalna baza SQLite z ostatnim skanem wszystkich przeglądarek.
//!
//! Dzięki niej aplikacja startuje od razu z danymi, a kolejne fazy (duplikaty, reorganizacja)
//! pracują na jednym, spójnym zbiorze zamiast na plikach przeglądarek.
use crate::model::{Engine, Library, Node, NodeKind, Source};
use anyhow::Result;
use rusqlite::{params, Connection};
use std::path::Path;

const SCHEMA_VERSION: i64 = 1;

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
                url_key: r.get(6)?,
                date_added: r.get(7)?,
                position: r.get(8)?,
                root: r.get(9)?,
            })
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;

    Ok(Library::new(sources, nodes))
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

        replace_all(&mut conn, &lib).unwrap();
        let back = load(&conn).unwrap();
        assert_eq!(back.nodes, nodes);
        assert_eq!(back.sources[0].profile_name, "Kamil");

        // Ponowny zapis zastępuje, a nie dokleja.
        replace_all(&mut conn, &lib).unwrap();
        assert_eq!(load(&conn).unwrap().nodes.len(), nodes.len());
    }
}
