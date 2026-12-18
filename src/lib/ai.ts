/**
 * Warstwa AI – dwa tryby:
 *  - "api":    zapytania do Claude przez klucz API (wysyła je Rust, klucz siedzi w Menedżerze poświadczeń),
 *  - "bridge": most przez aplikację AI (Claude, ChatGPT, Gemini, Grok) – Linkeeper przygotowuje
 *              polecenie, użytkownik wkleja je do czatu, a odpowiedź wkleja z powrotem.
 * Oba tryby używają tego samego polecenia i tego samego parsera odpowiedzi.
 */
import { invoke } from "@tauri-apps/api/core";
import { domainOf } from "./browsers";
import { isTauri } from "./tauri";
import type { BNode } from "./types";

export type AiMode = "api" | "bridge";
export type AiModel = "claude-opus-5-5" | "claude-sonnet-5-5" | "claude-haiku-5-5";
export type BridgeApp = "claude" | "chatgpt" | "gemini" | "grok";

export interface AiSettings {
  mode: AiMode;
  model: AiModel;
  bridgeApp: BridgeApp;
}

/** Szacunkowy koszt w USD za 1000 zakładek (ok. 50 tokenów wejścia i 45 wyjścia na zakładkę). */
export const MODELS: { id: AiModel; label: string; hint: string; costPer1000: number }[] = [
  { id: "claude-opus-5-5", label: "Opus 5.5", hint: "najlepsze nazwy i kategorie", costPer1000: 1.2 },
  { id: "claude-sonnet-5-5", label: "Sonnet 5.5", hint: "szybki, bardzo dobry", costPer1000: 0.6 },
  { id: "claude-haiku-5-5", label: "Haiku 5.5", hint: "najtańszy, wystarczający", costPer1000: 0.03 },
];

export const BRIDGE_APPS: { id: BridgeApp; label: string; url: string; color: string; letter: string }[] = [
  { id: "claude", label: "Claude", url: "https://claude.ai/new", color: "#d97757", letter: "C" },
  { id: "chatgpt", label: "ChatGPT", url: "https://chatgpt.com/", color: "#10a37f", letter: "G" },
  { id: "gemini", label: "Gemini", url: "https://gemini.google.com/app", color: "#4c8df6", letter: "G" },
  { id: "grok", label: "Grok", url: "https://grok.com/", color: "#2b2b2b", letter: "X" },
];

const SETTINGS_KEY = "linkeeper.ai";
const DEFAULTS: AiSettings = { mode: "bridge", model: "claude-opus-5-5", bridgeApp: "claude" };

export function loadAiSettings(): AiSettings {
  try {
    return { ...DEFAULTS, ...JSON.parse(localStorage.getItem(SETTINGS_KEY) ?? "{}") };
  } catch {
    return DEFAULTS;
  }
}

export function saveAiSettings(s: AiSettings) {
  localStorage.setItem(SETTINGS_KEY, JSON.stringify(s));
}

/* ------------------------------ Polecenie ------------------------------ */

export interface Suggestion {
  /** Id węzła w bibliotece. */
  nodeId: string;
  /** Krótka nazwa – czym jest strona (np. „Ventusky”). */
  name: string;
  /** Temat, ścieżka folderów oddzielona „/” (np. „Pogoda/Radary”). */
  category: string;
  /** Jednozdaniowy opis, czym jest strona. */
  what: string;
}

/** Ile zakładek w jednej porcji. Mniejsze porcje = krótsze polecenia do wklejenia. */
export const BATCH_API = 120;
export const BATCH_BRIDGE = 80;

export const SYSTEM = `Jesteś asystentem porządkującym zakładki przeglądarki użytkownika z Polski.
Dla każdej zakładki zaproponuj:
- "name": krótką nazwę (1–4 słowa), mówiącą czym jest strona; zwykle nazwa serwisu, a gdy to konkretna podstrona – serwis + co to jest (np. "Ventusky", "Allegro – zamówienia"). Bez zbędnych dopisków typu "Strona główna", "Home", "| Oficjalna strona".
- "category": temat w formie ścieżki folderów, 1–2 poziomy, oddzielone "/", po polsku, z wielkiej litery (np. "Pogoda/Radary", "Zakupy", "Programowanie/Narzędzia"). Używaj spójnych, ogólnych kategorii – te same dla podobnych stron.
- "what": jedno krótkie zdanie po polsku, czym jest strona.
Jeśli nie znasz strony, wnioskuj z domeny i tytułu. Zachowaj oryginalne "id".`;

const SCHEMA = {
  type: "object",
  properties: {
    items: {
      type: "array",
      items: {
        type: "object",
        properties: {
          id: { type: "string" },
          name: { type: "string" },
          category: { type: "string" },
          what: { type: "string" },
        },
        required: ["id", "name", "category", "what"],
        additionalProperties: false,
      },
    },
  },
  required: ["items"],
  additionalProperties: false,
} as const;

/**
 * Znacznik eksportu: 3 litery wyliczone z listy zakładek. Wchodzi w każde id („kqz12”),
 * więc odpowiedź na inny eksport (inną porcję, starszy plik) nie przypisze nazw nie tym stronom.
 */
export function batchTag(nodes: BNode[]): string {
  let h = 2166136261;
  for (const n of nodes) for (let i = 0; i < n.id.length; i++) h = Math.imul(h ^ n.id.charCodeAt(i), 16777619) >>> 0;
  let tag = "";
  for (let i = 0; i < 3; i++) {
    tag += String.fromCharCode(97 + (h % 26));
    h = Math.floor(h / 26);
  }
  return tag;
}

/** Lista zakładek dla modelu: krótkie id ze znacznikiem eksportu, tytuł, adres. */
export function batchPayload(nodes: BNode[]): string {
  const tag = batchTag(nodes);
  return nodes
    .map((n, i) => JSON.stringify({ id: `${tag}${i + 1}`, title: n.title.slice(0, 160), url: (n.url ?? "").slice(0, 200) }))
    .join("\n");
}

export function bridgePrompt(nodes: BNode[], part?: { index: number; total: number }): string {
  const head = part && part.total > 1 ? `(Porcja ${part.index + 1} z ${part.total})\n\n` : "";
  return `${head}${SYSTEM}

Odpowiedz WYŁĄCZNIE jednym blokiem JSON w formacie:
{"items":[{"id":"${batchTag(nodes)}1","name":"…","category":"…","what":"…"}]}
Bez żadnego tekstu przed ani po. Uwzględnij wszystkie ${nodes.length} zakładek, z dokładnie tymi samymi id.

Zakładki (jedna na linię):
${batchPayload(nodes)}`;
}

export class ParseError extends Error {}

/* --------------------- Most „jeden plik” (duże biblioteki) --------------------- */

export const BRIDGE_FILE_NAME = "linkeeper-zakladki.md";

/**
 * Jeden plik Markdown z poleceniem i wszystkimi zakładkami – do dodania w czacie jako załącznik.
 * Odpowiedź jest zwięzła (jedna linia na zakładkę), bo przy tysiącach zakładek liczy się każdy znak.
 * `only` – numery (od 1) zakładek do ujęcia, np. tylko tych, dla których brakuje odpowiedzi.
 */
export function bridgeFile(nodes: BNode[], only?: Set<number>): string {
  const tag = batchTag(nodes);
  const ids = nodes.map((_, i) => i + 1).filter((id) => !only || only.has(id));
  // „|” rozdziela pola – w tytułach zamieniamy go na „¦”, żeby każda linia była jednoznaczna.
  const lines = ids.map((id) => {
    const n = nodes[id - 1]!;
    return `${tag}${id} | ${n.title.replace(/\s+/g, " ").replace(/\|/g, "¦").slice(0, 160)} | ${(n.url ?? "").slice(0, 200)}`;
  });
  return `# Linkeeper – zakładki do uporządkowania

${SYSTEM.replace(/\n- "what":[^\n]*/, "").replace('Zachowaj oryginalne "id".', "")}

## Jak odpowiedzieć
Przygotuj plik tekstowy **linkeeper-odpowiedz.txt** do pobrania (jeśli nie możesz tworzyć plików – odpowiedz tekstem w bloku kodu).
Jedna linia na zakładkę, w formacie:

\`\`\`
id | krótka nazwa | Kategoria/Podkategoria
\`\`\`

Przykład:
\`\`\`
${tag}1 | Ventusky | Pogoda/Radary
${tag}2 | Allegro – zamówienia | Zakupy
\`\`\`

Zasady:
- Uwzględnij wszystkie ${ids.length} zakładek, w kolejności, z dokładnie tym samym id (np. ${tag}1).
- Bez nagłówków, komentarzy i podsumowań – tylko linie w tym formacie.
- Jeśli odpowiedź jest za długa na jeden raz, zrób kolejne części (linkeeper-odpowiedz-2.txt itd.) i kontynuuj od miejsca, w którym skończyłeś.

## Zakładki (${ids.length}) – id | tytuł | adres
${lines.join("\n")}
`;
}

/** Odpowiedź w formacie linii `id | nazwa | kategoria`. Zwraca `null`, gdy tekst nie ma takich linii. */
function parseLines(text: string): Record<string, unknown>[] | null {
  const out: Record<string, unknown>[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim().replace(/^[-*]\s+/, "").replace(/^\|/, "").replace(/\|$/, "").trim();
    const m = /^([a-z]{3}\d+|\d+)\s*\|\s*(.+)$/i.exec(line);
    if (!m) continue;
    const rest = m[2]!;
    const cut = rest.lastIndexOf("|");
    const name = (cut === -1 ? rest : rest.slice(0, cut)).trim();
    const category = cut === -1 ? "" : rest.slice(cut + 1).trim();
    out.push({ id: m[1], name, category });
  }
  return out.length ? out : null;
}

/**
 * Czyta odpowiedź modelu (z API, wklejoną z czatu albo z pliku) i mapuje numery na węzły.
 * Rozumie JSON `{"items":[…]}` oraz linie `id | nazwa | kategoria`.
 */
export function parseSuggestions(text: string, nodes: BNode[]): { suggestions: Suggestion[]; missing: number; foreign: number } {
  const tag = batchTag(nodes);
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  let items: unknown;
  if (start !== -1 && end > start && /"items"\s*:/.test(text)) {
    try {
      items = (JSON.parse(text.slice(start, end + 1)) as { items?: unknown }).items;
    } catch {
      items = parseLines(text);
      if (!items) throw new ParseError("Odpowiedź nie jest poprawnym JSON-em – może została ucięta? Poproś czat o dokończenie i wklej całość.");
    }
  } else {
    items = parseLines(text);
    if (!items) throw new ParseError("Nie znalazłem w odpowiedzi propozycji. Wczytaj plik od czatu albo skopiuj całą odpowiedź.");
  }
  if (!Array.isArray(items)) throw new ParseError("W odpowiedzi brakuje listy „items”.");

  const out: Suggestion[] = [];
  const seen = new Set<number>();
  // Pozycje bez znacznika tego eksportu (inna porcja, starszy plik) – nie zgadujemy, do czego należą.
  let foreign = 0;
  for (const it of items) {
    if (!it || typeof it !== "object") continue;
    const r = it as Record<string, unknown>;
    const m = /^([a-z]{3})(\d+)$/i.exec(String(r.id ?? "").trim());
    if (!m || m[1]!.toLowerCase() !== tag) {
      foreign++;
      continue;
    }
    const idx = Number(m[2]) - 1;
    const node = nodes[idx];
    if (!node || seen.has(idx) || typeof r.name !== "string" || !r.name.trim()) continue;
    seen.add(idx);
    out.push({
      nodeId: node.id,
      name: r.name.trim().slice(0, 80),
      category: typeof r.category === "string" ? r.category.trim().replace(/\s*\/\s*/g, "/").slice(0, 80) : "",
      what: typeof r.what === "string" ? r.what.trim().slice(0, 200) : "",
    });
  }
  if (!out.length && foreign) throw new ParseError(`To odpowiedź na inny eksport – tu numery zaczynają się od „${tag}”. Wczytaj odpowiedź na ten plik albo tę porcję.`);
  if (!out.length) throw new ParseError("Odpowiedź nie zawiera propozycji dla tych zakładek – czy to odpowiedź na właściwą porcję?");
  return { suggestions: out, missing: nodes.length - out.length, foreign };
}

export function chunk<T>(xs: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < xs.length; i += size) out.push(xs.slice(i, i + size));
  return out;
}

/* ------------------------------ Tryb API ------------------------------ */

export interface KeyStatus {
  configured: boolean;
  hint: string | null;
}

export interface CompleteResponse {
  text: string;
  model: string;
  inputTokens: number;
  outputTokens: number;
}

let demoKey: string | null = null;
const demoStatus = (): KeyStatus => ({ configured: !!demoKey, hint: demoKey?.slice(-4) ?? null });

export const aiKey = {
  status: (): Promise<KeyStatus> => (isTauri ? invoke("ai_key_status") : Promise.resolve(demoStatus())),
  set: async (key: string): Promise<KeyStatus> => {
    if (isTauri) return invoke("ai_set_key", { key });
    if (!key.trim().startsWith("sk-ant-")) throw "To nie wygląda na klucz API Anthropic (powinien zaczynać się od „sk-ant-”).";
    demoKey = key.trim();
    return demoStatus();
  },
  clear: async (): Promise<void> => {
    if (isTauri) return invoke("ai_clear_key");
    demoKey = null;
  },
};

/** Demo w przeglądarce: udaje model, żeby dało się obejrzeć interfejs bez klucza. */
function demoAnswer(nodes: BNode[]): string {
  const rules: [RegExp, string][] = [
    [/meteo|ventusky|pogod|windy|burze|imgw/, "Pogoda/Prognozy"],
    [/radar|blitz|lightning/, "Pogoda/Radary"],
    [/allegro|amazon|ceneo|olx|ikea|empik/, "Zakupy"],
    [/github|stackoverflow|mdn|npm|rust|developer|docs/, "Programowanie/Dokumentacja"],
    [/youtube|netflix|spotify|twitch|filmweb/, "Rozrywka"],
    [/wiki|britannica|sjp/, "Wiedza"],
    [/bank|mbank|pko|revolut|ing\./, "Finanse"],
    [/gmail|outlook|proton|mail/, "Poczta"],
    [/news|onet|wp\.pl|bbc|tvn|gazeta/, "Wiadomości"],
  ];
  return JSON.stringify({
    items: nodes.map((n, i) => {
      const d = domainOf(n.url);
      const base = d.split(".")[0] ?? d;
      const hay = `${d} ${n.title}`.toLowerCase();
      const category = rules.find(([re]) => re.test(hay))?.[1] ?? "Inne";
      return { id: `${batchTag(nodes)}${i + 1}`, name: base.charAt(0).toUpperCase() + base.slice(1), category, what: `Serwis ${d} (dane przykładowe).` };
    }),
  });
}

export async function suggestViaApi(nodes: BNode[], model: AiModel): Promise<{ suggestions: Suggestion[]; missing: number; usage: { input: number; output: number; model: string } }> {
  if (!isTauri) {
    await new Promise((r) => setTimeout(r, 900));
    if (!demoKey) throw "Brak klucza API – dodaj go w Ustawieniach.";
    return { ...parseSuggestions(demoAnswer(nodes), nodes), usage: { input: 0, output: 0, model } };
  }
  const res = await invoke<CompleteResponse>("ai_complete", {
    request: {
      model,
      system: SYSTEM,
      prompt: `Zakładki (jedna na linię, JSON):\n${batchPayload(nodes)}`,
      schema: SCHEMA,
      maxTokens: 16000,
    },
  });
  return { ...parseSuggestions(res.text, nodes), usage: { input: res.inputTokens, output: res.outputTokens, model: res.model } };
}

export { openExternal } from "./tauri";
