import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { demoLibrary } from "./demo";
import { applyRemovals, countRedundant } from "./duplicates";
import { isTauri } from "./tauri";
import type { BNode, Library, Op, OpRecord, ScanProgress } from "./types";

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

function demoAssemble(): Library {
  const base = demoBase!;
  const removed = new Set(demoOps.filter((o) => !o.undone).flatMap((o) => o.op.ids));
  const nodes = applyRemovals(base.nodes, removed);
  const urls = nodes.filter((n) => n.kind === "url");
  const keys = urls.filter((n) => n.urlKey).map((n) => n.urlKey);
  const unique = new Set(keys).size;
  return {
    sources: base.sources,
    nodes,
    ops: demoOps.map((o) => ({ ...o })),
    stats: { sources: base.sources.length, bookmarks: urls.length, folders: nodes.length - urls.length, unique, duplicates: keys.length - unique, redundant: countRedundant(nodes) },
  };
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
        const last = [...demoOps].reverse().find((o) => !o.undone);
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
    const target = library?.ops.filter((o) => !o.undone).at(-1);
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

  const index = useMemo(() => buildIndexes(library), [library]);
  const pending = useMemo(() => library?.ops.filter((o) => !o.undone) ?? [], [library]);
  const canRedo = !!library?.ops.some((o) => o.undone);

  return (
    <Ctx.Provider value={{ library, index, loading, scanning, progress, lastError, scan, pending, canRedo, apply, undo, redo }}>
      {children}
    </Ctx.Provider>
  );
}

export function useLibrary() {
  const v = useContext(Ctx);
  if (!v) throw new Error("useLibrary poza LibraryProvider");
  return v;
}
