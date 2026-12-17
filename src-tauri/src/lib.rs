mod browsers;
mod library;
mod model;
mod scan;
mod urlnorm;

use model::Library;
use serde::Serialize;
use std::path::PathBuf;
use tauri::{Emitter, Manager};

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct AppInfo {
    name: String,
    version: String,
    os: &'static str,
    arch: &'static str,
}

/// Ścieżka do bazy biblioteki w %APPDATA%\com.falcrum.bookmend.
struct DbPath(PathBuf);

type CmdResult<T> = Result<T, String>;

fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}

#[tauri::command]
fn app_info(app: tauri::AppHandle) -> AppInfo {
    let pkg = app.package_info();
    AppInfo {
        name: pkg.name.clone(),
        version: pkg.version.to_string(),
        os: std::env::consts::OS,
        arch: std::env::consts::ARCH,
    }
}

/// Zwraca ostatnio zapisaną bibliotekę (pustą, jeśli nie było jeszcze skanu).
#[tauri::command]
async fn get_library(db: tauri::State<'_, DbPath>) -> CmdResult<Library> {
    let path = db.0.clone();
    tauri::async_runtime::spawn_blocking(move || -> anyhow::Result<Library> {
        let conn = library::open(&path)?;
        library::load(&conn)
    })
    .await
    .map_err(err)?
    .map_err(err)
}

/// Skanuje wszystkie przeglądarki, zapisuje wynik i zwraca nową bibliotekę.
/// Postęp wysyła zdarzeniami `scan-progress`.
#[tauri::command]
async fn scan_browsers(app: tauri::AppHandle, db: tauri::State<'_, DbPath>) -> CmdResult<Library> {
    let path = db.0.clone();
    tauri::async_runtime::spawn_blocking(move || -> anyhow::Result<Library> {
        let lib = scan::scan_all(|p| {
            let _ = app.emit("scan-progress", p);
        });
        let mut conn = library::open(&path)?;
        library::replace_all(&mut conn, &lib)?;
        Ok(lib)
    })
    .await
    .map_err(err)?
    .map_err(err)
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .setup(|app| {
            let dir = app.path().app_data_dir()?;
            app.manage(DbPath(dir.join("library.db")));
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![app_info, get_library, scan_browsers])
        .run(tauri::generate_context!())
        .expect("błąd podczas uruchamiania aplikacji");
}
