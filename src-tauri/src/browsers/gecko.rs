//! Przeglądarki oparte na Gecko: Firefox, Zen, LibreWolf, Waterfox, Floorp.
//!
//! Lista profili jest w `profiles.ini`, zakładki w bazie SQLite `places.sqlite`.
//! Działająca przeglądarka trzyma bazę otwartą, więc czytamy jej kopię (razem z plikiem `-wal`).
use super::{file_exists, BrowserDef, FoundProfile};
use crate::model::{Node, NodeKind};
use crate::urlnorm::url_key;
use anyhow::{Context, Result};
use rusqlite::Connection;
use std::collections::HashMap;
use std::path::{Path, PathBuf};

pub fn discover_profiles(def: &'static BrowserDef, root: &Path) -> Vec<FoundProfile> {
    let Ok(ini) = std::fs::read_to_string(root.join("profiles.ini")) else {
        return Vec::new();
    };
    parse_profiles_ini(&ini)
        .into_iter()
        .filter_map(|p| {
            let dir = if p.is_relative { root.join(&p.path) } else { PathBuf::from(&p.path) };
            let places = dir.join("places.sqlite");
            if !file_exists(&places) {
                return None;
            }
            let dir_name = dir.file_name()?.to_string_lossy().into_owned();
            Some(FoundProfile { browser: def, display_name: p.name, dir_name, bookmarks_path: places })
        })
        .collect()
}

#[derive(Debug, PartialEq)]
pub struct IniProfile {
    pub name: String,
    pub path: String,
    pub is_relative: bool,
}

/// Minimalny parser `profiles.ini` – bierze tylko sekcje `[ProfileN]`
/// (pomija m.in. `[BackgroundTasksProfiles]` i `[Install…]`).
pub fn parse_profiles_ini(text: &str) -> Vec<IniProfile> {
    let mut out = Vec::new();
    let mut cur: Option<HashMap<String, String>> = None;
    let flush = |cur: &mut Option<HashMap<String, String>>, out: &mut Vec<IniProfile>| {
        if let Some(m) = cur.take() {
            if let Some(path) = m.get("path") {
                out.push(IniProfile {
                    name: m.get("name").cloned().unwrap_or_else(|| path.clone()),
                    path: path.replace('/', "\\"),
                    is_relative: m.get("isrelative").map(|v| v == "1").unwrap_or(true),
                });
            }
        }
    };
    for line in text.lines().map(str::trim) {
        if line.starts_with('[') {
            flush(&mut cur, &mut out);
            let section = line.trim_matches(|c| c == '[' || c == ']');
            cur = section.starts_with("Profile").then(HashMap::new);
        } else if let (Some(m), Some((k, v))) = (cur.as_mut(), line.split_once('=')) {
            m.insert(k.trim().to_ascii_lowercase(), v.trim().to_string());
        }
    }
    flush(&mut cur, &mut out);
    out
}

/// Kopiuje `places.sqlite` (+ WAL) do katalogu tymczasowego i odczytuje zakładki.
pub fn read_file(source_key: &str, places: &Path) -> Result<Vec<Node>> {
    let tmp = std::env::temp_dir().join(format!("bookmend-{}-{}", std::process::id(), crate::model::now_ms()));
    std::fs::create_dir_all(&tmp)?;
    let result = (|| -> Result<Vec<Node>> {
        let copy = tmp.join("places.sqlite");
        std::fs::copy(places, &copy).with_context(|| format!("nie można skopiować {}", places.display()))?;
        let wal = places.with_file_name("places.sqlite-wal");
        if file_exists(&wal) {
            // Bez WAL zobaczylibyśmy stan sprzed ostatnich zmian – kopiujemy, jeśli się da.
            let _ = std::fs::copy(&wal, tmp.join("places.sqlite-wal"));
        }
        let conn = Connection::open(&copy)?;
        read_conn(source_key, &conn)
    })();
    let _ = std::fs::remove_dir_all(&tmp);
    result
}

/// Typy w `moz_bookmarks.type`.
const TYPE_URL: i64 = 1;
const TYPE_FOLDER: i64 = 2;

fn root_info(guid: &str) -> Option<(&'static str, &'static str)> {
    match guid {
        "toolbar_____" => Some(("toolbar", "Pasek zakładek")),
        "menu________" => Some(("menu", "Menu zakładek")),
        "unfiled_____" => Some(("other", "Inne zakładki")),
        "mobile______" => Some(("mobile", "Zakładki mobilne")),
        _ => None,
    }
}

struct Row {
    id: i64,
    kind: i64,
    parent: i64,
    position: i64,
    title: Option<String>,
    date_added: Option<i64>,
    guid: String,
    url: Option<String>,
}

pub fn read_conn(source_key: &str, conn: &Connection) -> Result<Vec<Node>> {
    let mut stmt = conn.prepare(
        "SELECT b.id, b.type, b.parent, b.position, b.title, b.dateAdded, b.guid, p.url
         FROM moz_bookmarks b LEFT JOIN moz_places p ON p.id = b.fk
         ORDER BY b.parent, b.position",
    )?;
    let rows: Vec<Row> = stmt
        .query_map([], |r| {
            Ok(Row {
                id: r.get(0)?,
                kind: r.get(1)?,
                parent: r.get::<_, Option<i64>>(2)?.unwrap_or(0),
                position: r.get::<_, Option<i64>>(3)?.unwrap_or(0),
                title: r.get(4)?,
                date_added: r.get(5)?,
                guid: r.get::<_, Option<String>>(6)?.unwrap_or_default(),
                url: r.get(7)?,
            })
        })?
        .collect::<rusqlite::Result<_>>()?;

    let mut children: HashMap<i64, Vec<&Row>> = HashMap::new();
    for r in &rows {
        children.entry(r.parent).or_default().push(r);
    }

    // Kolejność folderów głównych jak w Firefoksie: pasek, menu, inne, mobilne.
    let order = ["toolbar_____", "menu________", "unfiled_____", "mobile______"];
    let mut nodes = Vec::new();
    for (pos, guid) in order.iter().enumerate() {
        if let Some(root) = rows.iter().find(|r| r.guid == *guid) {
            let (kind, title) = root_info(guid).expect("known root");
            emit(source_key, root, None, pos as u32, Some((kind, title)), &children, &mut nodes);
        }
    }
    Ok(nodes)
}

fn emit(
    source: &str,
    r: &Row,
    parent: Option<&str>,
    position: u32,
    root: Option<(&str, &str)>,
    children: &HashMap<i64, Vec<&Row>>,
    out: &mut Vec<Node>,
) {
    let id = format!("{source}/{}", r.guid);
    let date_added = r.date_added.filter(|&us| us > 0).map(|us| us / 1000);
    match r.kind {
        TYPE_URL => {
            let url = r.url.clone().unwrap_or_default();
            out.push(Node {
                id,
                source: source.into(),
                parent_id: parent.map(Into::into),
                kind: NodeKind::Url,
                title: r.title.clone().unwrap_or_default(),
                url_key: url_key(&url),
                url: Some(url),
                date_added,
                position,
                root: None,
            });
        }
        TYPE_FOLDER => {
            out.push(Node {
                id: id.clone(),
                source: source.into(),
                parent_id: parent.map(Into::into),
                kind: NodeKind::Folder,
                title: root.map(|(_, t)| t.to_string()).unwrap_or_else(|| r.title.clone().unwrap_or_default()),
                url: None,
                url_key: None,
                date_added,
                position,
                root: root.map(|(k, _)| k.to_string()),
            });
            if let Some(kids) = children.get(&r.id) {
                // Pozycje liczymy od nowa, bo separatory (type 3) pomijamy.
                let visible = kids.iter().filter(|k| k.kind == TYPE_URL || k.kind == TYPE_FOLDER);
                for (i, k) in visible.enumerate() {
                    emit(source, k, Some(&id), i as u32, None, children, out);
                }
            }
        }
        _ => {}
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn profiles_ini_skips_background_tasks() {
        let ini = "[General]\nStartWithLastProfile=1\n\n[Profile0]\nName=default-release\nIsRelative=1\nPath=Profiles/abc.default-release\n\n[Profile1]\nName=praca\nIsRelative=0\nPath=D:\\FF\\praca\n\n[BackgroundTasksProfiles]\nX=fq8ccg8p.MozillaBackgroundTask\n\n[Install308046B0AF4A39CB]\nDefault=Profiles/abc.default-release\n";
        let p = parse_profiles_ini(ini);
        assert_eq!(p.len(), 2);
        assert_eq!(p[0], IniProfile { name: "default-release".into(), path: r"Profiles\abc.default-release".into(), is_relative: true });
        assert!(!p[1].is_relative);
    }

    fn fixture_db() -> Connection {
        let c = Connection::open_in_memory().unwrap();
        c.execute_batch(
            "CREATE TABLE moz_places (id INTEGER PRIMARY KEY, url TEXT, title TEXT);
             CREATE TABLE moz_bookmarks (id INTEGER PRIMARY KEY, type INTEGER, fk INTEGER, parent INTEGER,
                position INTEGER, title TEXT, dateAdded INTEGER, guid TEXT);
             INSERT INTO moz_places VALUES (1,'https://www.ventusky.com/','Ventusky'),(2,'https://meteo.pl/','meteo'),(3,'place:tag=x',NULL);
             INSERT INTO moz_bookmarks VALUES
               (1,2,NULL,0,0,'',0,'root________'),
               (2,2,NULL,1,0,'menu',0,'menu________'),
               (3,2,NULL,1,1,'toolbar',0,'toolbar_____'),
               (4,2,NULL,1,2,'tags',0,'tags________'),
               (5,2,NULL,1,3,'unfiled',0,'unfiled_____'),
               (6,2,NULL,1,4,'mobile',0,'mobile______'),
               (10,2,NULL,3,0,'POGODA',1700000000000000,'folderPogoda'),
               (11,1,1,10,0,'RADAR POGODOWY | Ventusky',1700000000000000,'bmVentusky0'),
               (12,3,NULL,10,1,NULL,0,'separator01'),
               (13,1,2,10,2,'meteo.pl',0,'bmMeteo0000'),
               (14,2,NULL,4,0,'mytag',0,'tagFolder00'),
               (15,1,1,14,0,NULL,0,'tagEntry000');",
        )
        .unwrap();
        c
    }

    #[test]
    fn reads_tree_skipping_tags_and_separators() {
        let nodes = read_conn("firefox:p", &fixture_db()).unwrap();
        let roots: Vec<_> = nodes.iter().filter(|n| n.parent_id.is_none()).map(|n| n.title.as_str()).collect();
        assert_eq!(roots, ["Pasek zakładek", "Menu zakładek", "Inne zakładki", "Zakładki mobilne"]);
        assert!(!nodes.iter().any(|n| n.title == "mytag"));

        let urls: Vec<_> = nodes.iter().filter(|n| n.kind == NodeKind::Url).collect();
        assert_eq!(urls.len(), 2);
        assert_eq!(urls[0].url_key.as_deref(), Some("ventusky.com"));
        assert_eq!(urls[0].date_added, Some(1_700_000_000_000));
        assert_eq!(urls[1].position, 1, "separator nie zajmuje pozycji");
        assert_eq!(urls[1].parent_id.as_deref(), Some("firefox:p/folderPogoda"));
    }
}
