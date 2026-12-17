# Linkeeper

**All your bookmarks, from every browser, cleaned up in one place.**

Linkeeper is a free Windows app that gathers the bookmarks from all the browsers on your computer, helps you tidy them up, and then writes the result back to every browser – safely, with a backup made first.

[**⬇ Download the latest version**](https://github.com/Falcrum/Linkeeper/releases/latest)

## What it does

- **Finds every browser and profile** – Chrome, Edge, Opera, Opera GX, Brave, Vivaldi, Yandex, Chromium, Firefox, Zen, LibreWolf, Waterfox and Floorp, including all their profiles.
- **Duplicates** – spots the same page saved several times (even with slightly different addresses) and merges them in one click.
- **Dead links** – checks which sites no longer exist, which have moved, and lets you remove or update them. Pages that only need a login are never treated as dead.
- **Short, clear names** – suggests a short name for each bookmark that says what the site actually is, in plain style (`Ventusky`) or with a topic (`WEATHER RADAR | Ventusky`).
- **Folders by topic** – proposes a tidy folder structure based on what your pages are about. You can rename or skip any folder before applying it.
- **Writes back to all browsers** – your cleaned-up library goes back to every browser. Linkeeper closes the browsers for you while it saves and reopens them afterwards.
- **Optional browser extension** – with the Linkeeper Connector installed in Chrome, Edge, Opera, Brave or Vivaldi, changes are saved while the browser stays open, in a way browser account sync understands. Set it up in **Settings → Browser extension**.
- **Undo and backups** – every change can be undone (Ctrl+Z) until you save, and a backup of each browser is made automatically before anything is written. Restoring takes one click.

## AI features

Short names and folder suggestions use AI. You choose how:

- **Your AI chat app** – no key needed. Linkeeper prepares a prompt, you paste it into Claude, ChatGPT, Gemini or Grok, and paste the answer back.
- **Anthropic API key** – fully automatic. Your key is stored in Windows Credential Manager and never leaves your computer except to talk to the API. The app shows an estimated cost before it starts.

Only page titles and addresses are sent for analysis. Nothing changes in your browsers until you press **Save**.

## Installing

1. Download `Linkeeper_x.y.z_x64-setup.exe` from the [latest release](https://github.com/Falcrum/Linkeeper/releases/latest).
2. Run it. Windows SmartScreen may warn you because the installer is not code-signed yet – choose **More info → Run anyway**.
3. Linkeeper installs for your user account only (no administrator rights needed).

Linkeeper updates itself – new versions are offered automatically, or check in **Settings → Updates**.
To uninstall, use **Windows Settings → Apps → Installed apps → Linkeeper**.

## Good to know

- Scanning only reads your bookmarks; it never changes them.
- If you use account sync in Chrome, Edge or Opera, install the Linkeeper Connector extension – without it the sync server may bring removed bookmarks back. Firefox Sync understands Linkeeper's changes and applies them to your other devices.
- Requires Windows 10 or 11 (64-bit).

## Feedback

Found a bug or have an idea? [Open an issue](https://github.com/Falcrum/Linkeeper/issues).

## License

Linkeeper is free for personal and other noncommercial use under the [PolyForm Noncommercial License 1.0.0](LICENSE.md).
You may share it, but you must keep the copyright notice and the license with it – you may not present it as your own work or sell it.
For commercial use, please get in touch.

Copyright © 2026 Kamil Falenta
