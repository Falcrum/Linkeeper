//! Przeglądarki oparte na Chromium: Chrome, Edge, Opera, Brave, Vivaldi…
//!
//! Zakładki leżą w pliku JSON `<User Data>/<Profil>/Bookmarks`.
//! Nazwy profili są w `<User Data>/Local State` → `profile.info_cache`.
use super::{file_exists, BrowserDef, FoundProfile};
use crate::model::{Node, NodeKind};
use crate::urlnorm::url_key;
use anyhow::{Context, Result};
use serde_json::Value;
use std::collections::BTreeMap;
use std::path::Path;

/// Różnica między epoką Windows (1601-01-01) a Unix (1970-01-01) w milisekundach.
const WINDOWS_EPOCH_OFFSET_MS: i64 = 11_644_473_600_000;

pub fn discover_profiles(def: &'static BrowserDef, user_data: &Path) -> Vec<FoundProfile> {
    // Katalog profilu → nazwa wyświetlana
    let mut candidates: BTreeMap<String, String> = BTreeMap::new();

    if let Ok(text) = std::fs::read_to_string(user_data.join("Local State")) {
        if let Ok(state) = serde_json::from_str::<Value>(&text) {
            if let Some(cache) = state.pointer("/profile/info_cache").and_then(Value::as_object) {
                for (dir, info) in cache {
                    let name = info.get("name").and_then(Value::as_str).unwrap_or(dir).to_string();
                    candidates.insert(dir.clone(), name);
                }
            }
        }
    }
    // Zawsze sprawdzamy „Default”, a dla starszej Opery także sam katalog główny.
    candidates.entry("Default".into()).or_insert_with(|| "Domyślny".into());

    let mut out: Vec<FoundProfile> = candidates
        .into_iter()
        .filter_map(|(dir, name)| {
            let path = user_data.join(&dir).join("Bookmarks");
            file_exists(&path).then_some(FoundProfile {
                browser: def,
                display_name: name,
                dir_name: dir,
                bookmarks_path: path,
            })
        })
        .collect();

    if out.is_empty() {
        let legacy = user_data.join("Bookmarks");
        if file_exists(&legacy) {
            out.push(FoundProfile { browser: def, dir_name: "Default".into(), display_name: "Domyślny".into(), bookmarks_path: legacy });
        }
    }
    out
}

/// Foldery główne, które pokazujemy, z ich typem.
fn root_kind(key: &str) -> Option<&'static str> {
    match key {
        "bookmark_bar" => Some("toolbar"),
        "other" => Some("other"),
        "synced" => Some("mobile"),
        // Opera
        "speedDial" => Some("speeddial"),
        "unsorted" => Some("unsorted"),
        "userRoot" => Some("other"),
        _ => None,
    }
}

fn root_title(kind: &str, original: &str) -> String {
    match kind {
        "toolbar" => "Pasek zakładek".into(),
        "mobile" => "Zakładki mobilne".into(),
        "speeddial" => "Szybkie wybieranie".into(),
        "unsorted" => "Nieposortowane".into(),
        _ if !original.is_empty() => original.into(),
        _ => "Inne zakładki".into(),
    }
}

pub fn read_file(source_key: &str, path: &Path) -> Result<Vec<Node>> {
    let text = std::fs::read_to_string(path).with_context(|| format!("nie można odczytać {}", path.display()))?;
    let local = path.parent().and_then(local_speed_dial);
    parse_with(source_key, &text, local.as_deref())
}

/// Opera trzyma w „Szybkim wybieraniu” osobny folder dla każdego urządzenia na koncie
/// (np. „KAMIL-HOME”, „SM-S938B”). Tylko folder tego komputera jest naprawdę tutejszy – pozostałe
/// to kopie z innych urządzeń, które Opera Sync odtwarza po każdej zmianie. Guid lokalnego folderu
/// jest w `Secure Preferences` → `speeddial.bookmarks_folder_guid`.
/// Czy profil ma włączoną synchronizację zakładek z kontem (Google, Microsoft, Opera).
/// Chromium trzyma wtedy w pliku `Bookmarks` niepuste `sync_metadata`. Zapis prosto do pliku
/// zostaje w takim profilu zwykle cofnięty albo zmieszany przez serwer synchronizacji.
pub fn account_sync(bookmarks_path: &Path) -> bool {
    let Ok(text) = std::fs::read_to_string(bookmarks_path) else { return false };
    serde_json::from_str::<Value>(&text)
        .ok()
        .and_then(|v| v.get("sync_metadata").and_then(Value::as_str).map(|s| !s.is_empty()))
        .unwrap_or(false)
}

pub fn local_speed_dial(profile_dir: &Path) -> Option<String> {
    ["Secure Preferences", "Preferences"].iter().find_map(|f| {
        let text = std::fs::read_to_string(profile_dir.join(f)).ok()?;
        let v: Value = serde_json::from_str(&text).ok()?;
        v.pointer("/speeddial/bookmarks_folder_guid").and_then(Value::as_str).map(str::to_string)
    })
}

#[cfg(test)]
pub fn parse(source_key: &str, json: &str) -> Result<Vec<Node>> {
    parse_with(source_key, json, None)
}

/// Folder urządzenia w Szybkim wybieraniu Opery (ma `meta_info.speed_dial_root_folder_guid`).
fn speed_dial_device(v: &Value) -> Option<&str> {
    v.pointer("/meta_info/speed_dial_root_folder_guid").and_then(Value::as_str)
}

/// `local_speed_dial` – guid folderu Szybkiego wybierania tego komputera. Foldery innych urządzeń
/// pomijamy: nie są tu do edycji, a ich „duplikaty” wracałyby z synchronizacji.
pub fn parse_with(source_key: &str, json: &str, local_speed_dial: Option<&str>) -> Result<Vec<Node>> {
    let doc: Value = serde_json::from_str(json).context("niepoprawny plik Bookmarks (JSON)")?;
    let roots = doc.get("roots").and_then(Value::as_object).context("brak sekcji `roots`")?;

    let mut nodes = Vec::new();
    let mut pos = 0u32;
    let mut push_root = |key: &str, folder: &Value, nodes: &mut Vec<Node>| {
        if let Some(kind) = root_kind(key) {
            let mut folder = folder.clone();
            if let (Some(local), Some(kids)) = (local_speed_dial, folder.get_mut("children").and_then(Value::as_array_mut)) {
                kids.retain(|k| match speed_dial_device(k) {
                    Some(dev) => dev == local || k.get("guid").and_then(Value::as_str) == Some(local),
                    None => true,
                });
            }
            walk(source_key, &folder, None, pos, Some(kind), nodes);
            pos += 1;
        }
    };

    for key in ["bookmark_bar", "other", "synced"] {
        if let Some(f) = roots.get(key) {
            push_root(key, f, &mut nodes);
        }
    }
    // Opera trzyma dodatkowe drzewa w `custom_root` (kosz i tablice pomijamy).
    if let Some(custom) = roots.get("custom_root").and_then(Value::as_object) {
        for key in ["speedDial", "unsorted", "userRoot"] {
            if let Some(f) = custom.get(key) {
                push_root(key, f, &mut nodes);
            }
        }
    }
    Ok(nodes)
}

fn walk(source: &str, v: &Value, parent: Option<&str>, position: u32, root: Option<&str>, out: &mut Vec<Node>) {
    // GUID jest stabilny między uruchomieniami przeglądarki – na nim opierają się operacje edycji.
    let native_id = v.get("guid").and_then(Value::as_str).or_else(|| v.get("id").and_then(Value::as_str)).unwrap_or("?");
    let id = format!("{source}/{native_id}");
    let name = v.get("name").and_then(Value::as_str).unwrap_or_default();
    let date_added = v
        .get("date_added")
        .and_then(Value::as_str)
        .and_then(|s| s.parse::<i64>().ok())
        .filter(|&us| us > 0)
        .map(|us| us / 1000 - WINDOWS_EPOCH_OFFSET_MS);

    match v.get("type").and_then(Value::as_str) {
        Some("url") => {
            let url = v.get("url").and_then(Value::as_str).unwrap_or_default().to_string();
            out.push(Node {
                id,
                source: source.into(),
                parent_id: parent.map(Into::into),
                kind: NodeKind::Url,
                title: name.into(),
                url_key: url_key(&url),
                url: Some(url),
                date_added,
                position,
                root: None,
            });
        }
        Some("folder") | None => {
            let title = match root {
                Some(kind) => root_title(kind, name),
                None => name.into(),
            };
            out.push(Node {
                id: id.clone(),
                source: source.into(),
                parent_id: parent.map(Into::into),
                kind: NodeKind::Folder,
                title,
                url: None,
                url_key: None,
                date_added,
                position,
                root: root.map(Into::into),
            });
            if let Some(children) = v.get("children").and_then(Value::as_array) {
                for (i, c) in children.iter().enumerate() {
                    walk(source, c, Some(&id), i as u32, None, out);
                }
            }
        }
        Some(_) => {}
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const FIXTURE: &str = include_str!("../../tests/fixtures/chromium_bookmarks.json");
    const OPERA: &str = include_str!("../../tests/fixtures/opera_bookmarks.json");

    #[test]
    fn parses_tree_with_roots_and_nesting() {
        let nodes = parse("chrome:Default", FIXTURE).unwrap();
        let roots: Vec<_> = nodes.iter().filter(|n| n.parent_id.is_none()).collect();
        assert_eq!(roots.len(), 3);
        assert_eq!(roots[0].title, "Pasek zakładek");
        assert_eq!(roots[0].root.as_deref(), Some("toolbar"));

        let pogoda = nodes.iter().find(|n| n.title == "POGODA").unwrap();
        assert_eq!(pogoda.kind, NodeKind::Folder);
        let kids: Vec<_> = nodes.iter().filter(|n| n.parent_id.as_deref() == Some(&pogoda.id)).collect();
        assert_eq!(kids.len(), 2);
        assert_eq!(kids[1].title, "RADAR POGODOWY | Ventusky");
        assert_eq!(kids[1].position, 1);
        assert_eq!(kids[1].url_key.as_deref(), Some("ventusky.com"));
    }

    #[test]
    fn converts_windows_timestamps_to_unix_ms() {
        let nodes = parse("chrome:Default", FIXTURE).unwrap();
        let n = nodes.iter().find(|n| n.title == "RADAR POGODOWY | Ventusky").unwrap();
        // 13350000000000000 µs od 1601 = 2024-01-22T…
        assert_eq!(n.date_added, Some(13_350_000_000_000_000 / 1000 - WINDOWS_EPOCH_OFFSET_MS));
        assert!(n.date_added.unwrap() > 1_700_000_000_000);
    }

    #[test]
    fn opera_custom_roots_skip_trash() {
        let nodes = parse("opera:Default", OPERA).unwrap();
        assert!(nodes.iter().any(|n| n.root.as_deref() == Some("speeddial")));
        assert!(!nodes.iter().any(|n| n.title == "W koszu"));
    }

    #[test]
    fn rejects_garbage() {
        assert!(parse("x", "{not json").is_err());
        assert!(parse("x", "{}").is_err());
    }

    #[test]
    fn opera_skips_speed_dial_folders_of_other_devices() {
        let json = r#"{"roots":{"bookmark_bar":{"type":"folder","name":"","id":"1","children":[]},
          "custom_root":{"speedDial":{"type":"folder","name":"Speed Dials","id":"6","children":[
            {"type":"folder","name":"KAMIL-HOME","id":"10","guid":"g-home","meta_info":{"speed_dial_root_folder_guid":"local-sd"},"children":[
              {"type":"url","name":"Allegro","id":"11","guid":"u1","url":"https://allegro.pl/"}]},
            {"type":"folder","name":"QUESTLINE-KAMIL","id":"20","guid":"g-work","meta_info":{"speed_dial_root_folder_guid":"other-sd"},"children":[
              {"type":"url","name":"Allegro","id":"21","guid":"u2","url":"https://allegro.pl/"}]},
            {"type":"url","name":"Loose","id":"30","guid":"u3","url":"https://loose.pl/"}]}}}}"#;
        let all = parse("opera:Default", json).unwrap();
        assert_eq!(all.iter().filter(|n| n.url.is_some()).count(), 3);
        let local = parse_with("opera:Default", json, Some("local-sd")).unwrap();
        let titles: Vec<&str> = local.iter().map(|n| n.title.as_str()).collect();
        assert!(titles.contains(&"KAMIL-HOME") && !titles.contains(&"QUESTLINE-KAMIL"));
        assert_eq!(local.iter().filter(|n| n.url.is_some()).count(), 2);
    }
}
