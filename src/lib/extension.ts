/** Linkeeper Connector – rozszerzenie, które zapisuje zmiany bez zamykania przeglądarki. */
import { invoke } from "@tauri-apps/api/core";
import { isTauri } from "./tauri";
import type { ExtensionInfo, ExtJob } from "./types";

/** Przeglądarki z rodziny Chromium – tylko w nich działa rozszerzenie. */
export const EXTENSION_BROWSERS: Record<string, { name: string; page: string }> = {
  chrome: { name: "Chrome", page: "chrome://extensions" },
  edge: { name: "Edge", page: "edge://extensions" },
  opera: { name: "Opera", page: "opera://extensions" },
  operagx: { name: "Opera GX", page: "opera://extensions" },
  brave: { name: "Brave", page: "brave://extensions" },
  vivaldi: { name: "Vivaldi", page: "vivaldi://extensions" },
  chromium: { name: "Chromium", page: "chrome://extensions" },
};

/* ---- podgląd w przeglądarce: Chrome „ma” rozszerzenie, zadania kończą się po kilku sekundach ---- */
export const demoExtension = new Set<string>(["chrome"]);
let demoJobs: ExtJob[] = [];
let demoSeq = 1;

export function demoQueue(sourceKey: string, actions: number) {
  const now = Date.now();
  demoJobs = demoJobs.map((j) => (j.sourceKey === sourceKey && j.status === "pending" ? { ...j, status: "superseded" } : j));
  demoJobs.unshift({ id: demoSeq++, sourceKey, actions, status: "pending", createdAt: now, finishedAt: null, applied: null, errors: [], skipped: 0 });
}

function demoTick() {
  const now = Date.now();
  demoJobs = demoJobs.map((j) => (j.status === "pending" && now - j.createdAt > 5000 ? { ...j, status: "done", finishedAt: now, applied: j.actions } : j));
}

export async function getExtensionInfo(): Promise<ExtensionInfo> {
  if (isTauri) return invoke<ExtensionInfo>("extension_info");
  demoTick();
  return {
    extensionId: "dombnjniimipkfkgjklcgfpacnioabjl",
    folder: String.raw`C:\Users\…\AppData\Local\Linkeeper\extension`,
    profiles: [{ sourceKey: "chrome:Default", lastSeen: Date.now() - 20_000 }],
    jobs: demoJobs,
  };
}

export async function openExtensionFolder() {
  if (isTauri) await invoke("open_extension_folder");
}
