//! Wykrywanie zainstalowanych przeglądarek i ich profili.
pub mod chromium;
pub mod gecko;

use crate::model::Engine;
use std::path::{Path, PathBuf};

/// Definicja znanej przeglądarki: gdzie szukać danych użytkownika.
#[derive(Debug, Clone, Copy)]
pub struct BrowserDef {
    pub id: &'static str,
    pub name: &'static str,
    pub engine: Engine,
    /// `Local` = %LOCALAPPDATA%, `Roaming` = %APPDATA%.
    pub base: Base,
    /// Ścieżka względna katalogu „User Data” (Chromium) lub katalogu z `profiles.ini` (Gecko).
    pub rel: &'static str,
    /// Nazwa procesu – do sprawdzania, czy przeglądarka jest uruchomiona.
    pub exe: &'static str,
}

#[derive(Debug, Clone, Copy)]
pub enum Base {
    Local,
    Roaming,
}

/// Wszystkie obsługiwane przeglądarki. Kolejność = kolejność w UI.
pub const BROWSERS: &[BrowserDef] = &[
    BrowserDef { id: "chrome", name: "Google Chrome", engine: Engine::Chromium, base: Base::Local, rel: r"Google\Chrome\User Data", exe: "chrome.exe" },
    BrowserDef { id: "edge", name: "Microsoft Edge", engine: Engine::Chromium, base: Base::Local, rel: r"Microsoft\Edge\User Data", exe: "msedge.exe" },
    BrowserDef { id: "firefox", name: "Firefox", engine: Engine::Gecko, base: Base::Roaming, rel: r"Mozilla\Firefox", exe: "firefox.exe" },
    BrowserDef { id: "opera", name: "Opera", engine: Engine::Chromium, base: Base::Roaming, rel: r"Opera Software\Opera Stable", exe: "opera.exe" },
    BrowserDef { id: "operagx", name: "Opera GX", engine: Engine::Chromium, base: Base::Roaming, rel: r"Opera Software\Opera GX Stable", exe: "opera.exe" },
    BrowserDef { id: "brave", name: "Brave", engine: Engine::Chromium, base: Base::Local, rel: r"BraveSoftware\Brave-Browser\User Data", exe: "brave.exe" },
    BrowserDef { id: "vivaldi", name: "Vivaldi", engine: Engine::Chromium, base: Base::Local, rel: r"Vivaldi\User Data", exe: "vivaldi.exe" },
    BrowserDef { id: "yandex", name: "Yandex Browser", engine: Engine::Chromium, base: Base::Local, rel: r"Yandex\YandexBrowser\User Data", exe: "browser.exe" },
    BrowserDef { id: "chromium", name: "Chromium", engine: Engine::Chromium, base: Base::Local, rel: r"Chromium\User Data", exe: "chrome.exe" },
    BrowserDef { id: "chrome-beta", name: "Chrome Beta", engine: Engine::Chromium, base: Base::Local, rel: r"Google\Chrome Beta\User Data", exe: "chrome.exe" },
    BrowserDef { id: "chrome-canary", name: "Chrome Canary", engine: Engine::Chromium, base: Base::Local, rel: r"Google\Chrome SxS\User Data", exe: "chrome.exe" },
    BrowserDef { id: "zen", name: "Zen", engine: Engine::Gecko, base: Base::Roaming, rel: r"zen", exe: "zen.exe" },
    BrowserDef { id: "librewolf", name: "LibreWolf", engine: Engine::Gecko, base: Base::Roaming, rel: r"librewolf", exe: "librewolf.exe" },
    BrowserDef { id: "waterfox", name: "Waterfox", engine: Engine::Gecko, base: Base::Roaming, rel: r"Waterfox", exe: "waterfox.exe" },
    BrowserDef { id: "floorp", name: "Floorp", engine: Engine::Gecko, base: Base::Roaming, rel: r"Floorp", exe: "floorp.exe" },
];

/// Znaleziony profil gotowy do odczytu.
#[derive(Debug, Clone)]
pub struct FoundProfile {
    pub browser: &'static BrowserDef,
    /// Nazwa katalogu profilu (`Default`, `Profile 1`, `abcd.default-release`).
    pub dir_name: String,
    /// Nazwa widoczna dla użytkownika.
    pub display_name: String,
    /// Plik `Bookmarks` (Chromium) lub `places.sqlite` (Gecko).
    pub bookmarks_path: PathBuf,
}

impl FoundProfile {
    pub fn key(&self) -> String {
        format!("{}:{}", self.browser.id, self.dir_name)
    }
}

pub fn base_dir(base: Base) -> Option<PathBuf> {
    let var = match base {
        Base::Local => "LOCALAPPDATA",
        Base::Roaming => "APPDATA",
    };
    std::env::var_os(var).map(PathBuf::from)
}

/// Przeszukuje dysk i zwraca wszystkie profile ze znalezionym plikiem zakładek.
pub fn discover() -> Vec<FoundProfile> {
    let mut out = Vec::new();
    for def in BROWSERS {
        let Some(base) = base_dir(def.base) else { continue };
        let root = base.join(def.rel);
        if !root.is_dir() {
            continue;
        }
        let found = match def.engine {
            Engine::Chromium => chromium::discover_profiles(def, &root),
            Engine::Gecko => gecko::discover_profiles(def, &root),
        };
        out.extend(found);
    }
    out
}

pub(crate) fn file_exists(p: &Path) -> bool {
    p.metadata().map(|m| m.is_file()).unwrap_or(false)
}
