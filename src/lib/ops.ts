/** Odpowiednik `ops::apply` z Rusta – używany tylko w podglądzie w przeglądarce. */
import { applyRemovals } from "./duplicates";
import type { BNode, OpRecord } from "./types";

/** Uproszczony odpowiednik `urlnorm::url_key` (wystarczający dla danych przykładowych). */
export function urlKey(raw: string): string | null {
  try {
    const u = new URL(raw);
    if (u.protocol !== "http:" && u.protocol !== "https:") return null;
    return u.host.toLowerCase().replace(/^www\./, "") + u.pathname.replace(/\/+$/, "") + (u.search.length > 1 ? u.search : "");
  } catch {
    return null;
  }
}

export function applyOps(nodes: BNode[], ops: OpRecord[]): BNode[] {
  const removed = new Set<string>();
  const urls = new Map<string, string>();
  for (const o of ops) {
    if (o.undone || o.synced) continue;
    if (o.op.type === "remove") o.op.ids.forEach((id) => removed.add(id));
    else o.op.changes.forEach((c) => urls.set(c.id, c.url));
  }
  const changed = urls.size ? nodes.map((n) => (urls.has(n.id) ? { ...n, url: urls.get(n.id)!, urlKey: urlKey(urls.get(n.id)!) } : n)) : nodes;
  return applyRemovals(changed, removed);
}
