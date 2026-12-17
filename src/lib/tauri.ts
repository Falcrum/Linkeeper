import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";

/** true, gdy UI działa wewnątrz okna Tauri (a nie w zwykłej przeglądarce podczas dev). */
export const isTauri = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

export interface AppInfo { name: string; version: string; os: string; arch: string }

export async function getAppInfo(): Promise<AppInfo> {
  if (!isTauri) return { name: "Linkeeper", version: "0.1.0-dev", os: "browser", arch: "web" };
  return invoke<AppInfo>("app_info");
}

export const appWindow = {
  minimize: () => isTauri && getCurrentWindow().minimize(),
  toggleMaximize: () => isTauri && getCurrentWindow().toggleMaximize(),
  close: () => isTauri && getCurrentWindow().close(),
  show: () => isTauri && getCurrentWindow().show(),
  isMaximized: async () => (isTauri ? getCurrentWindow().isMaximized() : false),
  onResized: (cb: () => void) => (isTauri ? getCurrentWindow().onResized(cb) : Promise.resolve(() => {})),
  setTheme: (t: "light" | "dark" | null) => isTauri && getCurrentWindow().setTheme(t),
};

/** Otwiera stronę w domyślnej przeglądarce (w podglądzie – w nowej karcie). */
export async function openExternal(url: string) {
  if (!/^https?:\/\//i.test(url)) throw new Error("Można otwierać tylko adresy http(s).");
  if (isTauri) {
    const { openUrl } = await import("@tauri-apps/plugin-opener");
    await openUrl(url);
  } else {
    window.open(url, "_blank", "noopener");
  }
}

/** Zapisuje plik tekstowy w folderze Pobrane i zwraca jego ścieżkę (w podglądzie – zwykłe pobieranie). */
export async function saveTextFile(name: string, content: string): Promise<string> {
  if (isTauri) {
    const { invoke } = await import("@tauri-apps/api/core");
    return invoke<string>("save_text_file", { name, content });
  }
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([content], { type: "text/markdown;charset=utf-8" }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  return `Pobrane\\${name}`;
}

/** Pokazuje plik w Eksploratorze. */
export async function revealFile(path: string) {
  if (!isTauri) return;
  const { invoke } = await import("@tauri-apps/api/core");
  await invoke("reveal_file", { path });
}
