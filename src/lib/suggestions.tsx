import { createContext, useCallback, useContext, useMemo, useRef, useState } from "react";
import { BridgeDialog } from "../components/ai/BridgeDialog";
import { BATCH_API, chunk, loadAiSettings, MODELS, suggestViaApi, type Suggestion } from "./ai";
import { useLibrary } from "./library";
import type { BNode } from "./types";

/**
 * Propozycje AI (krótka nazwa + temat) – wspólne dla ekranów „Nazwy” i „Reorganizacja”.
 * Klucz to znormalizowany adres, więc ta sama strona w kilku przeglądarkach jest analizowana raz,
 * a propozycje przetrwają ponowne skanowanie.
 */
export interface Proposal {
  name: string;
  category: string;
  what: string;
}

interface Progress {
  done: number;
  total: number;
}

interface SuggestionsCtx {
  proposals: Map<string, Proposal>;
  /** Jedna zakładka na adres – reprezentant do analizy i wyświetlania. */
  unique: BNode[];
  /** Wszystkie kopie (we wszystkich przeglądarkach) danego adresu. */
  copies: Map<string, BNode[]>;
  missing: BNode[];
  running: boolean;
  progress: Progress | null;
  error: string | null;
  /** Szacunkowy koszt analizy brakujących w trybie API (USD). */
  estimate: number | null;
  /** Analizuje brakujące – wszystkie albo tylko z podanego zakresu (np. jednego folderu). */
  analyze: (scope?: BNode[]) => Promise<void>;
  cancel: () => void;
  clear: () => void;
}

const KEY = "linkeeper.suggestions.v1";
const Ctx = createContext<SuggestionsCtx | null>(null);

function load(): Map<string, Proposal> {
  try {
    const raw = localStorage.getItem(KEY);
    return raw ? new Map(Object.entries(JSON.parse(raw) as Record<string, Proposal>)) : new Map();
  } catch {
    return new Map();
  }
}

function save(m: Map<string, Proposal>) {
  try {
    localStorage.setItem(KEY, JSON.stringify(Object.fromEntries(m)));
  } catch {
    /* pełny magazyn – propozycje zostaną tylko w pamięci */
  }
}

export function SuggestionsProvider({ children }: { children: React.ReactNode }) {
  const { library } = useLibrary();
  const [proposals, setProposals] = useState<Map<string, Proposal>>(load);
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState<Progress | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [bridgeNodes, setBridgeNodes] = useState<BNode[] | null>(null);
  const cancelled = useRef(false);

  const { unique, copies } = useMemo(() => {
    const copies = new Map<string, BNode[]>();
    for (const n of library?.nodes ?? []) {
      if (n.kind !== "url" || !n.urlKey) continue;
      const list = copies.get(n.urlKey);
      if (list) list.push(n);
      else copies.set(n.urlKey, [n]);
    }
    return { unique: [...copies.values()].map((l) => l[0]!), copies };
  }, [library]);

  const missing = useMemo(() => unique.filter((n) => !proposals.has(n.urlKey!)), [unique, proposals]);

  const merge = useCallback((list: Suggestion[], nodes: BNode[]) => {
    const byId = new Map(nodes.map((n) => [n.id, n]));
    setProposals((prev) => {
      const next = new Map(prev);
      for (const s of list) {
        const key = byId.get(s.nodeId)?.urlKey;
        if (key) next.set(key, { name: s.name, category: s.category, what: s.what });
      }
      save(next);
      return next;
    });
  }, []);

  const settings = loadAiSettings();
  const estimate = settings.mode === "api" ? (missing.length / 1000) * (MODELS.find((m) => m.id === settings.model)?.costPer1000 ?? 0) : null;

  const analyze = useCallback(async (scope?: BNode[]) => {
    const todo = scope ? missingIn(scope, proposals) : missing;
    if (!todo.length || running) return;
    const s = loadAiSettings();
    setError(null);
    if (s.mode === "bridge") {
      setBridgeNodes(todo);
      return;
    }
    cancelled.current = false;
    setRunning(true);
    const batches = chunk(todo, BATCH_API);
    setProgress({ done: 0, total: todo.length });
    try {
      let done = 0;
      for (const b of batches) {
        if (cancelled.current) break;
        const r = await suggestViaApi(b, s.model);
        merge(r.suggestions, b);
        done += b.length;
        setProgress({ done, total: todo.length });
      }
    } catch (e) {
      setError(String(e));
    } finally {
      setRunning(false);
      setProgress(null);
    }
  }, [missing, running, merge, proposals]);

  const cancel = useCallback(() => { cancelled.current = true; }, []);
  const clear = useCallback(() => {
    const empty = new Map<string, Proposal>();
    save(empty);
    setProposals(empty);
  }, []);

  return (
    <Ctx.Provider value={{ proposals, unique, copies, missing, running, progress, error, estimate, analyze, cancel, clear }}>
      {children}
      <BridgeDialog
        open={!!bridgeNodes}
        nodes={bridgeNodes ?? []}
        app={settings.bridgeApp}
        onClose={() => setBridgeNodes(null)}
        onDone={(list) => {
          if (bridgeNodes) merge(list, bridgeNodes);
          setBridgeNodes(null);
        }}
      />
    </Ctx.Provider>
  );
}

/** Strony z zakresu (jedna na adres), które nie mają jeszcze propozycji. */
export function missingIn(scope: BNode[], proposals: Map<string, Proposal>): BNode[] {
  const seen = new Set<string>();
  const out: BNode[] = [];
  for (const n of scope) {
    if (n.kind !== "url" || !n.urlKey || seen.has(n.urlKey)) continue;
    seen.add(n.urlKey);
    if (!proposals.has(n.urlKey)) out.push(n);
  }
  return out;
}

export function useSuggestions() {
  const v = useContext(Ctx);
  if (!v) throw new Error("useSuggestions poza SuggestionsProvider");
  return v;
}

/** „Pogoda/Radary” → „RADARY | Ventusky” – styl nazw użytkownika (temat wielkimi literami). */
export function styledName(p: Proposal, style: "short" | "topic"): string {
  if (style === "short" || !p.category) return p.name;
  const topic = p.category.split("/").filter(Boolean).at(-1) ?? "";
  return topic ? `${topic.toLocaleUpperCase("pl-PL")} | ${p.name}` : p.name;
}
