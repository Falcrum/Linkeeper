//! Skanowanie wszystkich przeglądarek z raportowaniem postępu.
use crate::browsers::{self, chromium, gecko, FoundProfile};
use crate::model::{now_ms, Engine, Library, Source};
use serde::Serialize;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Progress {
    pub key: String,
    pub browser: String,
    pub browser_name: String,
    pub profile_name: String,
    pub index: usize,
    pub total: usize,
    /// `reading` | `done` | `error`
    pub status: &'static str,
    pub bookmarks: usize,
    pub error: Option<String>,
}

pub fn scan_all(mut on_progress: impl FnMut(Progress)) -> Library {
    let profiles = browsers::discover();
    let total = profiles.len();
    let mut sources = Vec::with_capacity(total);
    let mut nodes = Vec::new();

    for (index, p) in profiles.iter().enumerate() {
        let base = |status, bookmarks, error| Progress {
            key: p.key(),
            browser: p.browser.id.into(),
            browser_name: p.browser.name.into(),
            profile_name: p.display_name.clone(),
            index,
            total,
            status,
            bookmarks,
            error,
        };
        on_progress(base("reading", 0, None));

        let result = read_profile(p);
        let (error, count) = match result {
            Ok(mut n) => {
                let c = n.iter().filter(|x| x.url.is_some()).count();
                nodes.append(&mut n);
                (None, c)
            }
            Err(e) => (Some(format!("{e:#}")), 0),
        };
        on_progress(base(if error.is_some() { "error" } else { "done" }, count, error.clone()));

        sources.push(Source {
            key: p.key(),
            browser: p.browser.id.into(),
            browser_name: p.browser.name.into(),
            engine: p.browser.engine,
            profile_name: p.display_name.clone(),
            profile_dir: p.dir_name.clone(),
            bookmarks_path: p.bookmarks_path.display().to_string(),
            scanned_at: now_ms(),
            error,
        });
    }
    Library::new(sources, nodes)
}

fn read_profile(p: &FoundProfile) -> anyhow::Result<Vec<crate::model::Node>> {
    match p.browser.engine {
        Engine::Chromium => chromium::read_file(&p.key(), &p.bookmarks_path),
        Engine::Gecko => gecko::read_file(&p.key(), &p.bookmarks_path),
    }
}
