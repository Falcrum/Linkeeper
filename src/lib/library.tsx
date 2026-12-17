import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";
import { demoLibrary } from "./demo";
import { isTauri } from "./tauri";
import type { BNode, Library, ScanProgress } from "./types";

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

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export function LibraryProvider({ children }: { children: React.ReactNode }) {
  const [library, setLibrary] = useState<Library | null>(null);
  const [loading, setLoading] = useState(true);
  const [scanning, setScanning] = useState(false);
  const [progress, setProgress] = useState<ScanProgress[]>([]);
  const [lastError, setLastError] = useState<string | null>(null);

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
        // Symulacja dla podglądu w przeglądarce.
        const demo = demoLibrary();
        for (const [i, s] of demo.sources.entries()) {
          const base = { key: s.key, browser: s.browser, browserName: s.browserName, profileName: s.profileName, index: i, total: demo.sources.length, error: null };
          onProgress({ ...base, status: "reading", bookmarks: 0 });
          await sleep(420);
          onProgress({ ...base, status: "done", bookmarks: demo.nodes.filter((n) => n.source === s.key && n.kind === "url").length });
        }
        await sleep(250);
        setLibrary(demo);
        return;
      }
      const unlisten = await listen<ScanProgress>("scan-progress", (e) => onProgress(e.payload));
      try {
        const lib = await invoke<Library>("scan_browsers");
        setLibrary(lib);
      } finally {
        unlisten();
      }
    } catch (e) {
      setLastError(String(e));
    } finally {
      setScanning(false);
    }
  }, [onProgress]);

  const index = useMemo(() => buildIndexes(library), [library]);

  return (
    <Ctx.Provider value={{ library, index, loading, scanning, progress, lastError, scan }}>
      {children}
    </Ctx.Provider>
  );
}

export function useLibrary() {
  const v = useContext(Ctx);
  if (!v) throw new Error("useLibrary poza LibraryProvider");
  return v;
}
