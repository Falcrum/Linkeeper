import { invoke } from "@tauri-apps/api/core";
import { demoLibrary } from "./demo";
import { isTauri } from "./tauri";
import type { Backup, BackupReason, RestoreResult } from "./types";

/* W podglądzie w przeglądarce kopie żyją tylko w pamięci. */
let demo: Backup[] | null = null;

function demoBackup(reason: BackupReason, createdAt: number): Backup {
  const lib = demoLibrary();
  const entries = lib.sources.map((s, i) => ({
    sourceKey: s.key, browser: s.browser, browserName: s.browserName, profileName: s.profileName, engine: s.engine,
    originalPath: "", file: `${i}`, bytes: 180_000 + i * 52_000,
    bookmarks: lib.nodes.filter((n) => n.source === s.key && n.kind === "url").length,
  }));
  return { id: `${createdAt}-${reason}`, createdAt, reason, entries, totalBytes: entries.reduce((a, e) => a + e.bytes, 0), failed: [] };
}

function demoList() {
  if (!demo) {
    const now = Date.now(), day = 86_400_000;
    demo = [demoBackup("auto", now - 2 * 3_600_000), demoBackup("manual", now - day - 5_000_000), demoBackup("auto", now - 3 * day)];
  }
  return demo;
}

export const backupsApi = {
  list: (): Promise<Backup[]> => (isTauri ? invoke("list_backups") : Promise.resolve([...demoList()])),

  create: async (): Promise<Backup> => {
    if (isTauri) return invoke("create_backup");
    await new Promise((r) => setTimeout(r, 600));
    const b = demoBackup("manual", Date.now());
    demo = [b, ...demoList()];
    return b;
  },

  restore: async (id: string, only: string[]): Promise<RestoreResult> => {
    if (isTauri) return invoke("restore_backup", { id, only });
    await new Promise((r) => setTimeout(r, 700));
    const safety = demoBackup("before-restore", Date.now());
    demo = [safety, ...demoList()];
    const b = demo.find((x) => x.id === id)!;
    return { restored: b.entries.filter((e) => !only.length || only.includes(e.sourceKey)).map((e) => e.sourceKey), safetyBackupId: safety.id };
  },

  remove: async (id: string): Promise<void> => {
    if (isTauri) return invoke("delete_backup", { id });
    demo = demoList().filter((b) => b.id !== id);
  },

  openFolder: (id?: string): Promise<void> => (isTauri ? invoke("open_backup_folder", { id: id ?? null }) : Promise.resolve()),
};

/** Błąd „zamknij przeglądarki” z rdzenia ma postać `RUNNING:Chrome, Firefox`. */
export function runningBrowsers(error: unknown): string | null {
  const s = String(error);
  const i = s.indexOf("RUNNING:");
  return i === -1 ? null : s.slice(i + 8);
}
