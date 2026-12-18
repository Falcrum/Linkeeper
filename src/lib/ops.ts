/** Odpowiednik `ops::apply` z Rusta – używany tylko w podglądzie w przeglądarce. */
import { applyRemovals } from "./duplicates";
import type { AddItem, BNode, Op, OpRecord } from "./types";

export const NEW_PREFIX = "new:";

/** Uproszczony odpowiednik `urlnorm::url_key` (wystarczający dla danych przykładowych). */
const NOOP_FRAGMENTS = new Set(["top", "main", "content", "maincontent", "main-content", "start"]);

export function urlKey(raw: string): string | null {
  try {
    const u = new URL(raw);
    if (u.protocol !== "http:" && u.protocol !== "https:") return null;
    // Parametry śledzące (utm_*, fbclid…) nie zmieniają strony – jak w `urlnorm::url_key`.
    for (const k of [...u.searchParams.keys()]) if (/^(utm_|fbclid$|gclid$)/i.test(k)) u.searchParams.delete(k);
    // Fragment zostaje (rozdział dokumentu, widok aplikacji) – poza pustym, #top i zaznaczeniem tekstu.
    const frag = u.hash.slice(1).split(":~:")[0]!;
    const keepFrag = frag && !NOOP_FRAGMENTS.has(frag.toLowerCase());
    return u.host.toLowerCase().replace(/^www\./, "") + u.pathname.replace(/\/+$/, "") + (u.search.length > 1 ? u.search : "") + (keepFrag ? `#${frag}` : "");
  } catch {
    return null;
  }
}

export function applyOps(nodes: BNode[], ops: OpRecord[]): BNode[] {
  let out = nodes;
  for (const o of ops) {
    if (o.undone || o.synced) continue;
    out = applyOne(out, o.op);
  }
  return out;
}

function applyOne(nodes: BNode[], op: Op): BNode[] {
  switch (op.type) {
    case "remove":
      return applyRemovals(nodes, new Set(op.ids));
    case "setUrl": {
      const m = new Map(op.changes.map((c) => [c.id, c.url]));
      return nodes.map((n) => (m.has(n.id) && n.kind === "url" ? { ...n, url: m.get(n.id)!, urlKey: urlKey(m.get(n.id)!) } : n));
    }
    case "rename": {
      const m = new Map(op.changes.map((c) => [c.id, c.title.trim()]));
      return nodes.map((n) => (m.get(n.id) ? { ...n, title: m.get(n.id)! } : n));
    }
    case "organize":
      return organize(nodes, op.root, op.moves, op.pruneEmpty, op.base ?? null);
    case "add":
      return addItems(nodes, op.items);
  }
}

/** Odpowiednik `ops::add_items`: brakujące foldery są tworzone, strona już obecna w profilu jest pomijana. */
function addItems(input: BNode[], items: AddItem[]): BNode[] {
  const nodes = input.slice();
  const nextPos = new Map<string, number>();
  for (const n of nodes) if (n.parentId) nextPos.set(n.parentId, Math.max(nextPos.get(n.parentId) ?? 0, n.position + 1));
  const take = (p: string) => { const v = nextPos.get(p) ?? 0; nextPos.set(p, v + 1); return v; };
  const folderByName = new Map<string, string>();
  for (const n of nodes) if (n.kind === "folder" && n.parentId) {
    const k = `${n.parentId}\u0000${n.title.trim().toLowerCase()}`;
    if (!folderByName.has(k)) folderByName.set(k, n.id);
  }
  const present = new Set(nodes.filter((n) => n.url).map((n) => `${n.source}\u0000${n.urlKey ?? n.url}`));
  for (const it of items) {
    const key = urlKey(it.url) ?? it.url;
    if (present.has(`${it.source}\u0000${key}`)) continue;
    const order = it.root === "toolbar" ? ROOT_ORDER.toolbar : ROOT_ORDER.other;
    const rootNode = nodes.find((n) => n.source === it.source && !n.parentId && n.root === it.root)
      ?? order.map((r) => nodes.find((n) => n.source === it.source && !n.parentId && n.root === r)).find(Boolean);
    if (!rootNode) continue;
    let parent = rootNode.id;
    let soFar = "";
    for (const seg of it.path.map((s) => s.trim()).filter(Boolean)) {
      soFar = soFar ? `${soFar}/${seg}` : seg;
      const k = `${parent}\u0000${seg.toLowerCase()}`;
      let id = folderByName.get(k);
      if (!id) {
        id = `${it.source}/${NEW_PREFIX}${it.root}:${soFar}`;
        nodes.push({ id, source: it.source, parentId: parent, kind: "folder", title: seg, url: null, urlKey: null, dateAdded: Date.now(), position: take(parent), root: null });
        folderByName.set(k, id);
      }
      parent = id;
    }
    nodes.push({ id: `${it.source}/${NEW_PREFIX}url:${key}`, source: it.source, parentId: parent, kind: "url", title: it.title, url: it.url, urlKey: urlKey(it.url), dateAdded: Date.now(), position: take(parent), root: null });
    present.add(`${it.source}\u0000${key}`);
  }
  return nodes;
}

const ROOT_ORDER = { toolbar: ["toolbar", "other", "unsorted", "menu"], other: ["other", "unsorted", "menu", "toolbar"] };

export function organize(input: BNode[], root: "toolbar" | "other", moves: { id: string; path: string[] }[], pruneEmpty: boolean, base: string | null = null): BNode[] {
  let nodes = input.map((n) => ({ ...n }));
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const nextPos = new Map<string, number>();
  for (const n of nodes) if (n.parentId) nextPos.set(n.parentId, Math.max(nextPos.get(n.parentId) ?? 0, n.position + 1));
  const folderByName = new Map<string, string>();
  for (const n of nodes) if (n.kind === "folder" && n.parentId) {
    const k = `${n.parentId}\u0000${n.title.trim().toLowerCase()}`;
    if (!folderByName.has(k)) folderByName.set(k, n.id);
  }
  const rootOf = new Map<string, string>();
  const baseNode = base ? byId.get(base) : undefined;
  if (base) {
    if (baseNode?.kind === "folder") rootOf.set(baseNode.source, baseNode.id);
  } else for (const s of new Set(nodes.map((n) => n.source))) {
    for (const r of ROOT_ORDER[root]) {
      const f = nodes.find((n) => n.source === s && !n.parentId && n.root === r);
      if (f) { rootOf.set(s, f.id); break; }
    }
  }
  const scope = base ? `in:${base.slice(base.indexOf("/") + 1)}:` : "";
  const created: BNode[] = [];
  const emptied = new Set<string>();
  const take = (p: string) => { const v = nextPos.get(p) ?? 0; nextPos.set(p, v + 1); return v; };

  for (const m of moves) {
    const n = byId.get(m.id);
    if (!n || n.kind !== "url") continue;
    const path = m.path.map((s) => s.trim()).filter(Boolean);
    const r = rootOf.get(n.source);
    if (!path.length || !r) continue;
    let parent = r;
    let soFar = "";
    for (const seg of path) {
      soFar = soFar ? `${soFar}/${seg}` : seg;
      const k = `${parent}\u0000${seg.toLowerCase()}`;
      let id = folderByName.get(k);
      if (!id) {
        id = `${n.source}/${NEW_PREFIX}${scope}${soFar}`;
        created.push({ id, source: n.source, parentId: parent, kind: "folder", title: seg, url: null, urlKey: null, dateAdded: Date.now(), position: take(parent), root: null });
        folderByName.set(k, id);
      }
      parent = id;
    }
    if (n.parentId === parent) continue;
    if (n.parentId) emptied.add(n.parentId);
    n.parentId = parent;
    n.position = take(parent);
  }
  nodes = nodes.concat(created);

  if (pruneEmpty) {
    for (;;) {
      const hasKids = new Set(nodes.map((n) => n.parentId).filter(Boolean));
      const gone = new Set(nodes.filter((n) => n.kind === "folder" && n.parentId && !n.root && emptied.has(n.id) && !hasKids.has(n.id)).map((n) => n.id));
      if (!gone.size) break;
      for (const n of nodes) if (gone.has(n.id) && n.parentId) emptied.add(n.parentId);
      nodes = nodes.filter((n) => !gone.has(n.id));
    }
  }
  return nodes;
}
