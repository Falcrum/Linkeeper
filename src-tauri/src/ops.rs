//! Opepub fn apply(mut nodes: Vec<Node>, ops: &[OpRecord]) -> Vec<Node> {
    let mut removed: HashSet<&str> = HashSet::new();
    let mut urls: HashMap<&str, &str> = HashMap::new();
    for r in ops.iter().filter(|r| !r.undone) {
        match &r.op {
            Op::Remove { ids } => removed.extend(ids.iter().map(String::as_str)),
            Op::SetUrl { changes } => {
                for c in changes {
                    urls.insert(c.id.as_str(), c.url.as_str());
                }
            }
        }
    }
    if !urls.is_empty() {
        for n in nodes.iter_mut() {
            if let Some(u) = urls.get(n.id.as_str()) {
                n.url = Some((*u).to_string());
                n.url_key = crate::urlnorm::url_key(u);
            }
        }
    }acje edycji biblioteki – każda zmiana użytkownika to wpis w historii.
//!
//! Historia leży w SQLite obok skanu i jest nakładana na świeży skan, więc
//! ponowne skanowanie nie gubi zmian. Cofanie = oznaczenie wpisu jako `undone`.
//! Do przeglądarek zmiany trafiają dopiero przy synchronizacji (po backupie).
use crate::model::Node;
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum Op {
    /// Usuwa węzły (foldery razem z zawartością).
    Remove { ids: Vec<String> },
    /// Zmienia adresy zakładek (np. na docelowy adres przekierowania).
    SetUrl { changes: Vec<UrlChange> },
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct UrlChange {
    pub id: String,
    pub url: String,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OpRecord {
    pub seq: i64,
    pub label: String,
    pub op: Op,
    pub created_at: i64,
    pub undone: bool,
}

/// Nakłada aktywne (niecofnięte) operacje na węzły ze skanu.
pub fn apply(mut nodes: Vec<Node>, ops: &[OpRecord]) -> Vec<Node> {
    let mut removed: HashSet<&str> = HashSet::new();
    let mut urls: HashMap<&str, &str> = HashMap::new();
    for r in ops.iter().filter(|r| !r.undone) {
        match &r.op {
            Op::Remove { ids } => removed.extend(ids.iter().map(String::as_str)),
            Op::SetUrl { changes } => {
                for c in changes {
                    urls.insert(c.id.as_str(), c.url.as_str());
                }
            }
        }
    }
    if !urls.is_empty() {
        for n in nodes.iter_mut() {
            if let Some(u) = urls.get(n.id.as_str()) {
                n.url = Some((*u).to_string());
                n.url_key = crate::urlnorm::url_key(u);
            }
        }
    }
    if removed.is_empty() {
        return nodes;
    }

    // Rozszerz o całe poddrzewa usuniętych folderów.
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
        };
        let after = apply(base.clone(), &[op(false)]);
        let n = after.iter().find(|n| n.id == id).unwrap();
        assert_eq!(n.url.as_deref(), Some("https://www.ventusky.com/pl"));
        assert_eq!(n.url_key.as_deref(), Some("ventusky.com/pl"));
        let undone = apply(base, &[op(true)]);
        assert_ne!(undone.iter().find(|n| n.id == id).unwrap().url.as_deref(), Some("https://www.ventusky.com/pl"));
    }
}
