/**
 * Wykrywanie duplikatów.
 *
 * - `same`  – ta sama strona kilka razy w tym samym profilu przeglądarki → zbędne kopie do usunięcia.
 * - `cross` – ta sama strona w kilku przeglądarkach → przy synchronizacji staną się jedną zakładką.
 * - `similar` – ta sama domena i tytuł, ale inny adres → do decyzji użytkownika.
 */
import { domainOf } from "./browsers";
import type { AddItem, BNode, Library, Removal } from "./types";

export interface Occurrence {
  node: BNode;
  /** Tytuły folderów od korzenia (bez nazwy przeglądarki). */
  path: string[];
}

export interface DupGroup {
  key: string;
  title: string;
  domain: string;
  url: string;
  items: Occurrence[];
  sources: string[];
  /** Domyślnie proponowane do usunięcia (tylko dla `same`). */
  remove: string[];
  /** Kopie w jednym profilu leżą w różnych folderach – każda może mieć inne przeznaczenie, więc nie scalamy hurtem. */
  spread: boolean;
}

export interface DupAnalysis {
  same: DupGroup[];
  cross: DupGroup[];
  similar: DupGroup[];
  /** Ile zakładek zniknie po scaleniu grup `same` z kopiami w tym samym folderze. */
  removable: number;
  /** Grupy `same` z kopiami w różnych folderach – tylko pojedynczo, po decyzji użytkownika. */
  spread: number;
}

const norm = (s: string) =>
  s.toLocaleLowerCase("pl").normalize("NFD").replace(/\p{M}/gu, "").replace(/[^\p{L}\p{N}]+/gu, " ").trim();

function pathOf(n: BNode, byId: Map<string, BNode>): string[] {
  const out: string[] = [];
  let cur = n.parentId ? byId.get(n.parentId) : undefined;
  while (cur) {
    out.unshift(cur.title);
    cur = cur.parentId ? byId.get(cur.parentId) : undefined;
  }
  return out;
}

/** 0 = własna nazwa, 1 = tytuł wyglądający jak adres, 2 = brak tytułu. */
export function titleScore(t: string): number {
  const s = t.trim();
  if (!s) return 2;
  return !/\s/.test(s) && /[./]/.test(s) ? 1 : 0;
}

/**
 * Która kopia zostaje: najpierw ta w podfolderze (jest już uporządkowana),
 * potem ta z własną nazwą (nie adresem), potem najstarsza.
 */
export function pickKeeper(items: Occurrence[]): Occurrence {
  return [...items].sort((a, b) => {
    const da = a.path.length > 1 ? 0 : 1, db = b.path.length > 1 ? 0 : 1;
    if (da !== db) return da - db;
    const ta = titleScore(a.node.title), tb = titleScore(b.node.title);
    if (ta !== tb) return ta - tb;
    return (a.node.dateAdded ?? Infinity) - (b.node.dateAdded ?? Infinity);
  })[0];
}

/** Dla grupy: id do usunięcia tak, żeby w każdym profilu została jedna kopia (keepers nadpisują wybór). */
export function removalFor(items: Occurrence[], keepers: Record<string, string> = {}): string[] {
  const bySource = new Map<string, Occurrence[]>();
  for (const o of items) {
    const arr = bySource.get(o.node.source) ?? [];
    arr.push(o);
    bySource.set(o.node.source, arr);
  }
  const out: string[] = [];
  for (const [src, arr] of bySource) {
    if (arr.length < 2) continue;
    const keep = keepers[src] ?? pickKeeper(arr).node.id;
    for (const o of arr) if (o.node.id !== keep) out.push(o.node.id);
  }
  return out;
}

export function analyze(lib: Library, byId: Map<string, BNode>): DupAnalysis {
  const byKey = new Map<string, BNode[]>();
  const urls = lib.nodes.filter((n) => n.kind === "url");
  for (const n of urls) {
    if (!n.urlKey) continue;
    const arr = byKey.get(n.urlKey);
    if (arr) arr.push(n);
    else byKey.set(n.urlKey, [n]);
  }

  const same: DupGroup[] = [];
  const cross: DupGroup[] = [];
  const mk = (key: string, nodes: BNode[]): DupGroup => {
    const items = nodes.map((node) => ({ node, path: pathOf(node, byId) }));
    const best = pickKeeper(items).node;
    return {
      key,
      title: best.title || domainOf(best.url),
      domain: domainOf(best.url),
      url: best.url ?? "",
      items,
      sources: [...new Set(nodes.map((n) => n.source))],
      remove: [],
      spread: false,
    };
  };

  for (const [key, nodes] of byKey) {
    if (nodes.length < 2) continue;
    const g = mk(key, nodes);
    g.remove = removalFor(g.items);
    g.spread = nodes.some((n) => nodes.some((m) => m.source === n.source && m.parentId !== n.parentId));
    if (g.remove.length) same.push(g);
    else cross.push(g);
  }

  // Podobne: ta sama domena + ten sam tytuł, różne adresy.
  const byTitle = new Map<string, BNode[]>();
  for (const n of urls) {
    const t = norm(n.title);
    if (t.length < 4 || !n.urlKey) continue;
    const k = `${domainOf(n.url)}|${t}`;
    const arr = byTitle.get(k);
    if (arr) arr.push(n);
    else byTitle.set(k, [n]);
  }
  const similar: DupGroup[] = [];
  for (const [key, nodes] of byTitle) {
    if (new Set(nodes.map((n) => n.urlKey)).size < 2) continue;
    similar.push(mk(`sim:${key}`, nodes));
  }

  const bySize = (a: DupGroup, b: DupGroup) => b.items.length - a.items.length || a.title.localeCompare(b.title, "pl");
  // Najpierw oczywiste (ten sam folder), potem wymagające decyzji.
  same.sort((a, b) => Number(a.spread) - Number(b.spread) || bySize(a, b));
  cross.sort(bySize);
  similar.sort(bySize);
  const sure = same.filter((g) => !g.spread);
  return { same, cross, similar, removable: sure.reduce((s, g) => s + g.remove.length, 0), spread: same.length - sure.length };
}

/** Odpowiednik `ops::apply` z Rusta – używany tylko w podglądzie w przeglądarce. */
export function applyRemovals(nodes: BNode[], ids: Set<string>): BNode[] {
  if (!ids.size) return nodes;
  const children = new Map<string, string[]>();
  for (const n of nodes) if (n.parentId) children.set(n.parentId, [...(children.get(n.parentId) ?? []), n.id]);
  const all = new Set<string>();
  const stack = [...ids];
  while (stack.length) {
    const id = stack.pop()!;
    if (all.has(id)) continue;
    all.add(id);
    stack.push(...(children.get(id) ?? []));
  }
  return nodes.filter((n) => !all.has(n.id));
}

/** Zbędne kopie: ta sama strona więcej niż raz w tym samym profilu (jak `redundant` w Rust). */
export function countRedundant(nodes: BNode[]): number {
  const seen = new Set<string>();
  let n = 0;
  for (const x of nodes) {
    if (x.kind !== "url" || !x.urlKey) continue;
    const k = `${x.source}\u0000${x.urlKey}`;
    if (seen.has(k)) n++;
    else seen.add(k);
  }
  return n;
}

/** Strona, której brakuje w części profili. */
export interface MissingPage {
  key: string;
  title: string;
  domain: string;
  url: string;
  /** Profile, które ją mają. */
  present: string[];
  /** Profile (z wybranych), którym jej brakuje. */
  missing: string[];
  /** Gdzie leży w profilu-wzorcu: rodzaj folderu głównego i ścieżka folderów pod nim. */
  root: string;
  path: string[];
}

/** Rodzaj folderu głównego i ścieżka pod nim (bez nazwy folderu głównego). */
export function placement(n: BNode, byId: Map<string, BNode>): { root: string; path: string[] } {
  const chain: BNode[] = [];
  let cur = n.parentId ? byId.get(n.parentId) : undefined;
  while (cur) {
    chain.unshift(cur);
    cur = cur.parentId ? byId.get(cur.parentId) : undefined;
  }
  const top = chain.shift();
  const root = top?.root ?? "other";
  // Szybkie wybieranie Opery: w innych przeglądarkach trafia do „Inne zakładki › Szybkie wybieranie”.
  if (root === "speeddial") return { root: "other", path: ["Szybkie wybieranie", ...chain.slice(1).map((f) => f.title)] };
  return { root, path: chain.map((f) => f.title) };
}

/**
 * Strony, których brakuje w niektórych z wybranych profili. Wzorcem (tytuł, folder) jest kopia
 * z najlepszym tytułem – ta sama, którą zostawia scalanie duplikatów.
 */
export function missingPages(lib: Library, byId: Map<string, BNode>, included: string[]): MissingPage[] {
  const inc = new Set(included);
  // Strony celowo usunięte w danej przeglądarce – nie proponujemy ich tam z powrotem.
  const removed = new Set((lib.removals ?? []).map((r) => `${r.sourceKey}\u0000${r.urlKey}`));
  if (inc.size < 2) return [];
  const byKey = new Map<string, BNode[]>();
  for (const n of lib.nodes) {
    if (n.kind !== "url" || !n.urlKey || !n.url || !inc.has(n.source)) continue;
    const arr = byKey.get(n.urlKey);
    if (arr) arr.push(n);
    else byKey.set(n.urlKey, [n]);
  }
  const out: MissingPage[] = [];
  for (const [key, nodes] of byKey) {
    const present = [...new Set(nodes.map((n) => n.source))];
    if (present.length === inc.size) continue;
    const missing = included.filter((s) => !present.includes(s) && !removed.has(`${s}\u0000${key}`));
    if (!missing.length) continue;
    const best = pickKeeper(nodes.map((node) => ({ node, path: [] }))).node;
    const { root, path } = placement(best, byId);
    out.push({
      key,
      title: best.title || domainOf(best.url),
      domain: domainOf(best.url),
      url: best.url!,
      present,
      missing,
      root,
      path,
    });
  }
  return out.sort((a, b) => b.present.length - a.present.length || a.title.localeCompare(b.title, "pl"));
}

export function addItemsFor(pages: MissingPage[]): AddItem[] {
  return pages.flatMap((p) => p.missing.map((source) => ({ source, root: p.root, path: p.path, title: p.title, url: p.url })));
}

/** Strona usunięta ręcznie w jednej przeglądarce, a nadal obecna w innych. */
export interface DeletedPage {
  removal: Removal;
  /** Kopie w pozostałych (wybranych) profilach – do usunięcia. */
  copies: BNode[];
  /** Profile, które ją nadal mają. */
  others: string[];
  domain: string;
}

export function deletedPages(lib: Library, included: string[]): DeletedPage[] {
  const inc = new Set(included);
  const bySourceKey = new Set(lib.nodes.filter((n) => n.kind === "url" && n.urlKey).map((n) => `${n.source}\u0000${n.urlKey}`));
  const out: DeletedPage[] = [];
  for (const r of lib.removals ?? []) {
    if (bySourceKey.has(`${r.sourceKey}\u0000${r.urlKey}`)) continue; // przywrócona (np. czeka na zapis)
    const copies = lib.nodes.filter((n) => n.kind === "url" && n.urlKey === r.urlKey && n.source !== r.sourceKey && inc.has(n.source));
    if (!copies.length) continue;
    out.push({ removal: r, copies, others: [...new Set(copies.map((n) => n.source))], domain: domainOf(r.url) });
  }
  return out;
}
