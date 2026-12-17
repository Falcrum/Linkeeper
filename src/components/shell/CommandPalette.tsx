import { AnimatePresence, motion } from "motion/react";
import { CornerDownLeft, ExternalLink, Search } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { routes, type RouteId } from "../../lib/routes";
import { spring } from "../../lib/motion";
import { useLibrary } from "../../lib/library";
import { browserMeta } from "../../lib/browsers";
import { openExternal } from "../../lib/tauri";
import "./palette.css";

const norm = (s: string) => s.toLocaleLowerCase("pl").normalize("NFD").replace(/\p{M}/gu, "");

export function CommandPalette({ open, onClose, onNavigate }: {
  open: boolean; onClose: () => void; onNavigate: (id: RouteId) => void;
}) {
  const [q, setQ] = useState("");
  const [sel, setSel] = useState(0);
  const input = useRef<HTMLInputElement>(null);

  const { library } = useLibrary();
  const views = useMemo(() => {
    const n = norm(q.trim());
    return routes.filter((r) => !n || norm(`${r.label} ${r.description}`).includes(n));
  }, [q]);
  // Zakładki: od 2 znaków, każda strona raz (z listą przeglądarek, w których jest).
  const pages = useMemo(() => {
    const n = norm(q.trim());
    if (n.length < 2 || !library) return [];
    const out = new Map<string, { title: string; url: string; browsers: Set<string> }>();
    for (const b of library.nodes) {
      if (b.kind !== "url" || !b.url || !b.urlKey) continue;
      const hit = out.get(b.urlKey);
      if (hit) { hit.browsers.add(b.source); continue; }
      if (out.size >= 30) continue;
      if (norm(`${b.title} ${b.url}`).includes(n)) out.set(b.urlKey, { title: b.title || b.url, url: b.url, browsers: new Set([b.source]) });
    }
    return [...out.values()].slice(0, 8);
  }, [q, library]);
  const browserOf = useMemo(() => new Map(library?.sources.map((s) => [s.key, s.browser]) ?? []), [library]);
  type Item = { kind: "view"; route: (typeof routes)[number] } | { kind: "page"; page: (typeof pages)[number] };
  const items: Item[] = useMemo(() => [...views.map((route) => ({ kind: "view" as const, route })), ...pages.map((page) => ({ kind: "page" as const, page }))], [views, pages]);

  useEffect(() => { if (open) { setQ(""); setSel(0); requestAnimationFrame(() => input.current?.focus()); } }, [open]);
  useEffect(() => setSel(0), [q]);

  const run = (it: Item) => {
    if (it.kind === "view") onNavigate(it.route.id);
    else void openExternal(it.page.url);
    onClose();
  };

  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === "ArrowDown") { e.preventDefault(); setSel((s) => Math.min(items.length - 1, s + 1)); }
    else if (e.key === "ArrowUp") { e.preventDefault(); setSel((s) => Math.max(0, s - 1)); }
    else if (e.key === "Enter" && items[sel]) run(items[sel]);
    else if (e.key === "Escape") onClose();
  };

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          className="palette-backdrop"
          initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0, transition: { duration: 0.1 } }}
          transition={{ duration: 0.15 }}
          onMouseDown={onClose}
        >
          <motion.div
            className="palette" role="dialog" aria-label="Paleta poleceń"
            initial={{ opacity: 0, scale: 0.96, y: -8 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.98, y: -4, transition: { duration: 0.1 } }}
            transition={spring.snappy}
            onMouseDown={(e) => e.stopPropagation()}
            onKeyDown={onKey}
          >
            <div className="palette__input">
              <Search />
              <input ref={input} value={q} onChange={(e) => setQ(e.target.value)} placeholder="Przejdź do widoku albo szukaj zakładki…" />
            </div>
            <div className="palette__list" role="listbox">
              {items.length === 0 && <div className="palette__empty">Brak wyników dla „{q}”</div>}
              {items.map((it, i) => (
                <div key={it.kind === "view" ? it.route.id : it.page.url}>
                  {it.kind === "page" && (i === 0 || items[i - 1]!.kind === "view") && <div className="palette__group">Zakładki</div>}
                  <button
                    role="option"
                    aria-selected={i === sel}
                    className="palette__item"
                    onMouseMove={() => setSel(i)}
                    onClick={() => run(it)}
                  >
                    {i === sel && <motion.span layoutId="palette-sel" className="palette__sel" transition={spring.snappy} />}
                    {it.kind === "view" ? (
                      <>
                        <it.route.icon />
                        <span className="palette__label">{it.route.label}</span>
                        <span className="palette__desc">{it.route.description}</span>
                      </>
                    ) : (
                      <>
                        <ExternalLink />
                        <span className="palette__label palette__label--page">{it.page.title}</span>
                        <span className="palette__desc">{it.page.url.replace(/^https?:\/\/(www\.)?/, "")}</span>
                        <span className="palette__tiles">
                          {[...it.page.browsers].map((k) => { const m = browserMeta(browserOf.get(k) ?? ""); return <span key={k} className="tile tile--xs" style={{ background: m.color }}>{m.short}</span>; })}
                        </span>
                      </>
                    )}
                    {i === sel && <CornerDownLeft className="palette__enter" />}
                  </button>
                </div>
              ))}
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
