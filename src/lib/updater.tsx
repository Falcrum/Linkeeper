import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import { isTauri } from "./tauri";

/**
 * Aktualizacje: sprawdzenie przy starcie (jeśli włączone) i na żądanie.
 * Pliki aktualizacji są podpisane – aplikacja instaluje tylko wersje podpisane naszym kluczem.
 */
export type UpdateStatus = "idle" | "checking" | "none" | "available" | "downloading" | "installing" | "error";

export interface UpdateState {
  status: UpdateStatus;
  version?: string;
  notes?: string;
  date?: string;
  /** 0..1, gdy znamy rozmiar pliku. */
  progress?: number;
  error?: string;
  checkedAt?: number;
}

interface UpdaterCtx extends UpdateState {
  auto: boolean;
  setAuto: (v: boolean) => void;
  check: (opts?: { silent?: boolean }) => Promise<boolean>;
  install: () => Promise<void>;
}

const AUTO_KEY = "linkeeper.autoUpdate";
const Ctx = createContext<UpdaterCtx | null>(null);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

type PendingUpdate = {
  version: string;
  body?: string;
  date?: string;
  downloadAndInstall: (cb: (e: { event: string; data?: { contentLength?: number; chunkLength?: number } }) => void) => Promise<void>;
};

export function UpdaterProvider({ children, onFound }: { children: React.ReactNode; onFound?: (version: string) => void }) {
  const [state, setState] = useState<UpdateState>({ status: "idle" });
  const [auto, setAutoState] = useState(() => localStorage.getItem(AUTO_KEY) !== "0");
  const pending = useRef<PendingUpdate | null>(null);
  const busy = useRef(false);

  const setAuto = useCallback((v: boolean) => {
    localStorage.setItem(AUTO_KEY, v ? "1" : "0");
    setAutoState(v);
  }, []);

  const check = useCallback(async ({ silent = false } = {}) => {
    if (busy.current) return false;
    busy.current = true;
    setState((s) => ({ ...s, status: "checking", error: undefined }));
    try {
      let found: PendingUpdate | null = null;
      if (isTauri) {
        const { check } = await import("@tauri-apps/plugin-updater");
        found = (await check()) as PendingUpdate | null;
      } else {
        await sleep(900);
        found = demoUpdate();
      }
      pending.current = found;
      setState({
        status: found ? "available" : "none",
        version: found?.version,
        notes: found?.body,
        date: found?.date,
        checkedAt: Date.now(),
      });
      if (found) onFound?.(found.version);
      return !!found;
    } catch (e) {
      // Ciche sprawdzenie (np. brak internetu przy starcie) nie powinno straszyć błędem.
      setState({ status: silent ? "idle" : "error", error: humanError(e), checkedAt: Date.now() });
      return false;
    } finally {
      busy.current = false;
    }
  }, [onFound]);

  const install = useCallback(async () => {
    const u = pending.current;
    if (!u || busy.current) return;
    busy.current = true;
    let total = 0;
    let got = 0;
    setState((s) => ({ ...s, status: "downloading", progress: undefined, error: undefined }));
    try {
      await u.downloadAndInstall((e) => {
        if (e.event === "Started") total = e.data?.contentLength ?? 0;
        else if (e.event === "Progress") {
          got += e.data?.chunkLength ?? 0;
          if (total) setState((s) => ({ ...s, progress: Math.min(1, got / total) }));
        } else if (e.event === "Finished") setState((s) => ({ ...s, status: "installing", progress: 1 }));
      });
      if (isTauri) {
        // Na Windows instalator sam zamyka aplikację; restart dotyczy pozostałych systemów.
        const { relaunch } = await import("@tauri-apps/plugin-process");
        await relaunch();
      }
    } catch (e) {
      setState((s) => ({ ...s, status: "error", error: humanError(e) }));
    } finally {
      busy.current = false;
    }
  }, []);

  // Sprawdzenie przy starcie – z opóźnieniem, żeby nie spowalniać uruchomienia.
  useEffect(() => {
    if (!auto || !isTauri) return;
    const t = window.setTimeout(() => { check({ silent: true }); }, 4000);
    return () => window.clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return <Ctx.Provider value={{ ...state, auto, setAuto, check, install }}>{children}</Ctx.Provider>;
}

export function useUpdater() {
  const v = useContext(Ctx);
  if (!v) throw new Error("useUpdater poza UpdaterProvider");
  return v;
}

function humanError(e: unknown): string {
  const msg = String(e);
  if (/signature/i.test(msg)) return "Podpis aktualizacji się nie zgadza – instalacja zatrzymana dla bezpieczeństwa.";
  if (/network|dns|connect|timed? ?out|error sending request/i.test(msg)) return "Brak połączenia z serwerem aktualizacji.";
  if (/404|not found|release JSON/i.test(msg)) return "Nie ma jeszcze opublikowanego wydania.";
  return msg;
}

/** Podgląd w przeglądarce: udajemy, że jest nowsza wersja. */
function demoUpdate(): PendingUpdate {
  return {
    version: "0.2.0",
    date: new Date().toISOString(),
    body: "• Zapis zmian do przeglądarek\n• Automatyczne aktualizacje\n• Poprawki wyglądu",
    async downloadAndInstall(cb) {
      const total = 6_000_000;
      cb({ event: "Started", data: { contentLength: total } });
      for (let i = 0; i < 20; i++) {
        await sleep(80);
        cb({ event: "Progress", data: { chunkLength: total / 20 } });
      }
      cb({ event: "Finished" });
      await sleep(1200);
    },
  };
}
