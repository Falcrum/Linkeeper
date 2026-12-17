//! Zapis zmian z powrotem do przeglądarek.
//!
//! Zmiany liczymy jako różnicę: ostatni skan vs. skan z nałożonymi oczekującymi operacjami.
//! Dzięki temu zapis jest idempotentny – ponowienie po częściowej porażce niczego nie psuje.
//! Zapis zawsze poprzedza kopia zapasowa (robi ją wywołujący) i wymaga zamkniętej przeglądarki.
use crate::model::{now_ms, Node, NodeKind};
use crate::ops::{self, OpRecord};
use anyhow::{Context, Result};
use rusqlite::{params, Connection, OptionalExtension};
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::path::Path;

#[derive(Debug, Default, Clone, PartialEq)]
pub struct Changes {
    /// Natywne id węzłów do usunięcia (tylko „najwyższe” – foldery znikają z zawartością).
    pub remove: Vec<String>,
    /// Natywne id zakładki → nowy adres.
    pub set_url: BTreeMap<String, String>,
    pub removed_urls: usize,
    pub removed_folders: usize,
}

impl Changes {
    pub fn is_empty(&self) -> bool {
        self.remove.is_empty() && self.set_url.is_empty()
    }
}

fn native_id(n: &Node) -> &str {
    n.id.strip_prefix(&format!("{}/", n.source)).unwrap_or(&n.id)
}

/// Zmiany do zapisania, pogrupowane po kluczu źródła (profilu przeglądarki).
pub fn diff(base: &[Node], ops: &[OpRecord]) -> BTreeMap<String, Changes> {
    let after = ops::apply(base.to_vec(), ops);
    let after_by_id: HashMap<&str, &Node> = after.iter().map(|n| (n.id.as_str(), n)).collect();
    let removed: HashSet<&str> = base.iter().filter(|n| !after_by_id.contains_key(n.id.as_str())).map(|n| n.id.as_str()).collect();

    let mut out: BTreeMap<String, Changes> = BTreeMap::new();
    for n in base {
        if removed.contains(n.id.as_str()) {
            let c = out.entry(n.source.clone()).or_default();
            match n.kind {
                NodeKind::Url => c.removed_urls += 1,
                NodeKind::Folder => c.removed_folders += 1,
            }
            let parent_removed = n.parent_id.as_deref().is_some_and(|p| removed.contains(p));
            if !parent_removed {
                c.remove.push(native_id(n).to_string());
            }
        } else if n.kind == NodeKind::Url {
            if let Some(a) = after_by_id.get(n.id.as_str()) {
                if a.url != n.url {
                    if let Some(u) = &a.url {
                        out.entry(n.source.clone()).or_default().set_url.insert(native_id(n).to_string(), u.clone());
                    }
                }
            }
        }
    }
    out.retain(|_, c| !c.is_empty());
    out
}

#[derive(Debug, Default, Clone, Copy, PartialEq)]
pub struct Applied {
    pub removed: usize,
    pub updated: usize,
    /// Zmiany adresów, których nie dało się bezpiecznie zapisać (Firefox, patrz `url_hash`).
    pub skipped_urls: usize,
}

/* ------------------------------ Chromium ------------------------------ */

fn chromium_id(v: &Value) -> Option<String> {
    v.get("guid").and_then(Value::as_str).or_else(|| v.get("id").and_then(Value::as_str)).map(str::to_string)
}

fn walk_chromium(v: &mut Value, ch: &Changes, remove: &HashSet<&str>, done: &mut Applied) {
    if v.get("type").and_then(Value::as_str) == Some("url") {
        if let Some(u) = chromium_id(v).and_then(|id| ch.set_url.get(&id)) {
            v["url"] = json!(u);
            done.updated += 1;
        }
    }
    if let Some(children) = v.get_mut("children").and_then(Value::as_array_mut) {
        children.retain(|c| {
            let rm = chromium_id(c).is_some_and(|id| remove.contains(id.as_str()));
            if rm {
                done.removed += 1;
            }
            !rm
        });
        for c in children.iter_mut() {
            walk_chromium(c, ch, remove, done);
        }
    }
}

/// Nakłada zmiany na zawartość pliku `Bookmarks`. Zwraca nowy JSON.
pub fn apply_chromium(json_text: &str, ch: &Changes) -> Result<(String, Applied)> {
    let mut root: Value = serde_json::from_str(json_text).context("plik zakładek nie jest poprawnym JSON-em")?;
    let remove: HashSet<&str> = ch.remove.iter().map(String::as_str).collect();
    let mut done = Applied::default();
    let roots = root.get_mut("roots").and_then(Value::as_object_mut).context("brak sekcji „roots” w pliku zakładek")?;
    for r in roots.values_mut() {
        walk_chromium(r, ch, &remove, &mut done);
    }
    // Suma kontrolna dotyczy starej zawartości. Chromium akceptuje plik bez niej i liczy ją od nowa.
    if let Some(o) = root.as_object_mut() {
        o.remove("checksum");
    }
    Ok((serde_json::to_string_pretty(&root)?, done))
}

/// Zapis „wszystko albo nic”: najpierw plik tymczasowy obok, potem podmiana.
pub fn write_atomic(path: &Path, data: &[u8]) -> Result<()> {
    let mut tmp = path.as_os_str().to_owned();
    tmp.push(".linkeeper-tmp");
    let tmp = std::path::PathBuf::from(tmp);
    std::fs::write(&tmp, data).with_context(|| format!("nie można zapisać {}", tmp.display()))?;
    std::fs::rename(&tmp, path).with_context(|| format!("nie można podmienić {}", path.display()))?;
    Ok(())
}

pub fn write_chromium(path: &Path, ch: &Changes) -> Result<Applied> {
    let text = std::fs::read_to_string(path).with_context(|| format!("nie można odczytać {}", path.display()))?;
    let (out, done) = apply_chromium(&text, ch)?;
    write_atomic(path, out.as_bytes())?;
    Ok(done)
}

/* ------------------------------ Firefox ------------------------------ */

/// Funkcja skrótu adresu z Firefoksa (`hash()` w Places): 16 bitów ze skrótu schematu + 32 bity ze skrótu całości.
pub fn url_hash(url: &str) -> i64 {
    fn add(h: u32, v: u32) -> u32 {
        (h.rotate_left(5) ^ v).wrapping_mul(0x9E37_79B9)
    }
    fn hash(bytes: &[u8]) -> u32 {
        bytes.iter().fold(0u32, |h, &b| add(h, b as u32))
    }
    let b = url.as_bytes();
    let prefix_len = b.iter().position(|&c| c == b':').unwrap_or(b.len()).min(50);
    ((((hash(&b[..prefix_len]) & 0xFFFF) as u64) << 32) + hash(b) as u64) as i64
}

fn has_table(c: &Connection, t: &str) -> bool {
    c.query_row("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?1", [t], |_| Ok(())).is_ok()
}

fn has_col(c: &Connection, t: &str, col: &str) -> bool {
    let Ok(mut s) = c.prepare(&format!("PRAGMA table_info({t})")) else { return false };
    let Ok(rows) = s.query_map([], |r| r.get::<_, String>(1)) else { return false };
    let names: Vec<String> = rows.flatten().collect();
    names.iter().any(|n| n == col)
}

/// Sprawdza naszą implementację `url_hash` na istniejących wpisach. Jeśli się nie zgadza,
/// nie ryzykujemy zapisu nowych adresów (Firefox nie znalazłby ich po skrócie).
pub fn verify_url_hash(c: &Connection) -> bool {
    if !has_col(c, "moz_places", "url_hash") {
        return true;
    }
    let Ok(mut s) = c.prepare("SELECT url, url_hash FROM moz_places WHERE url_hash IS NOT NULL LIMIT 300") else { return false };
    let Ok(rows) = s.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?))) else { return false };
    let rows: Vec<_> = rows.flatten().collect();
    !rows.is_empty() && rows.iter().all(|(u, h)| url_hash(u) == *h)
}

fn new_guid() -> String {
    use std::hash::{BuildHasher, Hasher};
    const ALPHA: &[u8] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
    let mut h = std::collections::hash_map::RandomState::new().build_hasher();
    h.write_i64(now_ms());
    let mut x = h.finish();
    (0..12)
        .map(|_| {
            let c = ALPHA[(x & 63) as usize] as char;
            x = x.rotate_right(6) ^ 0x9E37_79B9_7F4A_7C15;
            c
        })
        .collect()
}

fn find_or_insert_place(c: &Connection, url: &str) -> Result<i64> {
    let hashed = has_col(c, "moz_places", "url_hash");
    let existing: Option<i64> = if hashed {
        c.query_row("SELECT id FROM moz_places WHERE url_hash = ?1 AND url = ?2", params![url_hash(url), url], |r| r.get(0)).optional()?
    } else {
        c.query_row("SELECT id FROM moz_places WHERE url = ?1", [url], |r| r.get(0)).optional()?
    };
    if let Some(id) = existing {
        return Ok(id);
    }

    let parsed = url::Url::parse(url).ok();
    let host = parsed.as_ref().and_then(|u| u.host_str()).unwrap_or_default().to_ascii_lowercase();
    let mut cols: Vec<&str> = vec!["url"];
    let mut vals: Vec<rusqlite::types::Value> = vec![url.to_string().into()];
    if hashed {
        cols.push("url_hash");
        vals.push(url_hash(url).into());
    }
    if has_col(c, "moz_places", "rev_host") {
        cols.push("rev_host");
        vals.push(format!("{}.", host.chars().rev().collect::<String>()).into());
    }
    if has_col(c, "moz_places", "guid") {
        cols.push("guid");
        vals.push(new_guid().into());
    }
    if has_col(c, "moz_places", "frecency") {
        cols.push("frecency");
        vals.push((-1i64).into());
    }
    if has_col(c, "moz_places", "origin_id") && has_table(c, "moz_origins") {
        if let Some(u) = &parsed {
            let prefix = format!("{}://", u.scheme());
            let found: Option<i64> =
                c.query_row("SELECT id FROM moz_origins WHERE prefix = ?1 AND host = ?2", params![prefix, host], |r| r.get(0)).optional()?;
            let origin = match found {
                Some(id) => id,
                None => {
                    c.execute("INSERT INTO moz_origins (prefix, host, frecency) VALUES (?1, ?2, 0)", params![prefix, host])?;
                    c.last_insert_rowid()
                }
            };
            cols.push("origin_id");
            vals.push(origin.into());
        }
    }
    let marks = vec!["?"; cols.len()].join(", ");
    c.execute(&format!("INSERT INTO moz_places ({}) VALUES ({marks})", cols.join(", ")), rusqlite::params_from_iter(vals))?;
    Ok(c.last_insert_rowid())
}

/// Nakłada zmiany na bazę `places.sqlite` (w jednej transakcji).
pub fn apply_gecko(conn: &mut Connection, ch: &Changes) -> Result<Applied> {
    let tx = conn.transaction()?;
    let now_us = now_ms() * 1000;
    let fc = has_col(&tx, "moz_places", "foreign_count");
    let sync_status = has_col(&tx, "moz_bookmarks", "syncStatus");
    let counter = has_col(&tx, "moz_bookmarks", "syncChangeCounter");
    let modified = has_col(&tx, "moz_bookmarks", "lastModified");
    let tombstones = has_table(&tx, "moz_bookmarks_deleted");
    let mut done = Applied::default();
    let mut parents: HashSet<i64> = HashSet::new();

    let touch = |tx: &Connection, id: i64| -> Result<()> {
        if modified {
            tx.execute("UPDATE moz_bookmarks SET lastModified = ?1 WHERE id = ?2", params![now_us, id])?;
        }
        if counter {
            tx.execute("UPDATE moz_bookmarks SET syncChangeCounter = syncChangeCounter + 1 WHERE id = ?1", [id])?;
        }
        Ok(())
    };

    for guid in &ch.remove {
        let Some((id, parent)) = tx
            .query_row("SELECT id, parent FROM moz_bookmarks WHERE guid = ?1", [guid], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, i64>(1)?)))
            .optional()?
        else {
            continue; // już usunięte – zapis jest idempotentny
        };
        parents.insert(parent);
        let subtree: Vec<(i64, i64, Option<i64>, String, i64)> = {
            let status_col = if sync_status { "b.syncStatus" } else { "0" };
            let mut s = tx.prepare(&format!(
                "WITH RECURSIVE sub(id) AS (SELECT ?1 UNION ALL SELECT b.id FROM moz_bookmarks b JOIN sub ON b.parent = sub.id)
                 SELECT b.id, b.type, b.fk, b.guid, {status_col} FROM moz_bookmarks b JOIN sub ON b.id = sub.id"
            ))?;
            let rows = s.query_map([id], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get::<_, Option<String>>(3)?.unwrap_or_default(), r.get(4)?)))?;
            rows.collect::<rusqlite::Result<_>>()?
        };
        for (bid, kind, fk, bguid, status) in subtree {
            if kind == 1 {
                done.removed += 1;
            }
            if let (Some(fk), true) = (fk, fc) {
                tx.execute("UPDATE moz_places SET foreign_count = foreign_count - 1 WHERE id = ?1 AND foreign_count > 0", [fk])?;
            }
            // „Nagrobek” – żeby Firefox Sync usunął zakładkę także na innych urządzeniach.
            if tombstones && status == 2 && !bguid.is_empty() {
                tx.execute("INSERT OR REPLACE INTO moz_bookmarks_deleted (guid, dateRemoved) VALUES (?1, ?2)", params![bguid, now_us])?;
            }
            tx.execute("DELETE FROM moz_bookmarks WHERE id = ?1", [bid])?;
        }
    }

    // Firefox oczekuje ciągłej numeracji pozycji w folderze.
    for p in &parents {
        let ids: Vec<i64> = {
            let mut s = tx.prepare("SELECT id FROM moz_bookmarks WHERE parent = ?1 ORDER BY position")?;
            let rows = s.query_map([p], |r| r.get(0))?;
            rows.collect::<rusqlite::Result<_>>()?
        };
        for (i, id) in ids.iter().enumerate() {
            tx.execute("UPDATE moz_bookmarks SET position = ?1 WHERE id = ?2 AND position != ?1", params![i as i64, id])?;
        }
        touch(&tx, *p)?;
    }

    if !ch.set_url.is_empty() {
        if verify_url_hash(&tx) {
            for (guid, url) in &ch.set_url {
                let Some((id, old_fk)) = tx
                    .query_row("SELECT id, fk FROM moz_bookmarks WHERE guid = ?1 AND type = 1", [guid], |r| {
                        Ok((r.get::<_, i64>(0)?, r.get::<_, Option<i64>>(1)?))
                    })
                    .optional()?
                else {
                    continue;
                };
                let place = find_or_insert_place(&tx, url)?;
                if old_fk == Some(place) {
                    continue;
                }
                tx.execute("UPDATE moz_bookmarks SET fk = ?1 WHERE id = ?2", params![place, id])?;
                touch(&tx, id)?;
                if fc {
                    if let Some(old) = old_fk {
                        tx.execute("UPDATE moz_places SET foreign_count = foreign_count - 1 WHERE id = ?1 AND foreign_count > 0", [old])?;
                    }
                    tx.execute("UPDATE moz_places SET foreign_count = foreign_count + 1 WHERE id = ?1", [place])?;
                }
                done.updated += 1;
            }
        } else {
            done.skipped_urls = ch.set_url.len();
        }
    }

    tx.commit()?;
    Ok(done)
}

pub fn write_gecko(path: &Path, ch: &Changes) -> Result<Applied> {
    let mut conn = Connection::open(path).with_context(|| format!("nie można otworzyć {}", path.display()))?;
    conn.busy_timeout(std::time::Duration::from_secs(5))?;
    apply_gecko(&mut conn, ch)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::browsers::{chromium, gecko};
    use crate::ops::{Op, UrlChange};

    fn rec(op: Op) -> OpRecord {
        OpRecord { seq: 1, label: "t".into(), op, created_at: 0, undone: false, synced: false }
    }

    const CHROME: &str = include_str!("../tests/fixtures/chromium_bookmarks.json");

    #[test]
    fn diff_keeps_only_top_most_removals_and_url_changes() {
        let base = chromium::parse("c", CHROME).unwrap();
        let folder = base.iter().find(|n| n.title == "POGODA").unwrap().id.clone();
        let other = base.iter().find(|n| n.title == "Ventusky").unwrap().id.clone();
        let d = diff(&base, &[rec(Op::Remove { ids: vec![folder.clone()] }), rec(Op::SetUrl { changes: vec![UrlChange { id: other.clone(), url: "https://ventusky.com/pl".into() }] })]);
        let c = &d["c"];
        assert_eq!(c.remove, vec![folder.strip_prefix("c/").unwrap().to_string()]);
        assert_eq!(c.removed_urls, 2);
        assert_eq!(c.removed_folders, 1);
        assert_eq!(c.set_url.len(), 1);
        assert!(diff(&base, &[]).is_empty());
    }

    #[test]
    fn chromium_roundtrip_applies_changes() {
        let base = chromium::parse("c", CHROME).unwrap();
        let ventusky = base.iter().find(|n| n.title == "Ventusky").unwrap();
        let folder = base.iter().find(|n| n.title == "POGODA").unwrap();
        let ch = Changes {
            remove: vec![native_id(folder).to_string()],
            set_url: [(native_id(ventusky).to_string(), "https://ventusky.com/pl".to_string())].into(),
            ..Default::default()
        };
        let (out, done) = apply_chromium(CHROME, &ch).unwrap();
        assert_eq!(done, Applied { removed: 1, updated: 1, skipped_urls: 0 });
        assert!(!out.contains("\"checksum\""));
        let after = chromium::parse("c", &out).unwrap();
        assert!(!after.iter().any(|n| n.title == "POGODA" || n.title.starts_with("RADAR")));
        assert_eq!(after.len(), base.len() - 3);
        assert_eq!(after.iter().find(|n| n.title == "Ventusky").unwrap().url.as_deref(), Some("https://ventusky.com/pl"));
        // Ponowne nałożenie niczego nie zmienia.
        let (again, done2) = apply_chromium(&out, &ch).unwrap();
        assert_eq!(done2.removed, 0);
        assert_eq!(chromium::parse("c", &again).unwrap().len(), after.len());
    }

    #[test]
    fn atomic_write_replaces_file() {
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path().join("Bookmarks");
        std::fs::write(&p, "old").unwrap();
        write_atomic(&p, b"new").unwrap();
        assert_eq!(std::fs::read_to_string(&p).unwrap(), "new");
        assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 1, "bez plików tymczasowych");
    }

    fn firefox_db() -> Connection {
        let c = Connection::open_in_memory().unwrap();
        c.execute_batch(
            "CREATE TABLE moz_origins (id INTEGER PRIMARY KEY, prefix TEXT, host TEXT, frecency INTEGER, UNIQUE(prefix, host));
             CREATE TABLE moz_places (id INTEGER PRIMARY KEY, url TEXT, title TEXT, rev_host TEXT, guid TEXT, frecency INTEGER,
                url_hash INTEGER, foreign_count INTEGER DEFAULT 0, origin_id INTEGER);
             CREATE TABLE moz_bookmarks (id INTEGER PRIMARY KEY, type INTEGER, fk INTEGER, parent INTEGER, position INTEGER,
                title TEXT, dateAdded INTEGER, lastModified INTEGER, guid TEXT, syncStatus INTEGER DEFAULT 0, syncChangeCounter INTEGER DEFAULT 1);
             CREATE TABLE moz_bookmarks_deleted (guid TEXT PRIMARY KEY, dateRemoved INTEGER);",
        )
        .unwrap();
        for (id, url) in [(1, "https://www.ventusky.com/"), (2, "https://meteo.pl/")] {
            c.execute("INSERT INTO moz_places (id, url, url_hash, foreign_count) VALUES (?1, ?2, ?3, 1)", params![id, url, url_hash(url)]).unwrap();
        }
        c.execute_batch(
            "INSERT INTO moz_bookmarks (id,type,fk,parent,position,title,guid,syncStatus) VALUES
               (1,2,NULL,0,0,'','root________',1),
               (3,2,NULL,1,0,'toolbar','toolbar_____',1),
               (10,2,NULL,3,0,'POGODA','folderPogoda',2),
               (11,1,1,10,0,'Ventusky','bmVentusky0',2),
               (12,1,2,10,1,'meteo','bmMeteo0000',2),
               (13,1,2,3,1,'meteo 2','bmMeteo2222',2),
               (14,1,1,3,2,'Ventusky 2','bmVentusky2',2);",
        )
        .unwrap();
        c
    }

    #[test]
    fn gecko_removes_subtree_renumbers_and_leaves_tombstones() {
        let mut c = firefox_db();
        let ch = Changes { remove: vec!["folderPogoda".into()], ..Default::default() };
        let done = apply_gecko(&mut c, &ch).unwrap();
        assert_eq!(done.removed, 2);
        let positions: Vec<(String, i64)> = c
            .prepare("SELECT guid, position FROM moz_bookmarks WHERE parent = 3 ORDER BY position").unwrap()
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?))).unwrap().flatten().collect();
        assert_eq!(positions, vec![("bmMeteo2222".into(), 0), ("bmVentusky2".into(), 1)]);
        let tomb: i64 = c.query_row("SELECT COUNT(*) FROM moz_bookmarks_deleted", [], |r| r.get(0)).unwrap();
        assert_eq!(tomb, 3);
        let fc: i64 = c.query_row("SELECT foreign_count FROM moz_places WHERE id = 1", [], |r| r.get(0)).unwrap();
        assert_eq!(fc, 0);
        // Idempotentnie.
        assert_eq!(apply_gecko(&mut c, &ch).unwrap().removed, 0);
        // Odczyt przez nasz parser nadal działa.
        assert!(gecko::read_conn("f", &c).is_ok());
    }

    #[test]
    fn gecko_updates_url_to_new_or_existing_place() {
        let mut c = firefox_db();
        let ch = Changes {
            set_url: [("bmVentusky2".to_string(), "https://ventusky.com/pl".to_string()), ("bmMeteo2222".to_string(), "https://www.ventusky.com/".to_string())].into(),
            ..Default::default()
        };
        let done = apply_gecko(&mut c, &ch).unwrap();
        assert_eq!(done, Applied { removed: 0, updated: 2, skipped_urls: 0 });
        let (url, hash, origin): (String, i64, Option<i64>) = c
            .query_row("SELECT p.url, p.url_hash, p.origin_id FROM moz_bookmarks b JOIN moz_places p ON p.id = b.fk WHERE b.guid = 'bmVentusky2'", [], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
            .unwrap();
        assert_eq!(url, "https://ventusky.com/pl");
        assert_eq!(hash, url_hash(&url));
        assert!(origin.is_some());
        let fk: i64 = c.query_row("SELECT fk FROM moz_bookmarks WHERE guid = 'bmMeteo2222'", [], |r| r.get(0)).unwrap();
        assert_eq!(fk, 1, "istniejący wpis ponownie użyty");
    }

    #[test]
    fn gecko_skips_url_changes_when_hash_cannot_be_verified() {
        let mut c = firefox_db();
        c.execute("UPDATE moz_places SET url_hash = url_hash + 1", []).unwrap();
        let ch = Changes { set_url: [("bmVentusky2".to_string(), "https://ventusky.com/pl".to_string())].into(), ..Default::default() };
        assert_eq!(apply_gecko(&mut c, &ch).unwrap().skipped_urls, 1);
    }

    #[test]
    fn url_hash_is_48_bit_and_stable() {
        let h = url_hash("https://www.mozilla.org/");
        assert!(h > 0 && h < (1i64 << 48));
        assert_eq!(h, url_hash("https://www.mozilla.org/"));
        assert_ne!(h, url_hash("http://www.mozilla.org/"));
    }
}
