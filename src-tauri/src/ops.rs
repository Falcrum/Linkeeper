//! Operacje edycji biblioteki – każda zmiana użytkownika to wpis w historii.
//!
//! Historia leży w SQLite obok skanu i jest nakładana na świeży skan, więc
//! ponowne skanowanie nie gubi zmian. Cofanie = oznaczenie wpisu jako `undone`.
//! Do przeglądarek zmiany trafiają dopiero przy synchronizacji (po backupie).
use crate::model::{Node, NodeKind};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};

/// Prefiks natywnego id folderu utworzonego przez Linkeepera (jeszcze nie ma go w przeglądarce).
pub const NEW_PREFIX: &str = "new:";

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum Op {
    /// Usuwa węzły (foldery razem z zawartością).
    Remove { ids: Vec<String> },
    /// Zmienia adresy zakładek (np. na docelowy adres przekierowania).
    SetUrl { changes: Vec<UrlChange> },
    /// Zmienia nazwy zakładek lub folderów.
    Rename { changes: Vec<TitleChange> },
    /// Przenosi zakładki do folderów tematycznych (tworząc brakujące) w każdym profilu.
    #[serde(rename_all = "camelCase")]
    Organize {
        /// Gdzie utworzyć foldery tematyczne: `toolbar` (pasek zakładek) albo `other`.
        root: String,
        moves: Vec<MoveTo>,
        /// Usuń foldery, które po przeniesieniu zostały puste.
        prune_empty: bool,
        /// Folder, w którym powstają foldery tematyczne (zamiast folderu głównego). Gdy podany,
        /// porządkowanie dotyczy tylko profilu tego folderu.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        base: Option<String>,
    },
    /// Dodaje zakładki, których brakuje w danym profilu (np. skopiowane z innej przeglądarki).
    Add { items: Vec<AddItem> },
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct AddItem {
    /// Klucz profilu docelowego.
    pub source: String,
    /// Rodzaj folderu głównego (`toolbar`, `other`…); gdy go brak w profilu – „Inne zakładki”.
    pub root: String,
    /// Ścieżka folderów pod folderem głównym (brakujące zostaną utworzone).
    pub path: Vec<String>,
    pub title: String,
    pub url: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct UrlChange {
    pub id: String,
    pub url: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct TitleChange {
    pub id: String,
    pub title: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct MoveTo {
    pub id: String,
    /// Ścieżka folderów pod folderem głównym, np. `["Pogoda", "Radary"]`.
    pub path: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OpRecord {
    pub seq: i64,
    pub label: String,
    pub op: Op,
    pub created_at: i64,
    pub undone: bool,
    /// Zapisana już do przeglądarek – nie nakładamy jej ponownie i nie da się jej cofnąć.
    pub synced: bool,
}

/// Nakłada aktywne (niecofnięte, niezapisane) operacje na węzły ze skanu – po kolei.
pub fn apply(mut nodes: Vec<Node>, ops: &[OpRecord]) -> Vec<Node> {
    for r in ops.iter().filter(|r| !r.undone && !r.synced) {
        nodes = apply_one(nodes, &r.op);
    }
    nodes
}

fn apply_one(mut nodes: Vec<Node>, op: &Op) -> Vec<Node> {
    match op {
        Op::Remove { ids } => remove_subtrees(nodes, ids.iter().map(String::as_str).collect()),
        Op::SetUrl { changes } => {
            let m: HashMap<&str, &str> = changes.iter().map(|c| (c.id.as_str(), c.url.as_str())).collect();
            for n in nodes.iter_mut().filter(|n| n.kind == NodeKind::Url) {
                if let Some(u) = m.get(n.id.as_str()) {
                    n.url = Some((*u).to_string());
                    n.url_key = crate::urlnorm::url_key(u);
                }
            }
            nodes
        }
        Op::Rename { changes } => {
            let m: HashMap<&str, &str> = changes.iter().map(|c| (c.id.as_str(), c.title.as_str())).collect();
            for n in nodes.iter_mut() {
                if let Some(t) = m.get(n.id.as_str()) {
                    let t = t.trim();
                    if !t.is_empty() {
                        n.title = t.to_string();
                    }
                }
            }
            nodes
        }
        Op::Organize { root, moves, prune_empty, base } => organize(nodes, root, moves, *prune_empty, base.as_deref()),
        Op::Add { items } => add_items(nodes, items),
    }
}

fn remove_subtrees(nodes: Vec<Node>, removed: HashSet<&str>) -> Vec<Node> {
    if removed.is_empty() {
        return nodes;
    }
    let mut children: HashMap<&str, Vec<&str>> = HashMap::new();
    for n in &nodes {
        if let Some(p) = &n.parent_id {
            children.entry(p.as_str()).or_default().push(n.id.as_str());
        }
    }
    let mut all: HashSet<String> = HashSet::new();
    let mut stack: Vec<&str> = removed.into_iter().collect();
    while let Some(id) = stack.pop() {
        if all.insert(id.to_string()) {
            if let Some(kids) = children.get(id) {
                stack.extend(kids.iter().copied());
            }
        }
    }
    nodes.into_iter().filter(|n| !all.contains(&n.id)).collect()
}

/// Folder główny profilu, w którym tworzymy foldery tematyczne.
fn target_root<'a>(nodes: &'a [Node], source: &str, want: &str) -> Option<&'a Node> {
    let order: &[&str] = if want == "other" { &["other", "unsorted", "menu", "toolbar"] } else { &["toolbar", "other", "unsorted", "menu"] };
    order.iter().find_map(|r| nodes.iter().find(|n| n.source == source && n.parent_id.is_none() && n.root.as_deref() == Some(*r)))
}

/// Dodaje brakujące zakładki. Jeśli profil ma już stronę o tym samym adresie (gdziekolwiek),
/// pomijamy ją – dodawanie nigdy nie tworzy duplikatów.
fn add_items(mut nodes: Vec<Node>, items: &[AddItem]) -> Vec<Node> {
    let mut next_pos: HashMap<String, u32> = HashMap::new();
    for n in &nodes {
        if let Some(p) = &n.parent_id {
            let e = next_pos.entry(p.clone()).or_insert(0);
            *e = (*e).max(n.position + 1);
        }
    }
    let mut folder_by_name: HashMap<(String, String), String> = HashMap::new();
    for n in nodes.iter().filter(|n| n.kind == NodeKind::Folder) {
        if let Some(p) = &n.parent_id {
            folder_by_name.entry((p.clone(), n.title.trim().to_lowercase())).or_insert_with(|| n.id.clone());
        }
    }
    let mut present: HashSet<(String, String)> =
        nodes.iter().filter_map(|n| Some((n.source.clone(), n.url_key.clone().or_else(|| n.url.clone())?))).collect();
    let mut created: Vec<Node> = Vec::new();

    for it in items {
        let key = crate::urlnorm::url_key(&it.url).unwrap_or_else(|| it.url.clone());
        if present.contains(&(it.source.clone(), key.clone())) {
            continue;
        }
        let want = if it.root == "toolbar" { "toolbar" } else { "other" };
        let root_id = nodes
            .iter()
            .find(|n| n.source == it.source && n.parent_id.is_none() && n.root.as_deref() == Some(it.root.as_str()))
            .or_else(|| target_root(&nodes, &it.source, want))
            .map(|n| n.id.clone());
        let Some(mut parent) = root_id else { continue };
        let mut so_far = String::new();
        for seg in it.path.iter().map(|s| s.trim()).filter(|s| !s.is_empty()) {
            so_far = if so_far.is_empty() { seg.to_string() } else { format!("{so_far}/{seg}") };
            let fkey = (parent.clone(), seg.to_lowercase());
            parent = match folder_by_name.get(&fkey) {
                Some(id) => id.clone(),
                None => {
                    let id = format!("{}/{NEW_PREFIX}{}:{so_far}", it.source, it.root);
                    let pos = next_pos.entry(parent.clone()).or_insert(0);
                    created.push(Node {
                        id: id.clone(),
                        source: it.source.clone(),
                        parent_id: Some(parent.clone()),
                        kind: NodeKind::Folder,
                        title: seg.to_string(),
                        url: None,
                        url_key: None,
                        date_added: Some(crate::model::now_ms()),
                        position: *pos,
                        root: None,
                    });
                    *pos += 1;
                    folder_by_name.insert(fkey, id.clone());
                    id
                }
            };
        }
        let pos = next_pos.entry(parent.clone()).or_insert(0);
        created.push(Node {
            id: format!("{}/{NEW_PREFIX}url:{key}", it.source),
            source: it.source.clone(),
            parent_id: Some(parent),
            kind: NodeKind::Url,
            title: it.title.clone(),
            url: Some(it.url.clone()),
            url_key: crate::urlnorm::url_key(&it.url),
            date_added: Some(crate::model::now_ms()),
            position: *pos,
            root: None,
        });
        *pos += 1;
        present.insert((it.source.clone(), key));
    }
    nodes.extend(created);
    nodes
}

fn organize(mut nodes: Vec<Node>, root: &str, moves: &[MoveTo], prune_empty: bool, base: Option<&str>) -> Vec<Node> {
    let idx: HashMap<String, usize> = nodes.iter().enumerate().map(|(i, n)| (n.id.clone(), i)).collect();
    // Następna wolna pozycja w każdym folderze.
    let mut next_pos: HashMap<String, u32> = HashMap::new();
    for n in &nodes {
        if let Some(p) = &n.parent_id {
            let e = next_pos.entry(p.clone()).or_insert(0);
            *e = (*e).max(n.position + 1);
        }
    }
    let mut created: Vec<Node> = Vec::new();
    // (rodzic, tytuł małymi literami) → id folderu – istniejące i nowe.
    let mut folder_by_name: HashMap<(String, String), String> = HashMap::new();
    for n in nodes.iter().filter(|n| n.kind == NodeKind::Folder) {
        if let Some(p) = &n.parent_id {
            folder_by_name.entry((p.clone(), n.title.trim().to_lowercase())).or_insert_with(|| n.id.clone());
        }
    }
    let mut emptied: HashSet<String> = HashSet::new();
    let sources: HashSet<String> = nodes.iter().map(|n| n.source.clone()).collect();
    let roots: HashMap<String, String> = match base {
        // Folder bazowy: tylko jego profil; gdy folder zniknął – nic nie przenosimy.
        Some(b) => nodes
            .iter()
            .find(|n| n.id == b && n.kind == NodeKind::Folder)
            .map(|n| HashMap::from([(n.source.clone(), n.id.clone())]))
            .unwrap_or_default(),
        None => sources.into_iter().filter_map(|s| target_root(&nodes, &s, root).map(|r| (s, r.id.clone()))).collect(),
    };
    // Id nowych folderów musi być unikalne także względem porządkowania w innym miejscu profilu.
    let scope = base.map(|b| format!("in:{}:", b.split_once('/').map_or(b, |x| x.1))).unwrap_or_default();

    for m in moves {
        let Some(&i) = idx.get(&m.id) else { continue };
        if nodes[i].kind != NodeKind::Url {
            continue;
        }
        let path: Vec<&str> = m.path.iter().map(|s| s.trim()).filter(|s| !s.is_empty()).collect();
        if path.is_empty() {
            continue;
        }
        let source = nodes[i].source.clone();
        let Some(root_id) = roots.get(&source) else { continue };
        let mut parent = root_id.clone();
        let mut so_far = String::new();
        for seg in &path {
            so_far = if so_far.is_empty() { seg.to_string() } else { format!("{so_far}/{seg}") };
            let key = (parent.clone(), seg.to_lowercase());
            parent = match folder_by_name.get(&key) {
                Some(id) => id.clone(),
                None => {
                    let id = format!("{source}/{NEW_PREFIX}{scope}{so_far}");
                    let pos = next_pos.entry(parent.clone()).or_insert(0);
                    created.push(Node {
                        id: id.clone(),
                        source: source.clone(),
                        parent_id: Some(parent.clone()),
                        kind: NodeKind::Folder,
                        title: seg.to_string(),
                        url: None,
                        url_key: None,
                        date_added: Some(crate::model::now_ms()),
                        position: *pos,
                        root: None,
                    });
                    *pos += 1;
                    folder_by_name.insert(key, id.clone());
                    id
                }
            };
        }
        if nodes[i].parent_id.as_deref() == Some(parent.as_str()) {
            continue;
        }
        if let Some(old) = nodes[i].parent_id.take() {
            emptied.insert(old);
        }
        let pos = next_pos.entry(parent.clone()).or_insert(0);
        nodes[i].parent_id = Some(parent);
        nodes[i].position = *pos;
        *pos += 1;
    }
    nodes.extend(created);

    if prune_empty {
        // Usuwamy tylko foldery opróżnione przez to przeniesienie (i ich puste rodziców), nigdy główne.
        loop {
            let has_kids: HashSet<&str> = nodes.iter().filter_map(|n| n.parent_id.as_deref()).collect();
            let gone: HashSet<String> = nodes
                .iter()
                .filter(|n| n.kind == NodeKind::Folder && n.parent_id.is_some() && n.root.is_none())
                .filter(|n| emptied.contains(&n.id) && !has_kids.contains(n.id.as_str()))
                .map(|n| n.id.clone())
                .collect();
            if gone.is_empty() {
                break;
            }
            for n in nodes.iter().filter(|n| gone.contains(&n.id)) {
                if let Some(p) = &n.parent_id {
                    emptied.insert(p.clone());
                }
            }
            nodes.retain(|n| !gone.contains(&n.id));
        }
    }
    nodes
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::browsers::chromium;

    fn rec(seq: i64, ids: &[&str], undone: bool) -> OpRecord {
        OpRecord {
            seq,
            label: "x".into(),
            op: Op::Remove { ids: ids.iter().map(|s| s.to_string()).collect() },
            created_at: 0,
            undone,
            synced: false,
        }
    }

    fn nodes() -> Vec<Node> {
        chromium::parse("c", include_str!("../tests/fixtures/chromium_bookmarks.json")).unwrap()
    }

    #[test]
    fn remove_url_and_folder_subtree() {
        let base = nodes();
        let total = base.len();
        let ventusky = base.iter().find(|n| n.title == "Ventusky").unwrap().id.clone();
        let pogoda = base.iter().find(|n| n.title == "POGODA").unwrap().id.clone();

        let after = apply(base.clone(), &[rec(1, &[&ventusky], false)]);
        assert_eq!(after.len(), total - 1);

        let after = apply(base, &[rec(1, &[&pogoda], false)]);
        assert_eq!(after.len(), total - 3, "folder + 2 linki");
        assert!(!after.iter().any(|n| n.title.contains("Ventusky |")));
    }

    #[test]
    fn undone_ops_are_ignored_and_unknown_ids_are_harmless() {
        let base = nodes();
        let total = base.len();
        let id = base[3].id.clone();
        assert_eq!(apply(base.clone(), &[rec(1, &[&id], true)]).len(), total);
        assert_eq!(apply(base, &[rec(1, &["nie/istnieje"], false)]).len(), total);
    }

    #[test]
    fn op_json_shape_is_stable() {
        let op = Op::Remove { ids: vec!["a".into()] };
        assert_eq!(serde_json::to_string(&op).unwrap(), r#"{"type":"remove","ids":["a"]}"#);
    }

    #[test]
    fn set_url_updates_url_and_key_and_can_be_undone() {
        let base = nodes();
        let id = base.iter().find(|n| n.title == "Ventusky").unwrap().id.clone();
        let op = |undone| OpRecord {
            seq: 2,
            label: "url".into(),
            op: Op::SetUrl { changes: vec![UrlChange { id: id.clone(), url: "https://www.ventusky.com/pl".into() }] },
            created_at: 0,
            undone,
            synced: false,
        };
        let after = apply(base.clone(), &[op(false)]);
        let n = after.iter().find(|n| n.id == id).unwrap();
        assert_eq!(n.url.as_deref(), Some("https://www.ventusky.com/pl"));
        assert_eq!(n.url_key.as_deref(), Some("ventusky.com/pl"));
        let undone = apply(base, &[op(true)]);
        assert_ne!(undone.iter().find(|n| n.id == id).unwrap().url.as_deref(), Some("https://www.ventusky.com/pl"));
    }

    fn op(op: Op) -> OpRecord {
        OpRecord { seq: 1, label: "x".into(), op, created_at: 0, undone: false, synced: false }
    }

    fn mv(base: &[Node], titles: &[&str], path: &[&str]) -> Vec<MoveTo> {
        titles
            .iter()
            .map(|t| MoveTo {
                id: base.iter().find(|n| n.title.starts_with(t)).unwrap().id.clone(),
                path: path.iter().map(|s| s.to_string()).collect(),
            })
            .collect()
    }

    #[test]
    fn rename_changes_titles_and_ignores_blank() {
        let base = nodes();
        let id = base.iter().find(|n| n.title == "Ventusky").unwrap().id.clone();
        let other = base.iter().find(|n| n.title == "POGODA").unwrap().id.clone();
        let after = apply(base, &[op(Op::Rename { changes: vec![TitleChange { id: id.clone(), title: " Radar ".into() }, TitleChange { id: other.clone(), title: "  ".into() }] })]);
        assert_eq!(after.iter().find(|n| n.id == id).unwrap().title, "Radar");
        assert_eq!(after.iter().find(|n| n.id == other).unwrap().title, "POGODA");
    }

    #[test]
    fn organize_reuses_existing_folder_and_creates_missing_ones() {
        let base = nodes();
        let moves = mv(&base, &["meteo.pl", "RADAR"], &["Pogoda", "Radary"]);
        let after = apply(base.clone(), &[op(Op::Organize { root: "toolbar".into(), moves, prune_empty: true, base: None })]);
        let pogoda = after.iter().find(|n| n.title == "POGODA").expect("istniejący folder zostaje (ma podfolder)");
        let radary = after.iter().find(|n| n.title == "Radary").unwrap();
        assert!(radary.id.contains("/new:"), "nowy folder ma tymczasowe id");
        assert_eq!(radary.parent_id.as_deref(), Some(pogoda.id.as_str()), "nazwa dopasowana bez względu na wielkość liter");
        let kids: Vec<_> = after.iter().filter(|n| n.parent_id.as_deref() == Some(radary.id.as_str())).collect();
        assert_eq!(kids.len(), 2);
        assert_eq!(after.len(), base.len() + 1);
    }

    #[test]
    fn organize_prunes_only_emptied_folders_and_is_undoable() {
        let base = nodes();
        let moves = mv(&base, &["meteo.pl", "RADAR"], &["Narzędzia"]);
        let rec_on = op(Op::Organize { root: "toolbar".into(), moves: moves.clone(), prune_empty: true, base: None });
        let after = apply(base.clone(), &[rec_on.clone()]);
        assert!(!after.iter().any(|n| n.title == "POGODA"), "opróżniony folder usunięty");
        assert!(after.iter().any(|n| n.title == "Other bookmarks"), "puste foldery główne zostają");
        let kept = apply(base.clone(), &[op(Op::Organize { root: "toolbar".into(), moves, prune_empty: false, base: None })]);
        assert!(kept.iter().any(|n| n.title == "POGODA"));
        let undone = OpRecord { undone: true, ..rec_on };
        assert_eq!(apply(base.clone(), &[undone]), base);
    }

    #[test]
    fn organize_inside_a_folder_touches_only_that_profile() {
        let mut base = nodes();
        // Druga przeglądarka z tą samą stroną – nie może się ruszyć.
        let other: Vec<Node> = base.iter().map(|n| Node { id: format!("x{}", n.id), source: "edge:Default".into(), parent_id: n.parent_id.as_ref().map(|p| format!("x{p}")), ..n.clone() }).collect();
        base.extend(other);
        let pogoda = base.iter().find(|n| n.title == "POGODA" && n.source != "edge:Default").unwrap().id.clone();
        let mut moves = mv(&base, &["meteo.pl"], &["Prognozy"]);
        let edge_copy = base.iter().find(|n| n.title.starts_with("meteo.pl") && n.source == "edge:Default").unwrap().id.clone();
        moves.push(MoveTo { id: edge_copy.clone(), path: vec!["Prognozy".into()] });
        let after = apply(base.clone(), &[op(Op::Organize { root: "toolbar".into(), moves, prune_empty: false, base: Some(pogoda.clone()) })]);
        let prognozy = after.iter().find(|n| n.title == "Prognozy").unwrap();
        assert_eq!(prognozy.parent_id.as_deref(), Some(pogoda.as_str()), "folder tematyczny powstaje w wybranym folderze");
        assert_eq!(after.iter().filter(|n| n.title == "Prognozy").count(), 1);
        let e_before = base.iter().find(|n| n.id == edge_copy).unwrap();
        let e_after = after.iter().find(|n| n.id == edge_copy).unwrap();
        assert_eq!(e_before.parent_id, e_after.parent_id, "inny profil bez zmian");
    }

    #[test]
    fn organize_json_shape_is_stable() {
        let o = Op::Organize { root: "toolbar".into(), moves: vec![MoveTo { id: "a".into(), path: vec!["X".into()] }], prune_empty: true, base: None };
        let v = serde_json::to_value(&o).unwrap();
        assert_eq!(v["type"], "organize");
        assert_eq!(v["pruneEmpty"], true);
    }

    #[test]
    fn add_creates_missing_folders_and_skips_pages_already_there() {
        let base = nodes();
        let src = base[0].source.clone();
        let existing_url = base.iter().find(|n| n.url.is_some()).unwrap().url.clone().unwrap();
        let items = vec![
            AddItem { source: src.clone(), root: "toolbar".into(), path: vec!["Zakupy".into(), "Elektronika".into()], title: "Media Expert".into(), url: "https://www.mediaexpert.pl/".into() },
            AddItem { source: src.clone(), root: "toolbar".into(), path: vec!["Zakupy".into()], title: "Duplikat".into(), url: existing_url },
            AddItem { source: src.clone(), root: "speeddial".into(), path: vec![], title: "Allegro".into(), url: "https://allegro.pl/".into() },
        ];
        let rec = op(Op::Add { items });
        let after = apply(base.clone(), &[rec.clone()]);
        assert_eq!(after.len(), base.len() + 4, "2 foldery + 2 zakładki, bez duplikatu");
        let me = after.iter().find(|n| n.title == "Media Expert").unwrap();
        let elektronika = after.iter().find(|n| n.title == "Elektronika").unwrap();
        assert_eq!(me.parent_id.as_deref(), Some(elektronika.id.as_str()));
        // Brak Szybkiego wybierania w profilu → „Inne zakładki”.
        let allegro = after.iter().find(|n| n.title == "Allegro").unwrap();
        let parent = after.iter().find(|n| Some(n.id.as_str()) == allegro.parent_id.as_deref()).unwrap();
        assert_eq!(parent.root.as_deref(), Some("other"));
        // Ponowne nałożenie na wynik nic nie dodaje.
        assert_eq!(apply(after.clone(), &[rec]).len(), after.len());
    }
}
