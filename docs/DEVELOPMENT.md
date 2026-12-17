# Development

**Stack:** Tauri 2 (Rust) · React 19 · TypeScript · Motion · Vite

## Requirements
- Node.js 22+
- Rust (stable, `x86_64-pc-windows-msvc`) via [rustup](https://rustup.rs)
- Visual Studio Build Tools with "Desktop development with C++"
- WebView2 (included in Windows 11)

## Commands
```powershell
npm install
npm run tauri dev      # desktop app with hot reload
npm run dev            # UI only, in a browser, with sample data (http://localhost:1420)
npm test               # UI tests
cargo test --manifest-path src-tauri/Cargo.toml   # core tests
npm run tauri build    # NSIS installer in src-tauri/target/release/bundle/nsis
```

## Layout
```
src/            React UI (pages, components, design tokens)
src-tauri/src/  Rust core: browser readers/writers, library, backups, link checker, AI client
extension/      Linkeeper Connector (Chromium MV3); talks to the app over native messaging (bridge.rs)
```

## Releasing
`npm run release -- 0.2.0` bumps the version, tags `v0.2.0` and pushes it. The **Release** workflow builds the
installer and publishes it together with `latest.json` for the auto-updater. The workflow needs the
`TAURI_SIGNING_PRIVATE_KEY` repository secret.
