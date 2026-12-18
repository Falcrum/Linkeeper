import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { demoLibrary } from "./demo";
import { countRedundant } from "./duplicates";
import { applyOps, NEW_PREFIX } from "./ops";
import { demoRunning } from "./procs";
import { demoExtension, demoQueue } from "./extension";
import { isTauri } from "./tauri";
import type { BNode, Library, Op, OpRecord, PlanItem, ScanProgress, SyncPlan, WriteReport, Removal } from "./types";

interface Indexes {
  byId: Map<string, BNode>;
  children: Map<string, BNode[]>;
  /** Liczba linków w poddrzewie folderu. */
  counts: Map<string, number>;
}

interface LibraryCtx {
  library: Library | null;
  index: Indexes;
  loading: boolean;
  scanning: boolean;
  progress: ScanProgress[];
  lastError: string | null;
  scan: () => Promise<void>;
  /** Zmiany czekające na zapis do przeglądarek. */
  pending: OpRecord[];
  canRedo: boolean;
  apply: (label: string, op: Op) => Promise<void>;
  undo: () => Promise<string | null>;
  redo: () => Promise<string | null>;
  syncPlan: () => Promise<SyncPlan>;
  /** Zapisuje oczekujące zmiany do przeglądarek (kopia → zapis → ponowny skan). */
  writeToBrowsers: (viaExtension?: string[], skip?: string[]) => Promise<WriteReport>;
  /** Zapomina zakładkę usuniętą w przeglądarce (nie będzie już pokazywana). */
  forgetRemoval: (sourceKey: string, urlKey: string) => Promise<void>;
}

const Ctx = createContext<LibraryCtx | null>(null);

function buildIndexes(lib: Library | null): Indexes {
  const byId = new Map<string, BNode>();
  const children = new Map<string, BNode[]>();
  const counts = new Map<string, number>();
  if (!lib) return { byId, children, counts };
  for (const n of lib.nodes) {
    byId.set(n.id, n);
    const p = n.parentId ?? `root:${n.source}`;
    let arr = children.get(p);
    if (!arr) children.set(p, (arr = []));
    arr.push(n);
  }
  for (const arr of children.values()) arr.sort((a, b) => a.position - b.position);
  const count = (id: string): number => {
    const kids = children.get(id) ?? [];
    let c = 0;
    for (const k of kids) c += k.kind === "url" ? 1 : count(k.id);
    counts.set(id, c);
    return c;
  };
  for (const s of lib.sources) for (const r of children.get(`root:${s.key}`) ?? []) count(r.id);
  return { byId, children, counts };
}

/* ---------- Tryb podglądu w przeglądarce: ta sama logika co w Rust, w pamięci ---------- */
let demoBase: Library | null = null;
let demoOps: OpRecord[] = [];
let demoSeq = 0;

let demoForgotten = new Set<string>();
/** Przykład: strona usunięta ręcznie w Edge, a nadal obecna w innych przeglądarkach. */
function demoRemovals(base: BNode[], nodes: BNode[]): Removal[] {
  const edge = demoBase!.sources.find((s) => s.browser === "edge");
  if (!edge) return [];
  const inEdge = new Set(base.filter((n) => n.source === edge.key).map((n) => n.urlKey));
  const cand = base.find((n) => n.kind === "url" && n.urlKey && n.source !== edge.key && !inEdge.has(n.urlKey) && !demoForgotten.has(n.urlKey));
  if (!cand || !nodes.some((n) => n.urlKey === cand.urlKey)) return [];
  return [{ sourceKey: edge.key, urlKey: cand.urlKey!, title: cand.title, url: cand.url!, removedAt: Date.now() - 2 * 86400_000 }];
}

function demoAssemble(): Library {
  const base = demoBase!;

  const nodes = applyOps(base.nodes, demoOps);
  const urls = nodes.filter((n) => n.kind === "url");
  const keys = urls.filter((n) => n.urlKey).map((n) => n.urlKey);
  const unique = new Set(keys).size;
  return {
    sources: base.sources,
    nodes,
    ops: demoOps.map((o) => ({ ...o })),
    removals: demoRemovals(base.nodes, nodes),
    stats: { sources: base.sources.length, bookmarks: urls.length, folders: nodes.length - urls.length, unique, duplicates: keys.length - unique, redundant: countRedundant(nodes) },
  };
}


/** Odpowiednik `writeback::diff` – tylko do podglądu. */
function demoPlan(): SyncPlan {
  if (!demoBase) return { items: [], pendingOps: 0 };
  const pendingOps = demoOps.filter((o) => !o.undone && !o.synced);
  const after = applyOps(demoBase.nodes, demoOps);
  const afterById = new Map(after.map((n) => [n.id, n]));
  const per = new Map<string, PlanItem>();
  const item = (key: string) => {
    let it = per.get(key);
    if (!it) {
      const s = demoBase!.sources.find((x) => x.key === key)!;
      it = { key, browser: s.browser, browserName: s.browserName, profileName: s.profileName, removedUrls: 0, removedFolders: 0, updatedUrls: 0, renamed: 0, moved: 0, newFolders: 0, added: 0, running: demoRunning.has(s.browser), found: true, extension: demoExtension.has(s.browser), queued: false, accountSync: s.browser !== "firefox" };
      per.set(key, it);
    }
    return it;
  };
  for (const n of demoBase.nodes) {
    const a = afterById.get(n.id);
    if (!a) {
      if (n.kind === "url") item(n.source).removedUrls++;
      else item(n.source).removedFolders++;
      continue;
    }
    if (n.kind === "url" && a.url !== n.url) item(n.source).updatedUrls++;
    if (a.title !== n.title) item(n.source).renamed++;
    if (a.parentId !== n.parentId) item(n.source).moved++;
  }
  for (const n of after) if (n.id.includes(`/${NEW_PREFIX}`)) {
    if (n.kind === "url") item(n.source).added++;
    else item(n.source).newFolders++;
  }
  return { items: [...per.values()], pendingOps: pendingOps.length };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export function LibraryProvider({ children }: { children: React.ReactNode }) {
  const [library, setLibrary] = useState<Library | null>(null);
  const [loading, setLoading] = useState(true);
  const [scanning, setScanning] = useState(false);
  const [progress, setProgress] = useState<ScanProgress[]>([]);
  const [lastError, setLastError] = useState<string | null>(null);
  const busy = useRef(false);

  useEffect(() => {
    if (!isTauri) {
      setLoading(false);
      return;
    }
    invoke<Library>("get_library")
      .then((lib) => setLibrary(lib.sources.length ? lib : null))
      .catch((e) => setLastError(String(e)))
      .finally(() => setLoading(false));
  }, []);

  const onProgress = useCallback((p: ScanProgress) => {
    setProgress((xs) => {
      const i = xs.findIndex((x) => x.key === p.key);
      if (i === -1) return [...xs, p];
      const copy = xs.slice();
      copy[i] = p;
      return copy;
    });
  }, []);

  const scan = useCallback(async () => {
    setScanning(true);
    setProgress([]);
    setLastError(null);
    try {
      if (!isTauri) {
        const demo = demoLibrary();
        for (const [i, s] of demo.sources.entries()) {
          const base = { key: s.key, browser: s.browser, browserName: s.browserName, profileName: s.profileName, index: i, total: demo.sources.length, error: null };
          onProgress({ ...base, status: "reading", bookmarks: 0 });
          await sleep(420);
          onProgress({ ...base, status: "done", bookmarks: demo.nodes.filter((n) => n.source === s.key && n.kind === "url").length });
        }
        await sleep(250);
        demoBase = demo;
        setLibrary(demoAssemble());
        return;
      }
      const unlisten = await listen<ScanProgress>("scan-progress", (e) => onProgress(e.payload));
      try {
        setLibrary(await invoke<Library>("scan_browsers"));
      } finally {
        unlisten();
      }
    } catch (e) {
      setLastError(String(e));
    } finally {
      setScanning(false);
    }
  }, [onProgress]);

  /** Wspólna obsługa zmian: jedna na raz, żeby kolejność w historii była pewna. */
  const mutate = useCallback(async (cmd: "apply_op" | "undo" | "redo", args: Record<string, unknown> = {}) => {
    if (busy.current) return null;
    busy.current = true;
    try {
      if (isTauri) {
        const lib = await invoke<Library>(cmd, args);
        setLibrary(lib);
        return lib;
      }
      if (!demoBase) return null;
      if (cmd === "apply_op") {
        demoOps = demoOps.filter((o) => !o.undone);
        demoOps.push({ seq: ++demoSeq, label: args.label as string, op: args.op as Op, createdAt: Date.now(), undone: false });
      } else if (cmd === "undo") {
        const last = [...demoOps].reverse().find((o) => !o.undone && !o.synced);
        if (last) last.undone = true;
      } else {
        const first = demoOps.find((o) => o.undone);
        if (first) first.undone = false;
      }
      const lib = demoAssemble();
      setLibrary(lib);
      return lib;
    } finally {
      busy.current = false;
    }
  }, []);

  const apply = useCallback(async (label: string, op: Op) => { await mutate("apply_op", { label, op }); }, [mutate]);

  const undo = useCallback(async () => {
    const target = library?.ops.filter((o) => !o.undone && !o.synced).at(-1);
    if (!target) return null;
    await mutate("undo");
    return target.label;
  }, [library, mutate]);

  const redo = useCallback(async () => {
    const target = library?.ops.find((o) => o.undone);
    if (!target) return null;
    await mutate("redo");
    return target.label;
  }, [library, mutate]);

  const syncPlan = useCallback(async (): Promise<SyncPlan> => {
    if (isTauri) return invoke<SyncPlan>("sync_plan");
    return demoPlan();
  }, []);

  const writeToBrowsers = useCallback(async (viaExtension: string[] = [], skip: string[] = []): Promise<WriteReport> => {
    if (isTauri) {
      const report = await invoke<WriteReport>("write_to_browsers", { viaExtension, skip });
      setLibrary(report.library);
      return report;
    }
    const plan = demoPlan();
    if (!demoBase || !plan.items.length) throw "Brak zmian do zapisania.";
    await sleep(1400);
    plan.items.filter((i) => viaExtension.includes(i.key) && i.extension).forEach((i) => demoQueue(i.key, i.removedUrls + i.renamed + i.moved + i.updatedUrls + i.newFolders + i.added));
    demoBase = { ...demoBase, nodes: applyOps(demoBase.nodes, demoOps) };
    demoOps = demoOps.map((o) => (!o.undone && !o.synced ? { ...o, synced: true } : o));
    const lib = demoAssemble();
    setLibrary(lib);
    return {
      results: plan.items.map((i) => ({ key: i.key, browserName: i.browserName, profileName: i.profileName, ok: true, error: null, removed: i.removedUrls, updated: i.updatedUrls, renamed: i.renamed, moved: i.moved, foldersCreated: i.newFolders, added: i.added, skippedUrls: 0, unconfirmed: 0, queued: viaExtension.includes(i.key) && i.extension })),
      backupId: `${Date.now()}-before-write`,
      synced: !plan.items.some((i) => viaExtension.includes(i.key) && i.extension),
      library: lib,
    };
  }, []);

  const forgetRemoval = useCallback(async (sourceKey: string, urlKey: string) => {
    if (isTauri) {
      setLibrary(await invoke<Library>("forget_removal", { sourceKey, urlKey }));
      return;
    }
    demoForgotten.add(urlKey);
    if (demoBase) setLibrary(demoAssemble());
  }, []);

  const index = useMemo(() => buildIndexes(library), [library]);
  const pending = useMemo(() => library?.ops.filter((o) => !o.undone && !o.synced) ?? [], [library]);
  const canRedo = !!library?.ops.some((o) => o.undone);

  // Świeże dane przy starcie: jeśli ostatni skan jest starszy niż 15 minut, skanujemy po cichu.
  // Dzięki temu widać zmiany zrobione w samych przeglądarkach (albo przywrócone przez ich synchronizację).
  const autoScanned = useRef(false);
  useEffect(() => {
    if (!isTauri || autoScanned.current || !library?.sources.length) return;
    autoScanned.current = true;
    const oldest = Math.min(...library.sources.map((s) => s.scannedAt));
    if (Date.now() - oldest > 15 * 60_000) void scan();
  }, [library, scan]);

  return (
    <Ctx.Provider value={{ library, index, loading, scanning, progress, lastError, scan, pending, canRedo, apply, undo, redo, syncPlan, writeToBrowsers, forgetRemoval }}>
      {children}
    </Ctx.Provider>
  );
}

export function useLibrary() {
  const v = useContext(Ctx);
  if (!v) throw new Error("useLibrary poza LibraryProvider");
  return v;
}
