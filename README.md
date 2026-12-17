# Linkeeper

Aplikacja na Windows, która zbiera zakładki ze wszystkich przeglądarek, wyszukuje duplikaty i martwe linki,
porządkuje foldery i nazwy, a na końcu bezpiecznie zapisuje zmiany z powrotem do przeglądarek.

**Stack:** Tauri 2 (Rust) · React 19 · TypeScript · Motion · Vite

## Wymagania
- Node.js 22+
- Rust (stable) przez [rustup](https://rustup.rs) z toolchainem `x86_64-pc-windows-msvc`
- Visual Studio Build Tools z komponentem „Programowanie aplikacji klasycznych w C++”
- WebView2 (jest w Windows 11)

## Uruchamianie
```powershell
npm install
npm run tauri dev      # aplikacja okienkowa z hot reload
npm run dev            # sam interfejs w przeglądarce (http://localhost:1420)
npm run tauri build    # instalator NSIS w src-tauri/target/release/bundle/nsis
```

## Struktura
```
src/
  styles/        tokeny design systemu (kolory, typografia, ruch) + style globalne
  components/ui  biblioteka komponentów: Button, Card, Badge, Segmented, Toast, Progress…
  components/shell  pasek tytułu, sidebar, paleta poleceń (Ctrl+K)
  pages/         widoki aplikacji
  lib/           motion presets, motyw, most do Tauri, trasy
src-tauri/       rdzeń w Rust, konfiguracja okna i instalatora
```

## Plan
| Faza | Zakres | Status |
|---|---|---|
| 0 | Szkielet, design system, okno z Mica, CI | ✅ |
| 1 | Odczyt przeglądarek i biblioteka główna | ✅ (wymaga weryfikacji na Windows) |
| 2 | Duplikaty, scalanie, historia zmian z cofaniem (Ctrl+Z) | ✅ |
| 3 | Martwe linki: sprawdzanie, usuwanie, aktualizacja przeniesionych adresów | ✅ |
| 4 | Zapis do przeglądarek (Chromium, Firefox) z kopią zapasową | ✅ |
| 5 | Instalator, deinstalator, automatyczne aktualizacje (podpis kodu – później) | ✅ |
| 6 | Reorganizacja folderów i krótkie nazwy (silnik AI ✅: API Claude + most przez Claude/ChatGPT/Gemini/Grok) | ⏳ |
| 7 | Rozszerzenie przeglądarki (zgodność z Sync) | |
| 8 | Szlif | |

## Obsługiwane przeglądarki
**Chromium:** Chrome (także Beta i Canary), Edge, Opera, Opera GX, Brave, Vivaldi, Yandex, Chromium
**Gecko:** Firefox, Zen, LibreWolf, Waterfox, Floorp

Wszystkie profile każdej przeglądarki są wykrywane automatycznie (`Local State` / `profiles.ini`).
Skan tylko czyta – Firefox jest czytany z kopii `places.sqlite`, więc może być w tym czasie otwarty.

## AI

Dwa tryby (Ustawienia → Sztuczna inteligencja):

- **Aplikacja AI (most)** – bez klucza, na Twojej subskrypcji Claude, ChatGPT, Gemini lub Grok. Linkeeper przygotowuje polecenie, wklejasz je do czatu, a odpowiedź z powrotem.
- **Klucz API Anthropic** – w pełni automatycznie. Klucz jest przechowywany w Menedżerze poświadczeń Windows. Modele: Opus 5.5 (domyślny), Sonnet 5.5, Haiku 5.5.

## Wydania i aktualizacje
1. `npm run release -- 0.2.0` – podbija wersję, tworzy tag `v0.2.0` i wypycha go.
2. GitHub Actions → **Release** buduje instalator i publikuje wydanie z plikiem `latest.json`.
3. Zainstalowany Linkeeper sprawdza `latest.json` przy starcie i instaluje tylko aktualizacje podpisane kluczem projektu.

Klucz prywatny do podpisu aktualizacji nie jest w repozytorium – jest w sekrecie `TAURI_SIGNING_PRIVATE_KEY`.
