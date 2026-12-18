/**
 * Stan sprawdzania martwych linków – w kontekście aplikacji, żeby sprawdzanie
 * trwało dalej po przejściu na inny ekran, a menu mogło pokazać licznik.
 */
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { useLibrary } from "./library";
import { isTauri } from "./tauri";
import type { CheckResult, LinkProgress, LinkStatus } from "./types";

interface Ctx {
  /** Wyniki po kluczu adresu – tylko dla adresów obecnych w bibliotece. */
  results: Map<string, CheckResult>;
  checking: boolean;
  progress: { done: number; total: number } | null;
  counts: Record<LinkStatus, number>;
  /** Ile unikalnych adresów jeszcze nie sprawdzono. */
  unchecked: number;
  error: string | null;
  check: (opts?: { force?: boolean; only?: string[] }) => Promise<void>;
  cancel: () => void;
}

const LinkCtx = createContext<Ctx | null>(null);

/* ---------------- Podgląd w przeglądarce: udawane sprawdzanie ---------------- */
function hash(s: string) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return (h >>> 0) / 4294967296;
}

function demoResult(key: string, url: string): CheckResult {
  const r = hash(key);
  const base = { urlKey: key, url, checkedAt: Date.now(), finalUrl: null as string | null, code: 200 as number | null };
  if (r < 0.09) return { ...base, status: "dead", code: 404, reason: "Nie znaleziono strony (404)" };
  if (r < 0.13) return { ...base, status: "unsure", code: null, reason: "Domena nie odpowiada (DNS) – mogła wygasnąć albo działa tylko w VPN" };
  if (r < 0.2) {
    const u = new URL(url);
    return { ...base, status: "redirect", code: 200, finalUrl: `https://${u.host.replace(/^www\./, "")}/nowa${u.pathname.replace(/\/$/, "")}`, reason: "Strona przeniosła się pod nowy adres" };
  }
  if (r < 0.24) return { ...base, status: "unsure", code: 503, reason: "Błąd serwera (503) – może być chwilowy" };
  if (r < 0.28) return { ...base, status: "blocked", code: 403, reason: "Wymaga logowania lub blokuje automaty (403)" };
  return { ...base, status: "ok", reason: "Działa" };
}
let demoStore: CheckResult[] = [];
let demoCancel = false;

export function LinkCheckProvider({ children }: { children: React.ReactNode }) {
  const { library } = useLibrary();
  const [all, setAll] = useState<CheckResult[]>([]);
  const [checking, setChecking] = useState(false);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const live = useRef(new Map<string, CheckResult>());

  useEffect(() => {
    if (isTauri) invoke<CheckResult[]>("get_link_checks").then(setAll).catch(() => {});
    else setAll(demoStore);
  }, []);

  const keys = useMemo(() => {
    const m = new Map<string, string>();
    for (const n of library?.nodes ?? []) if (n.kind === "url" && n.urlKey && n.url && !m.has(n.urlKey)) m.set(n.urlKey, n.url);
    return m;
  }, [library]);

  const results = useMemo(() => {
    const m = new Map<string, CheckResult>();
    for (const r of all) if (keys.has(r.urlKey)) m.set(r.urlKey, r);
    return m;
  }, [all, keys]);

  const counts = useMemo(() => {
    const c: Record<LinkStatus, number> = { ok: 0, redirect: 0, dead: 0, unsure: 0, blocked: 0, skipped: 0 };
    for (const r of results.values()) c[r.status]++;
    return c;
  }, [results]);

  const merge = (incoming: CheckResult[]) =>
    setAll((prev) => {
      const m = new Map(prev.map((r) => [r.urlKey, r]));
      for (const r of incoming) m.set(r.urlKey, r);
      return [...m.values()];
    });

  const check = useCallback<Ctx["check"]>(async ({ force = false, only } = {}) => {
    if (checking) return;
    setChecking(true);
    setError(null);
    setProgress({ done: 0, total: 0 });
    live.current.clear();
    // Wyniki na żywo dopisujemy partiami, żeby lista nie przerysowywała się przy każdym adresie.
    const flush = window.setInterval(() => {
      if (live.current.size) { merge([...live.current.values()]); live.current.clear(); }
    }, 300);
    try {
      if (isTauri) {
        const un = await listen<LinkProgress>("linkcheck-progress", (e) => {
          setProgress({ done: e.payload.done, total: e.payload.total });
          live.current.set(e.payload.result.urlKey, e.payload.result);
        });
        try {
          setAll(await invoke<CheckResult[]>("check_links", { force, only: only ?? null }));
        } finally {
          un();
        }
      } else {
        demoCancel = false;
        const fresh = new Set(force ? [] : demoStore.map((r) => r.urlKey));
        const todo = [...keys].filter(([k]) => (only ? only.includes(k) : !fresh.has(k)));
        setProgress({ done: 0, total: todo.length });
        for (const [i, [k, u]] of todo.entries()) {
          if (demoCancel) break;
          await new Promise((r) => setTimeout(r, 35));
          const r = only ? { ...demoResult(k + "x", u), status: "ok" as const, reason: "Działa", code: 200, finalUrl: null } : demoResult(k, u);
          live.current.set(k, r);
          demoStore = [...demoStore.filter((x) => x.urlKey !== k), r];
          setProgress({ done: i + 1, total: todo.length });
        }
      }
    } catch (e) {
      setError(String(e));
    } finally {
      window.clearInterval(flush);
      if (live.current.size) { merge([...live.current.values()]); live.current.clear(); }
      setChecking(false);
      setProgress(null);
    }
  }, [checking, keys]);

  const cancel = useCallback(() => {
    if (isTauri) invoke("cancel_link_check");
    else demoCancel = true;
  }, []);

  const unchecked = useMemo(() => [...keys.keys()].filter((k) => !results.has(k)).length, [keys, results]);

  return (
    <LinkCtx.Provider value={{ results, checking, progress, counts, unchecked, error, check, cancel }}>
      {children}
    </LinkCtx.Provider>
  );
}

export function useLinkCheck() {
  const v = useContext(LinkCtx);
  if (!v) throw new Error("useLinkCheck poza LinkCheckProvider");
  return v;
}
