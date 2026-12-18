//! Zapis zmian z powrotem do przeglądarek.
//!
//! Zmiany liczymy jako różnicę: ostatni skan vs. skan z nałożonymi oczekującymi operacjami.
//! Dzięki temu zapis jest idempotentny – ponowienie po częściowej porażce niczego nie psuje.
//! Zapis zawsze poprzedza kopia zapasowa (robi ją wywołujący) i wymaga zamkniętej przeglądarki.
//!
//! Kolejność w obu formatach: nazwy i adresy → nowe foldery → przeniesienia → usunięcia.
//! Przeniesienia idą przed usunięciami, bo opróżniony folder może zostać usunięty.
use crate::model::{now_ms, Node, NodeKind};
use crate::ops::{self, OpRecord, NEW_PREFIX};
use anyhow::{Context, Result};
use rusqlite::{params, Connection, OptionalExtension};
use serde_json::{json, Map, Value};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::path::Path;

#[derive(Debug, Clone, PartialEq)]
pub struct NewFolder {
    /// Natywne id tymczasowe (`new:Ścieżka/Folderu`).
    pub id: String,
    /// Natywne id rodzica – istniejącego albo innego nowego folderu.
    pub parent: String,
    pub title: String,
}

#[derive(Debug, Clone, PartialEq)]
pub struct NewUrl {
    pub parent: String,
    pub title: String,
    pub url: String,
}

#[derive(Debug, Default, Clone, PartialEq)]
pub struct Changes {
    /// Natywne id węzłów do usunięcia (tylko „najwyższe” – foldery znikają z zawartością).
    pub remove: Vec<String>,
    /// Natywne id zakładki → nowy adres.
    pub set_url: BTreeMap<String, String>,
    /// Natywne id → nowa nazwa.
    pub set_title: BTreeMap<String, String>,
    /// Foldery do utworzenia – rodzice przed dziećmi.
    pub new_folders: Vec<NewFolder>,
    /// (natywne id, natywne id nowego rodzica) – w kolejności docelowej.
    pub moves: Vec<(String, String)>,
    /// Nowe zakładki (np. uzupełnione z innej przeglądarki).
    pub new_urls: Vec<NewUrl>,
    pub removed_urls: usize,
    pub removed_folders: usize,
}

impl Changes {
    /// Liczba pojedynczych zmian (do raportu, co nie dało się potwierdzić).
    pub fn count(&self) -> usize {
        self.remove.len() + self.set_url.len() + self.set_title.len() + self.new_folders.len() + self.moves.len() + self.new_urls.len()
    }

    pub fn is_empty(&self) -> bool {
        self.remove.is_empty() && self.set_url.is_empty() && self.set_title.is_empty() && self.new_folders.is_empty() && self.moves.is_empty() && self.new_urls.is_empty()
    }
}

fn native(id: &str, source: &str) -> String {
    id.strip_prefix(&format!("{source}/")).unwrap_or(id).to_string()
}

fn native_id(n: &Node) -> String {
    native(&n.id, &n.source)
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
                c.remove.push(native_id(n));
            }
            continue;
        }
        let Some(a) = after_by_id.get(n.id.as_str()) else { continue };
        if n.kind == NodeKind::Url && a.url != n.url {
            if let Some(u) = &a.url {
                out.entry(n.source.clone()).or_default().set_url.insert(native_id(n), u.clone());
            }
        }
        if a.title != n.title {
            out.entry(n.source.clone()).or_default().set_title.insert(native_id(n), a.title.clone());
        }
    }

    // Nowe foldery: rodzice przed dziećmi (krótsza ścieżka = wyżej).
    let new_marker = format!("/{NEW_PREFIX}");
    let mut created: Vec<&Node> = after.iter().filter(|n| n.kind == NodeKind::Folder && n.id.contains(&new_marker)).collect();
    created.sort_by_key(|n| (n.id.matches('/').count(), n.position));
    for n in created {
        let Some(p) = &n.parent_id else { continue };
        out.entry(n.source.clone()).or_default().new_folders.push(NewFolder { id: native_id(n), parent: native(p, &n.source), title: n.title.clone() });
    }
    for n in after.iter().filter(|n| n.kind == NodeKind::Url && n.id.contains(&new_marker)) {
        let (Some(p), Some(url)) = (&n.parent_id, &n.url) else { continue };
        out.entry(n.source.clone()).or_default().new_urls.push(NewUrl { parent: native(p, &n.source), title: n.title.clone(), url: url.clone() });
    }

    // Przeniesienia: węzły ze skanu, które mają innego rodzica – w kolejności pozycji docelowej.
    let base_parent: HashMap<&str, Option<&str>> = base.iter().map(|n| (n.id.as_str(), n.parent_id.as_deref())).collect();
    let mut moved: Vec<&Node> = after
        .iter()
        .filter(|a| base_parent.get(a.id.as_str()).is_some_and(|p| *p != a.parent_id.as_deref()))
        .collect();
    moved.sort_by_key(|a| (a.parent_id.clone(), a.position));
    for a in moved {
        let Some(p) = &a.parent_id else { continue };
        out.entry(a.source.clone()).or_default().moves.push((native_id(a), native(p, &a.source)));
    }

    out.retain(|_, c| !c.is_empty());
    out
}

#[derive(Debug, Default, Clone, Copy, PartialEq)]
pub struct Applied {
    pub removed: usize,
    pub updated: usize,
    pub renamed: usize,
    pub moved: usize,
    pub folders_created: usize,
    pub added: usize,
    /// Zmiany pominięte: adresy, których nie da się bezpiecznie zapisać (Firefox, patrz `url_hash`),
    /// albo wpisy, których folder docelowy zniknął między skanem a zapisem.
    pub skipped_urls: usize,
}

/* ------------------------------ Chromium ------------------------------ */

fn chromium_id(v: &Value) -> Option<String> {
    v.get("guid").and_then(Value::as_str).or_else(|| v.get("id").and_then(Value::as_str)).map(str::to_string)
}

fn matches(v: &Value, id: &str) -> bool {
    v.get("guid").and_then(Value::as_str) == Some(id) || v.get("id").and_then(Value::as_str) == Some(id)
}

fn edit_chromium(v: &mut Value, ch: &Changes, done: &mut Applied) {
    if let Some(id) = chromium_id(v) {
        if v.get("type").and_then(Value::as_str) == Some("url") {
            if let Some(u) = ch.set_url.get(&id) {
                v["url"] = json!(u);
                done.updated += 1;
            }
        }
        if let Some(t) = ch.set_title.get(&id) {
            v["name"] = json!(t);
            done.renamed += 1;
        }
    }
    if let Some(children) = v.get_mut("children").and_then(Value::as_array_mut) {
        for c in children.iter_mut() {
            edit_chromium(c, ch, done);
        }
    }
}

/// Usuwa z drzewa węzły o podanych id i oddaje je (zachowując kolejność znalezienia).
fn detach(v: &mut Value, ids: &HashSet<&str>, out: &mut HashMap<String, Value>) -> usize {
    let mut n = 0;
    if let Some(children) = v.get_mut("children").and_then(Value::as_array_mut) {
        let mut keep = Vec::with_capacity(children.len());
        for c in children.drain(..) {
            match chromium_id(&c).filter(|id| ids.contains(id.as_str())) {
                Some(id) => {
                    out.insert(id, c);
                    n += 1;
                }
                None => keep.push(c),
            }
        }
        *children = keep;
        for c in children.iter_mut() {
            n += detach(c, ids, out);
        }
    }
    n
}

fn find_mut<'a>(v: &'a mut Value, id: &str) -> Option<&'a mut Value> {
    if matches(v, id) {
        return Some(v);
    }
    v.get_mut("children")?.as_array_mut()?.iter_mut().find_map(|c| find_mut(c, id))
}

fn max_numeric_id(v: &Value) -> u64 {
    let own = v.get("id").and_then(Value::as_str).and_then(|s| s.parse().ok()).unwrap_or(0);
    let kids = v.get("children").and_then(Value::as_array).map(|c| c.iter().map(max_numeric_id).max().unwrap_or(0)).unwrap_or(0);
    own.max(kids)
}

fn chromium_now() -> String {
    // Mikrosekundy od 1601-01-01 (format Chromium).
    ((now_ms() + 11_644_473_600_000) * 1000).to_string()
}

fn uuid_v4() -> String {
    let a = random_u64();
    let b = random_u64();
    let hex = format!("{a:016x}{b:016x}");
    format!("{}-{}-4{}-{}{}-{}", &hex[0..8], &hex[8..12], &hex[13..16], ["8", "9", "a", "b"][(b & 3) as usize], &hex[17..20], &hex[20..32])
}

fn random_u64() -> u64 {
    use std::hash::{BuildHasher, Hasher};
    let mut h = std::collections::hash_map::RandomState::new().build_hasher();
    h.write_i64(now_ms());
    h.finish()
}

/// Nakłada zmiany na zawartość pliku `Bookmarks`. Zwraca nowy JSON.
pub fn apply_chromium(json_text: &str, ch: &Changes) -> Result<(String, Applied)> {
    let mut root: Value = serde_json::from_str(json_text).context("plik zakładek nie jest poprawnym JSON-em")?;
    let mut done = Applied::default();
    let roots = root.get_mut("roots").and_then(Value::as_object_mut).context("brak sekcji „roots” w pliku zakładek")?;

    // Numer dla nowych folderów liczymy z całego pliku, zanim cokolwiek z niego wyjmiemy –
    // inaczej nowy folder mógłby dostać numer przenoszonej zakładki.
    let mut next_id = roots.values().map(max_numeric_id).max().unwrap_or(0) + 1;

    // 1. Nazwy i adresy.
    for r in roots.values_mut() {
        edit_chromium(r, ch, &mut done);
    }

    // 2. Odczep przenoszone węzły (zanim usuniemy ich stare foldery).
    let moving: HashSet<&str> = ch.moves.iter().map(|(id, _)| id.as_str()).collect();
    let mut detached: HashMap<String, Value> = HashMap::new();
    for r in roots.values_mut() {
        detach(r, &moving, &mut detached);
    }

    // 3. Usuń.
    let remove: HashSet<&str> = ch.remove.iter().map(String::as_str).collect();
    let mut trash = HashMap::new();
    for r in roots.values_mut() {
        done.removed += detach(r, &remove, &mut trash);
    }

    // 4. Nowe foldery – idempotentnie: jeśli folder o tej nazwie już jest u rodzica, używamy go.
    let mut alias: HashMap<String, String> = HashMap::new(); // id tymczasowe → id w pliku
    for f in &ch.new_folders {
        let parent = alias.get(&f.parent).cloned().unwrap_or_else(|| f.parent.clone());
        let Some(p) = roots.values_mut().find_map(|r| find_mut(r, &parent)) else {
            // Folder nadrzędny zniknął między skanem a zapisem – nie udajemy, że się udało.
            done.skipped_urls += 1;
            continue;
        };
        let kids = p.get_mut("children").and_then(Value::as_array_mut).context("rodzic nowego folderu nie jest folderem")?;
        if let Some(existing) = kids.iter().find(|k| k.get("type").and_then(Value::as_str) == Some("folder") && k.get("name").and_then(Value::as_str).is_some_and(|n| n.eq_ignore_ascii_case(&f.title))) {
            alias.insert(f.id.clone(), chromium_id(existing).unwrap_or_default());
            continue;
        }
        let guid = uuid_v4();
        let now = chromium_now();
        let mut o = Map::new();
        o.insert("children".into(), json!([]));
        o.insert("date_added".into(), json!(now));
        o.insert("date_last_used".into(), json!("0"));
        o.insert("date_modified".into(), json!(now));
        o.insert("guid".into(), json!(guid));
        o.insert("id".into(), json!(next_id.to_string()));
        o.insert("name".into(), json!(f.title));
        o.insert("type".into(), json!("folder"));
        next_id += 1;
        kids.push(Value::Object(o));
        alias.insert(f.id.clone(), guid);
        done.folders_created += 1;
    }

    // 4b. Nowe zakładki – na koniec folderu; jeśli folder ma już ten adres, pomijamy.
    for u in &ch.new_urls {
        let parent = alias.get(&u.parent).cloned().unwrap_or_else(|| u.parent.clone());
        let Some(kids) = roots.values_mut().find_map(|r| find_mut(r, &parent)).and_then(|p| p.get_mut("children")).and_then(Value::as_array_mut) else {
            done.skipped_urls += 1;
            continue;
        };
        if kids.iter().any(|k| k.get("url").and_then(Value::as_str) == Some(u.url.as_str())) {
            continue;
        }
        let now = chromium_now();
        let mut o = Map::new();
        o.insert("date_added".into(), json!(now));
        o.insert("date_last_used".into(), json!("0"));
        o.insert("guid".into(), json!(uuid_v4()));
        o.insert("id".into(), json!(next_id.to_string()));
        o.insert("name".into(), json!(u.title));
        o.insert("type".into(), json!("url"));
        o.insert("url".into(), json!(u.url));
        next_id += 1;
        kids.push(Value::Object(o));
        done.added += 1;
    }

    // 5. Wstaw przeniesione węzły na koniec nowych folderów.
    for (id, parent) in &ch.moves {
        let Some(node) = detached.remove(id) else { continue };
        let parent = alias.get(parent).cloned().unwrap_or_else(|| parent.clone());
        match roots.values_mut().find_map(|r| find_mut(r, &parent)).and_then(|p| p.get_mut("children")).and_then(Value::as_array_mut) {
            Some(kids) => {
                kids.push(node);
                done.moved += 1;
            }
            None => anyhow::bail!("nie znalazłem folderu docelowego dla przenoszonej zakładki"),
        }
    }
    // Węzły odczepione, ale bez celu (nie powinno się zdarzyć) – nie gubimy ich: wracają do „Inne”.
    if !detached.is_empty() {
        if let Some(kids) = roots.get_mut("other").and_then(|o| o.get_mut("children")).and_then(Value::as_array_mut) {
            kids.extend(detached.into_values());
        }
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
    let row_id = |tx: &Connection, guid: &str| -> Result<Option<(i64, i64)>> {
        Ok(tx
            .query_row("SELECT id, parent FROM moz_bookmarks WHERE guid = ?1", [guid], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, i64>(1)?)))
            .optional()?)
    };
    let next_position = |tx: &Connection, parent: i64| -> Result<i64> {
        Ok(tx.query_row("SELECT COALESCE(MAX(position) + 1, 0) FROM moz_bookmarks WHERE parent = ?1", [parent], |r| r.get(0))?)
    };

    // 1. Nazwy.
    for (guid, title) in &ch.set_title {
        if let Some((id, _)) = row_id(&tx, guid)? {
            tx.execute("UPDATE moz_bookmarks SET title = ?1 WHERE id = ?2", params![title, id])?;
            touch(&tx, id)?;
            done.renamed += 1;
        }
    }

    // 2. Nowe foldery (idempotentnie – istniejący folder o tej nazwie u rodzica jest używany ponownie).
    let mut alias: HashMap<String, i64> = HashMap::new();
    for f in &ch.new_folders {
        let parent = match alias.get(&f.parent) {
            Some(id) => *id,
            None => match row_id(&tx, &f.parent)? {
                Some((id, _)) => id,
                None => {
                    done.skipped_urls += 1;
                    continue;
                }
            },
        };
        let existing: Option<i64> = tx
            .query_row("SELECT id FROM moz_bookmarks WHERE parent = ?1 AND type = 2 AND lower(title) = lower(?2)", params![parent, f.title], |r| r.get(0))
            .optional()?;
        let id = match existing {
            Some(id) => id,
            None => {
                let pos = next_position(&tx, parent)?;
                let mut cols = vec!["type", "parent", "position", "title", "dateAdded", "guid"];
                let mut vals: Vec<rusqlite::types::Value> = vec![2i64.into(), parent.into(), pos.into(), f.title.clone().into(), now_us.into(), new_guid().into()];
                if modified {
                    cols.push("lastModified");
                    vals.push(now_us.into());
                }
                if sync_status {
                    cols.push("syncStatus");
                    vals.push(1i64.into()); // NEW
                }
                if counter {
                    cols.push("syncChangeCounter");
                    vals.push(1i64.into());
                }
                let marks = vec!["?"; cols.len()].join(", ");
                tx.execute(&format!("INSERT INTO moz_bookmarks ({}) VALUES ({marks})", cols.join(", ")), rusqlite::params_from_iter(vals))?;
                touch(&tx, parent)?;
                done.folders_created += 1;
                tx.last_insert_rowid()
            }
        };
        alias.insert(f.id.clone(), id);
    }

    // 2b. Nowe zakładki. Wymagają wpisu w moz_places – tylko gdy umiemy policzyć skrót adresu.
    if !ch.new_urls.is_empty() {
        let hash_ok = verify_url_hash(&tx);
        for u in &ch.new_urls {
            let parent = match alias.get(&u.parent) {
                Some(id) => *id,
                None => match row_id(&tx, &u.parent)? {
                    Some((id, _)) => id,
                    None => {
                        done.skipped_urls += 1;
                        continue;
                    }
                },
            };
            let exists: Option<i64> = tx
                .query_row("SELECT b.id FROM moz_bookmarks b JOIN moz_places p ON p.id = b.fk WHERE b.parent = ?1 AND p.url = ?2", params![parent, u.url], |r| r.get(0))
                .optional()?;
            if exists.is_some() {
                continue;
            }
            if !hash_ok {
                done.skipped_urls += 1;
                continue;
            }
            let place = find_or_insert_place(&tx, &u.url)?;
            let pos = next_position(&tx, parent)?;
            let mut cols = vec!["type", "fk", "parent", "position", "title", "dateAdded", "guid"];
            let mut vals: Vec<rusqlite::types::Value> = vec![1i64.into(), place.into(), parent.into(), pos.into(), u.title.clone().into(), now_us.into(), new_guid().into()];
            if modified {
                cols.push("lastModified");
                vals.push(now_us.into());
            }
            if sync_status {
                cols.push("syncStatus");
                vals.push(1i64.into());
            }
            if counter {
                cols.push("syncChangeCounter");
                vals.push(1i64.into());
            }
            let marks = vec!["?"; cols.len()].join(", ");
            tx.execute(&format!("INSERT INTO moz_bookmarks ({}) VALUES ({marks})", cols.join(", ")), rusqlite::params_from_iter(vals))?;
            if fc {
                tx.execute("UPDATE moz_places SET foreign_count = foreign_count + 1 WHERE id = ?1", [place])?;
            }
            touch(&tx, parent)?;
            done.added += 1;
        }
    }

    // 3. Przeniesienia – na koniec folderu docelowego.
    for (guid, parent) in &ch.moves {
        let Some((id, old_parent)) = row_id(&tx, guid)? else { continue };
        let target = match alias.get(parent) {
            Some(t) => *t,
            None => match row_id(&tx, parent)? {
                Some((t, _)) => t,
                None => continue,
            },
        };
        if target == old_parent {
            continue;
        }
        let pos = next_position(&tx, target)?;
        tx.execute("UPDATE moz_bookmarks SET parent = ?1, position = ?2 WHERE id = ?3", params![target, pos, id])?;
        touch(&tx, id)?;
        touch(&tx, target)?;
        parents.insert(old_parent);
        done.moved += 1;
    }

    // 4. Usunięcia.
    for guid in &ch.remove {
        let Some((id, parent)) = row_id(&tx, guid)? else {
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

    // 5. Firefox oczekuje ciągłej numeracji pozycji w folderze.
    for p in &parents {
        let ids: Vec<i64> = {
            let mut s = tx.prepare("SELECT id FROM moz_bookmarks WHERE parent = ?1 ORDER BY position")?;
            let rows = s.query_map([p], |r| r.get(0))?;
            rows.collect::<rusqlite::Result<_>>()?
        };
        for (i, id) in ids.iter().enumerate() {
            tx.execute("UPDATE moz_bookmarks SET position = ?1 WHERE id = ?2 AND position != ?1", params![i as i64, id])?;
        }
        if row_exists(&tx, *p)? {
            touch(&tx, *p)?;
        }
    }

    // 6. Adresy.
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

fn row_exists(tx: &Connection, id: i64) -> Result<bool> {
    Ok(tx.query_row("SELECT 1 FROM moz_bookmarks WHERE id = ?1", [id], |_| Ok(())).optional()?.is_some())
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
        assert_eq!(done, Applied { removed: 1, updated: 1, ..Default::default() });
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
        assert_eq!(done, Applied { updated: 2, ..Default::default() });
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

    fn organize_ops(base: &[Node]) -> Vec<OpRecord> {
        let ids = |p: &str| base.iter().find(|n| n.title.starts_with(p)).unwrap().id.clone();
        vec![
            rec(Op::Rename { changes: vec![crate::ops::TitleChange { id: ids("Ventusky"), title: "Ventusky – radar".into() }] }),
            rec(Op::Organize {
                root: "toolbar".into(),
                moves: vec![
                    crate::ops::MoveTo { id: ids("meteo.pl"), path: vec!["Pogoda".into(), "Prognozy".into()] },
                    crate::ops::MoveTo { id: ids("RADAR"), path: vec!["Pogoda".into(), "Radary".into()] },
                    crate::ops::MoveTo { id: ids("Ventusky"), path: vec!["Pogoda".into(), "Radary".into()] },
                ],
                prune_empty: true,
                base: None,
            }),
        ]
    }

    #[test]
    fn diff_lists_renames_new_folders_parents_first_and_moves() {
        let base = chromium::parse("c", CHROME).unwrap();
        let d = diff(&base, &organize_ops(&base));
        let c = &d["c"];
        assert_eq!(c.set_title.len(), 1);
        // „Pogoda” pasuje do istniejącego „POGODA”, więc nowe są tylko podfoldery.
        let titles: Vec<&str> = c.new_folders.iter().map(|f| f.title.as_str()).collect();
        assert_eq!(titles, vec!["Prognozy", "Radary"]);
        assert!(c.new_folders.iter().all(|f| f.parent == "f1"));
        assert_eq!(c.moves.len(), 3);
        assert!(c.remove.is_empty(), "POGODA ma podfoldery – nie jest pusty");
    }

    #[test]
    fn chromium_organize_roundtrip() {
        let base = chromium::parse("c", CHROME).unwrap();
        let ch = diff(&base, &organize_ops(&base)).remove("c").unwrap();
        let (out, done) = apply_chromium(CHROME, &ch).unwrap();
        assert_eq!((done.renamed, done.folders_created, done.moved), (1, 2, 3));
        let after = chromium::parse("c", &out).unwrap();
        let radary = after.iter().find(|n| n.title == "Radary").unwrap();
        let in_radary: Vec<&str> = after.iter().filter(|n| n.parent_id.as_deref() == Some(radary.id.as_str())).map(|n| n.title.as_str()).collect();
        assert_eq!(in_radary.len(), 2);
        assert!(in_radary.contains(&"Ventusky – radar"));
        assert_eq!(after.len(), base.len() + 2);
        // Unikalne numeryczne id w całym pliku.
        let v: Value = serde_json::from_str(&out).unwrap();
        let mut ids = Vec::new();
        fn collect(v: &Value, out: &mut Vec<String>) {
            if let Some(id) = v.get("id").and_then(Value::as_str) { out.push(id.to_string()); }
            if let Some(c) = v.get("children").and_then(Value::as_array) { for k in c { collect(k, out); } }
        }
        for r in v["roots"].as_object().unwrap().values() { collect(r, &mut ids); }
        let n = ids.len();
        ids.sort();
        ids.dedup();
        assert_eq!(ids.len(), n);
        // Ponowne nałożenie nie tworzy drugiej kopii folderów.
        let (again, d2) = apply_chromium(&out, &ch).unwrap();
        assert_eq!(d2.folders_created, 0);
        assert_eq!(chromium::parse("c", &again).unwrap().len(), after.len());
    }

    #[test]
    fn chromium_prunes_emptied_folder_after_moving_out() {
        let base = chromium::parse("c", CHROME).unwrap();
        let ids = |p: &str| base.iter().find(|n| n.title.starts_with(p)).unwrap().id.clone();
        let ops = vec![rec(Op::Organize {
            root: "toolbar".into(),
            moves: vec![
                crate::ops::MoveTo { id: ids("meteo.pl"), path: vec!["Narzędzia".into()] },
                crate::ops::MoveTo { id: ids("RADAR"), path: vec!["Narzędzia".into()] },
            ],
            prune_empty: true,
            base: None,
        })];
        let ch = diff(&base, &ops).remove("c").unwrap();
        assert_eq!(ch.remove, vec!["f1".to_string()]);
        let (out, _) = apply_chromium(CHROME, &ch).unwrap();
        let after = chromium::parse("c", &out).unwrap();
        assert!(!after.iter().any(|n| n.title == "POGODA"));
        assert_eq!(after.iter().filter(|n| n.url.is_some()).count(), base.iter().filter(|n| n.url.is_some()).count(), "żadna zakładka nie zginęła");
    }

    #[test]
    fn gecko_renames_creates_folders_and_moves() {
        let mut c = firefox_db();
        let ch = Changes {
            set_title: [("bmMeteo2222".to_string(), "Meteo".to_string())].into(),
            new_folders: vec![
                NewFolder { id: "new:Radary".into(), parent: "toolbar_____".into(), title: "Radary".into() },
                NewFolder { id: "new:Radary/Mapy".into(), parent: "new:Radary".into(), title: "Mapy".into() },
            ],
            moves: vec![("bmVentusky0".into(), "new:Radary/Mapy".into()), ("bmVentusky2".into(), "new:Radary/Mapy".into())],
            remove: vec!["folderPogoda".into()],
            ..Default::default()
        };
        let done = apply_gecko(&mut c, &ch).unwrap();
        assert_eq!((done.renamed, done.folders_created, done.moved, done.removed), (1, 2, 2, 1));
        let (radary, rpos): (i64, i64) = c.query_row("SELECT id, position FROM moz_bookmarks WHERE title = 'Mapy'", [], |r| Ok((r.get(0)?, r.get(1)?))).unwrap();
        assert_eq!(rpos, 0);
        let kids: Vec<(String, i64)> = c
            .prepare("SELECT guid, position FROM moz_bookmarks WHERE parent = ?1 ORDER BY position").unwrap()
            .query_map([radary], |r| Ok((r.get(0)?, r.get(1)?))).unwrap().flatten().collect();
        assert_eq!(kids, vec![("bmVentusky0".into(), 0), ("bmVentusky2".into(), 1)]);
        // Pasek: POGODA usunięty (meteo w środku też), zostaje meteo 2 i nowy „Radary” – pozycje ciągłe.
        let bar: Vec<(String, i64)> = c
            .prepare("SELECT title, position FROM moz_bookmarks WHERE parent = 3 ORDER BY position").unwrap()
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?))).unwrap().flatten().collect();
        assert_eq!(bar, vec![("Meteo".into(), 0), ("Radary".into(), 1)]);
        assert!(gecko::read_conn("f", &c).is_ok());
        // Idempotentnie: drugi raz nic nowego.
        let again = apply_gecko(&mut c, &ch).unwrap();
        assert_eq!((again.folders_created, again.moved, again.removed), (0, 0, 0));
    }

    #[test]
    fn chromium_and_gecko_add_missing_bookmarks_once() {
        let base = chromium::parse("c", CHROME).unwrap();
        let items = vec![crate::ops::AddItem { source: "c".into(), root: "toolbar".into(), path: vec!["Zakupy".into()], title: "Allegro".into(), url: "https://allegro.pl/".into() }];
        let ch = diff(&base, &[rec(Op::Add { items })]).remove("c").unwrap();
        assert_eq!((ch.new_folders.len(), ch.new_urls.len()), (1, 1));
        let (out, done) = apply_chromium(CHROME, &ch).unwrap();
        assert_eq!((done.folders_created, done.added), (1, 1));
        let after = chromium::parse("c", &out).unwrap();
        let allegro = after.iter().find(|n| n.title == "Allegro").unwrap();
        let zakupy = after.iter().find(|n| n.title == "Zakupy").unwrap();
        assert_eq!(allegro.parent_id.as_deref(), Some(zakupy.id.as_str()));
        let (_, again) = apply_chromium(&out, &ch).unwrap();
        assert_eq!(again.added, 0, "ponowny zapis nie dubluje");

        let mut c = firefox_db();
        let ch = Changes { new_urls: vec![NewUrl { parent: "toolbar_____".into(), title: "Allegro".into(), url: "https://allegro.pl/".into() }], ..Default::default() };
        let done = apply_gecko(&mut c, &ch).unwrap();
        assert_eq!(done.added + done.skipped_urls, 1);
        if done.added == 1 {
            let n: i64 = c.query_row("SELECT COUNT(*) FROM moz_bookmarks b JOIN moz_places p ON p.id = b.fk WHERE p.url = 'https://allegro.pl/'", [], |r| r.get(0)).unwrap();
            assert_eq!(n, 1);
            assert_eq!(apply_gecko(&mut c, &ch).unwrap().added, 0);
            assert!(gecko::read_conn("f", &c).is_ok());
        }
    }
}
