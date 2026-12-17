//! Zakładki usunięte celowo w samej przeglądarce.
//!
//! Przy każdym skanie porównujemy adresy profilu z poprzednim skanem. Adres, który zniknął,
//! a którego nie usunął sam Linkeeper, zapamiętujemy: można go usunąć też w pozostałych
//! przeglądarkach, a „uzupełnianie brakujących” nie doda go z powrotem.

use std::collections::{HashMap, HashSet};

use anyhow::Result;
use rusqlite::{params, Connection};
use serde::Serialize;

use crate::model::{now_ms, Node, NodeKind, Source};

/// Jak długo pamiętamy własne usunięcia (zapisane, ale jeszcze niezeskanowane, np. przez rozszerzenie).
const OWN_TTL_MS: i64 = 30 * 24 * 3600 * 1000;

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Removal {
    pub source_key: String,
    pub url_key: String,
    pub title: String,
    pub url: String,
    pub removed_at: i64,
}

pub fn migrate(conn: &Connection) -> Result<()> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS browser_removals (
            source_key TEXT NOT NULL, url_key TEXT NOT NULL, title TEXT NOT NULL, url TEXT NOT NULL,
            removed_at INTEGER NOT NULL, PRIMARY KEY (source_key, url_key));
         CREATE TABLE IF NOT EXISTS own_removals (
            source_key TEXT NOT NULL, url_key TEXT NOT NULL, at INTEGER NOT NULL,
            PRIMARY KEY (source_key, url_key));",
    )?;
    Ok(())
}

fn keys_by_source(nodes: &[Node]) -> HashMap<&str, HashMap<&str, &Node>> {
    let mut out: HashMap<&str, HashMap<&str, &Node>> = HashMap::new();
    for n in nodes.iter().filter(|n| n.kind == NodeKind::Url) {
        if let Some(k) = n.url_key.as_deref() {
            out.entry(n.source.as_str()).or_default().entry(k).or_insert(n);
        }
    }
    out
}

/// Zapamiętuje adresy, które Linkeeper sam usuwa z profilu – żeby nie uznać ich za usunięte ręcznie.
pub fn note_own(conn: &Connection, before: &[Node], after: &[Node]) -> Result<usize> {
    let (b, a) = (keys_by_source(before), keys_by_source(after));
    let now = now_ms();
    let mut n = 0;
    for (src, keys) in &b {
        let kept = a.get(src);
        for k in keys.keys() {
            if !kept.is_some_and(|m| m.contains_key(k)) {
                conn.execute("INSERT OR REPLACE INTO own_removals (source_key, url_key, at) VALUES (?1, ?2, ?3)", params![src, k, now])?;
                n += 1;
            }
        }
    }
    Ok(n)
}

/// Porównuje nowy skan z poprzednim (przed zapisaniem nowego). Profile, których nie udało się
/// odczytać albo których wcześniej nie było, pomijamy.
pub fn record_scan(conn: &Connection, old_sources: &[Source], old: &[Node], sources: &[Source], new: &[Node]) -> Result<usize> {
    let (before, after) = (keys_by_source(old), keys_by_source(new));
    let readable: HashSet<&str> = sources.iter().filter(|s| s.error.is_none()).map(|s| s.key.as_str()).collect();
    let known: HashSet<&str> = old_sources.iter().filter(|s| s.error.is_none()).map(|s| s.key.as_str()).collect();
    let own: HashSet<(String, String)> = {
        let mut st = conn.prepare("SELECT source_key, url_key FROM own_removals")?;
        let rows = st.query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?;
        rows.collect::<rusqlite::Result<_>>()?
    };
    let now = now_ms();
    let mut recorded = 0;
    for src in readable.intersection(&known) {
        let empty = HashMap::new();
        let now_keys = after.get(src).unwrap_or(&empty);
        // Wróciło (np. przywrócone) – zapominamy.
        for k in now_keys.keys() {
            conn.execute("DELETE FROM browser_removals WHERE source_key = ?1 AND url_key = ?2", params![src, k])?;
        }
        // Pusty profil po skanie to raczej błąd odczytu niż usunięcie wszystkiego – nie wyciągamy wniosków.
        if now_keys.is_empty() {
            continue;
        }
        for (k, n) in before.get(src).unwrap_or(&empty) {
            if now_keys.contains_key(k) {
                continue;
            }
            if own.contains(&(src.to_string(), k.to_string())) {
                conn.execute("DELETE FROM own_removals WHERE source_key = ?1 AND url_key = ?2", params![src, k])?;
                continue;
            }
            conn.execute(
                "INSERT OR IGNORE INTO browser_removals (source_key, url_key, title, url, removed_at) VALUES (?1, ?2, ?3, ?4, ?5)",
                params![src, k, n.title, n.url.as_deref().unwrap_or_default(), now],
            )?;
            recorded += 1;
        }
    }
    conn.execute("DELETE FROM own_removals WHERE at < ?1", [now - OWN_TTL_MS])?;
    Ok(recorded)
}

pub fn load(conn: &Connection) -> Result<Vec<Removal>> {
    let mut st = conn.prepare("SELECT source_key, url_key, title, url, removed_at FROM browser_removals ORDER BY removed_at DESC")?;
    let rows = st.query_map([], |r| {
        Ok(Removal { source_key: r.get(0)?, url_key: r.get(1)?, title: r.get(2)?, url: r.get(3)?, removed_at: r.get(4)? })
    })?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

/// Użytkownik nie chce już widzieć tego usunięcia (np. dodał stronę z powrotem gdzie indziej).
pub fn forget(conn: &Connection, source_key: &str, url_key: &str) -> Result<()> {
    conn.execute("DELETE FROM browser_removals WHERE source_key = ?1 AND url_key = ?2", params![source_key, url_key])?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::Engine;

    fn src(key: &str) -> Source {
        Source {
            key: key.into(),
            browser: "chrome".into(),
            browser_name: "Chrome".into(),
            engine: Engine::Chromium,
            profile_name: "P".into(),
            profile_dir: String::new(),
            bookmarks_path: String::new(),
            scanned_at: 0,
            error: None,
        }
    }

    fn url(id: &str, source: &str, key: &str) -> Node {
        Node {
            id: format!("{source}/{id}"),
            source: source.into(),
            parent_id: Some(format!("{source}/bar")),
            kind: NodeKind::Url,
            title: key.into(),
            url: Some(format!("https://{key}/")),
            url_key: Some(key.into()),
            date_added: None,
            position: 0,
            root: None,
        }
    }

    #[test]
    fn records_manual_removals_but_not_own_or_unreadable() {
        let conn = Connection::open_in_memory().unwrap();
        migrate(&conn).unwrap();
        let sources = vec![src("c"), src("e")];
        let old = vec![url("1", "c", "a.pl"), url("2", "c", "b.pl"), url("3", "c", "own.pl"), url("4", "e", "a.pl")];
        // Linkeeper sam usuwa own.pl z „c”.
        let after_write = vec![url("1", "c", "a.pl"), url("2", "c", "b.pl"), url("4", "e", "a.pl")];
        note_own(&conn, &old, &after_write).unwrap();
        // W przeglądarce „c” użytkownik usunął b.pl; profil „e” nie dał się odczytać.
        let mut new_sources = sources.clone();
        new_sources[1].error = Some("zablokowany".into());
        let new = vec![url("1", "c", "a.pl")];
        assert_eq!(record_scan(&conn, &sources, &old, &new_sources, &new).unwrap(), 1);
        let r = load(&conn).unwrap();
        assert_eq!(r.len(), 1);
        assert_eq!((r[0].source_key.as_str(), r[0].url_key.as_str(), r[0].url.as_str()), ("c", "b.pl", "https://b.pl/"));
        // Strona wraca → wpis znika.
        let back = vec![url("1", "c", "a.pl"), url("9", "c", "b.pl")];
        record_scan(&conn, &new_sources, &new, &new_sources, &back).unwrap();
        assert!(load(&conn).unwrap().is_empty());
    }
}
