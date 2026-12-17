import { invoke } from "@tauri-apps/api/core";
import { isTauri } from "./tauri";

export interface CloseResult {
  /** Id przeglądarek zamkniętych przez Linkeepera – można je potem uruchomić ponownie. */
  closed: string[];
  /** Nazwy tych, których nie udało się zamknąć. */
  stillRunning: string[];
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Podgląd w przeglądarce: udajemy, że wskazane przeglądarki są otwarte, dopóki ich nie „zamkniemy”. */
export const demoRunning = new Set<string>(["chrome", "edge"]);

/** Zamyka przeglądarki (id lub nazwy): najpierw jak kliknięcie „X”, po kilku sekundach siłą. */
export async function closeBrowsers(keys: string[]): Promise<CloseResult> {
  if (isTauri) return invoke<CloseResult>("close_browsers", { browsers: keys });
  await sleep(1300);
  const closed = keys.filter((k) => demoRunning.delete(k));
  return { closed, stillRunning: [] };
}

export async function launchBrowsers(ids: string[]): Promise<void> {
  if (!ids.length) return;
  if (isTauri) await invoke("launch_browsers", { browsers: ids });
}
