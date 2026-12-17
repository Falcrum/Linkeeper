//! Wspólny model danych – to, co rdzeń przekazuje do UI.
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Engine {
    Chromium,
    Gecko,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum NodeKind {
    Folder,
    Url,
}

/// Jeden profil jednej przeglądarki = jedno źródło zakładek.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Source {
    /// Stabilny klucz, np. `chrome:Default`, `firefox:zajb3x5i.default-release`.
    pub key: String,
    pub browser: String,
    pub browser_name: String,
    pub engine: Engine,
    pub profile_name: String,
    pub profile_dir: String,
    pub bookmarks_path: String,
    pub scanned_at: i64,
    pub error: Option<String>,
}

/// Węzeł drzewa zakładek (folder albo link), spłaszczony z referencją do rodzica.
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Node {
    /// `<source key>/<natywny id>` – unikalny w całej bibliotece.
    pub id: String,
    pub source: String,
    pub parent_id: Option<String>,
    pub kind: NodeKind,
    pub title: String,
    pub url: Option<String>,
    /// Znormalizowany adres – podstawa wykrywania duplikatów.
    pub url_key: Option<String>,
    /// Unix epoch w milisekundach.
    pub date_added: Option<i64>,
    pub position: u32,
    /// Dla folderów głównych: `toolbar`, `other`, `mobile`, `menu`, `speeddial`, `unsorted`.
    pub root: Option<String>,
}

#[derive(Debug, Clone, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct Stats {
    pub sources: usize,
    pub bookmarks: usize,
    pub folders: usize,
    pub unique: usize,
    pub duplicates: usize,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Library {
    pub sources: Vec<Source>,
    pub nodes: Vec<Node>,
    pub stats: Stats,
}

impl Library {
    pub fn new(sources: Vec<Source>, nodes: Vec<Node>) -> Self {
        let stats = compute_stats(&sources, &nodes);
        Self { sources, nodes, stats }
    }
}

pub fn compute_stats(sources: &[Source], nodes: &[Node]) -> Stats {
    let mut keys = std::collections::HashSet::new();
    let mut bookmarks = 0;
    let mut folders = 0;
    for n in nodes {
        match n.kind {
            NodeKind::Folder => folders += 1,
            NodeKind::Url => {
                bookmarks += 1;
                if let Some(k) = &n.url_key {
                    keys.insert(k.as_str());
                }
            }
        }
    }
    let with_key = nodes.iter().filter(|n| n.url_key.is_some()).count();
    Stats {
        sources: sources.iter().filter(|s| s.error.is_none()).count(),
        bookmarks,
        folders,
        unique: keys.len(),
        duplicates: with_key - keys.len(),
    }
}

pub fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}
