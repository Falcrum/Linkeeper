import { useVirtualizer } from "@tanstack/react-virtual";
import { openExternal } from "../lib/tauri";
import { AnimatePresence, motion } from "motion/react";
import { ChevronRight, Copy as CopyIcon, ExternalLink, Folder, FolderOpen, ScanSearch, Search, X } from "lucide-react";
import { memo, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { Badge, Button, Card, useToast } from "../components/ui";
import { browserMeta, domainHue, domainOf } from "../lib/browsers";
import { useLibrary } from "../lib/library";
import { spring } from "../lib/motion";
import type { BNode, Source } from "../lib/types";
import "./library.css";

const norm = (s: string) => s.toLocaleLowerCase("pl").normalize("NFD").replace(/\p{M}/gu, "");
const dateFmt = new Intl.DateTimeFormat("pl-PL", { day: "numeric", month: "short", year: "numeric" });


export function LibraryView() {
  const { library, index, scan, scanning } = useLibrary();
  const [selected, setSelected] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const deferred = useDeferredValue(query);
  const searchRef = useRef<HTMLInputElement>(null);

  // Domyślnie zaznacz pasek zakładek pierwszej przeglądarki.
  useEffect(() => {
    if (!library || (selected && index.byId.has(selected))) return;
    const first = library.sources[0];
    const roots = first ? index.children.get(`root:${first.key}`) : undefined;
    setSelected(roots?.[0]?.id ?? null);
  }, [library, index, selected]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey && e.key.toLowerCase() === "f") { e.preventDefault(); searchRef.current?.focus(); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const searchIndex = useMemo(
    () => {
      if (!library) return [];
      // Szukamy też po folderach i przeglądarce – porządek ułożony w folderach pomaga potem znaleźć stronę.
      const browserOf = new Map(library.sources.map((s) => [s.key, s.browserName]));
      const pathOf = (n: { parentId: string | null }) => {
        const parts: string[] = [];
        for (let p = n.parentId ? index.byId.get(n.parentId) : undefined; p; p = p.parentId ? index.byId.get(p.parentId) : undefined) parts.push(p.title);
        return parts.join(" ");
      };
      return library.nodes.filter((n) => n.kind === "url").map((n) => ({ n, hay: norm(`${n.title} ${n.url ?? ""} ${pathOf(n)} ${browserOf.get(n.source) ?? ""}`) }));
    },
    [library, index],
  );

  const q = norm(deferred.trim());
  const searching = q.length > 0;
  const rows: BNode[] = useMemo(() => {
    if (searching) {
      const terms = q.split(/\s+/);
      return searchIndex.filter(({ hay }) => terms.every((t) => hay.includes(t))).map(({ n }) => n);
    }
    return selected ? index.children.get(selected) ?? [] : [];
  }, [searching, q, searchIndex, selected, index]);

  if (!library) {
    return (
      <Card className="soon">
        <div>
          <div className="soon__icon"><ScanSearch /></div>
          <h2 className="soon__title">Biblioteka jest pusta</h2>
          <p className="soon__desc">Zeskanuj przeglądarki, żeby zobaczyć tu wszystkie zakładki w jednym miejscu.</p>
          <div style={{ marginTop: 20 }}>
            <Button variant="accent" icon={<ScanSearch />} onClick={scan} disabled={scanning}>{scanning ? "Skanuję…" : "Skanuj przeglądarki"}</Button>
          </div>
        </div>
      </Card>
    );
  }

  const sourceByKey = new Map(library.sources.map((s) => [s.key, s]));
  const path = selected ? pathOf(selected, index.byId) : [];
  const currentSource = path[0] ? sourceByKey.get(path[0].source) : undefined;

  return (
    <div className="lib">
      <aside className="lib__tree">
        {library.sources.map((s) => (
          <SourceBranch key={s.key} source={s} selected={searching ? null : selected} onSelect={(id) => { setQuery(""); setSelected(id); }} />
        ))}
      </aside>

      <section className="lib__main">
        <div className="lib__toolbar">
          <div className="lib__search">
            <Search />
            <input
              ref={searchRef}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={`Szukaj w ${library.stats.bookmarks.toLocaleString("pl-PL")} zakładkach – po nazwie, adresie albo folderze…`}
              onKeyDown={(e) => e.key === "Escape" && setQuery("")}
            />
            <AnimatePresence>
              {query && (
                <motion.button className="lib__clear" onClick={() => setQuery("")} aria-label="Wyczyść" initial={{ scale: 0.5, opacity: 0 }} animate={{ scale: 1, opacity: 1 }} exit={{ scale: 0.5, opacity: 0 }} transition={spring.snappy}>
                  <X />
                </motion.button>
              )}
            </AnimatePresence>
            <span className="kbd">Ctrl F</span>
          </div>
        </div>

        <div className="lib__crumbs">
          {searching ? (
            <span><b>{rows.length.toLocaleString("pl-PL")}</b> wyników dla „{deferred.trim()}”</span>
          ) : (
            <>
              {currentSource && (
                <span className="crumb crumb--source">
                  <span className="tile tile--sm" style={{ background: browserMeta(currentSource.browser).color }}>{browserMeta(currentSource.browser).short}</span>
                  {currentSource.browserName}
                </span>
              )}
              {path.map((f, i) => (
                <span key={f.id} className="crumb-wrap">
                  <ChevronRight className="crumb-sep" />
                  <button className={`crumb ${i === path.length - 1 ? "crumb--current" : ""}`} onClick={() => setSelected(f.id)}>{f.title || "(bez nazwy)"}</button>
                </span>
              ))}
            </>
          )}
        </div>

        <BookmarkList
          key={searching ? "search" : selected ?? ""}
          rows={rows}
          showPath={searching}
          onOpenFolder={(id) => setSelected(id)}
          counts={index.counts}
          byId={index.byId}
          sources={sourceByKey}
        />
      </section>
    </div>
  );
}

function pathOf(id: string, byId: Map<string, BNode>): BNode[] {
  const out: BNode[] = [];
  let cur = byId.get(id);
  while (cur) {
    out.unshift(cur);
    cur = cur.parentId ? byId.get(cur.parentId) : undefined;
  }
  return out;
}

/* ---------------- Drzewo ---------------- */

function SourceBranch({ source, selected, onSelect }: { source: Source; selected: string | null; onSelect: (id: string) => void }) {
  const { index } = useLibrary();
  const [open, setOpen] = useState(true);
  const roots = index.children.get(`root:${source.key}`) ?? [];
  const m = browserMeta(source.browser);
  const total = roots.reduce((s, r) => s + (index.counts.get(r.id) ?? 0), 0);

  return (
    <div className="tree-source">
      <button className="tree-source__head" onClick={() => setOpen((o) => !o)} aria-expanded={open}>
        <motion.span animate={{ rotate: open ? 90 : 0 }} transition={spring.snappy} className="tree-chev"><ChevronRight /></motion.span>
        <span className="tile tile--sm" style={{ background: m.color }}>{m.short}</span>
        <span className="tree-source__name">
          {source.browserName}
          <span className="text-caption">{source.profileName}</span>
        </span>
        {source.error ? <Badge tone="danger">błąd</Badge> : <Badge>{total}</Badge>}
      </button>
      <Collapse open={open}>
        {roots.filter((r) => (index.counts.get(r.id) ?? 0) > 0 || r.root === "toolbar").map((r) => (
          <FolderItem key={r.id} node={r} depth={1} selected={selected} onSelect={onSelect} />
        ))}
      </Collapse>
    </div>
  );
}

function FolderItem({ node, depth, selected, onSelect }: { node: BNode; depth: number; selected: string | null; onSelect: (id: string) => void }) {
  const { index } = useLibrary();
  const sub = (index.children.get(node.id) ?? []).filter((c) => c.kind === "folder");
  const [open, setOpen] = useState(false);
  const isSel = selected === node.id;

  // Rozwiń drogę do zaznaczonego folderu.
  useEffect(() => {
    if (!selected || selected === node.id) return;
    let cur = index.byId.get(selected);
    while (cur?.parentId) {
      if (cur.parentId === node.id) { setOpen(true); break; }
      cur = index.byId.get(cur.parentId);
    }
  }, [selected, node.id, index]);

  return (
    <>
      <div className={`tree-item ${isSel ? "tree-item--sel" : ""}`} style={{ paddingLeft: 8 + depth * 14 }} onClick={() => onSelect(node.id)} role="treeitem" aria-selected={isSel}>
        {isSel && <motion.span layoutId="tree-sel" className="tree-item__bg" transition={spring.snappy} />}
        <span className="tree-chev" onClick={(e) => { e.stopPropagation(); setOpen((o) => !o); }} style={{ visibility: sub.length ? "visible" : "hidden" }}>
          <motion.span style={{ display: "flex" }} animate={{ rotate: open ? 90 : 0 }} transition={spring.snappy}><ChevronRight /></motion.span>
        </span>
        {isSel || open ? <FolderOpen className="tree-icon" /> : <Folder className="tree-icon" />}
        <span className="tree-item__label">{node.title || "(bez nazwy)"}</span>
        <span className="tree-item__count tabular">{index.counts.get(node.id) ?? 0}</span>
      </div>
      {sub.length > 0 && (
        <Collapse open={open}>
          {sub.map((c) => <FolderItem key={c.id} node={c} depth={depth + 1} selected={selected} onSelect={onSelect} />)}
        </Collapse>
      )}
    </>
  );
}

function Collapse({ open, children }: { open: boolean; children: React.ReactNode }) {
  return (
    <AnimatePresence initial={false}>
      {open && (
        <motion.div
          initial={{ height: 0, opacity: 0 }}
          animate={{ height: "auto", opacity: 1 }}
          exit={{ height: 0, opacity: 0 }}
          transition={{ height: spring.snappy, opacity: { duration: 0.12 } }}
          style={{ overflow: "hidden" }}
        >
          {children}
        </motion.div>
      )}
    </AnimatePresence>
  );
}

/* ---------------- Lista ---------------- */

function BookmarkList({ rows, showPath, onOpenFolder, counts, byId, sources }: {
  rows: BNode[];
  showPath: boolean;
  onOpenFolder: (id: string) => void;
  counts: Map<string, number>;
  byId: Map<string, BNode>;
  sources: Map<string, Source>;
}) {
  const parentRef = useRef<HTMLDivElement>(null);
  const v = useVirtualizer({ count: rows.length, getScrollElement: () => parentRef.current, estimateSize: () => 48, overscan: 14 });

  if (rows.length === 0) {
    return <div className="lib__empty">{showPath ? "Nic nie znaleziono." : "Ten folder jest pusty."}</div>;
  }

  return (
    <div ref={parentRef} className="lib__list">
      <div style={{ height: v.getTotalSize(), position: "relative" }}>
        {v.getVirtualItems().map((vi) => {
          const n = rows[vi.index];
          return (
            <div key={n.id} className="row-slot" style={{ transform: `translateY(${vi.start}px)`, height: vi.size }}>
              <Row node={n} showPath={showPath} count={counts.get(n.id)} onOpenFolder={onOpenFolder} byId={byId} source={sources.get(n.source)} animIndex={vi.index} />
            </div>
          );
        })}
      </div>
    </div>
  );
}

const Row = memo(function Row({ node, showPath, count, onOpenFolder, byId, source, animIndex }: {
  node: BNode; showPath: boolean; count?: number; onOpenFolder: (id: string) => void;
  byId: Map<string, BNode>; source?: Source; animIndex: number;
}) {
  const toast = useToast();
  const style = { animationDelay: `${Math.min(animIndex, 14) * 14}ms` };

  if (node.kind === "folder") {
    return (
      <div className="row row--folder" style={style} onClick={() => onOpenFolder(node.id)}>
        <span className="row__icon row__icon--folder"><Folder /></span>
        <span className="row__title">{node.title || "(bez nazwy)"}</span>
        <span className="row__meta tabular">{count ?? 0} zakładek</span>
        <ChevronRight className="row__chev" />
      </div>
    );
  }

  const domain = domainOf(node.url);
  const hue = domainHue(domain);
  const parentPath = showPath ? pathOf(node.parentId ?? "", byId).map((f) => f.title).join(" › ") : "";
  const m = source ? browserMeta(source.browser) : null;

  return (
    <div className="row" style={style} onDoubleClick={() => node.url && openExternal(node.url)} title={node.url ?? ""}>
      <span className="row__icon" style={{ background: `oklch(0.62 0.14 ${hue})` }}>{(domain[0] ?? "?").toUpperCase()}</span>
      <div className="row__text">
        <span className="row__title">{node.title || domain}</span>
        <span className="row__sub">
          {domain}
          {showPath && parentPath && <> · {parentPath}</>}
        </span>
      </div>
      {showPath && m && <span className="tile tile--sm" style={{ background: m.color }} title={source?.browserName}>{m.short}</span>}
      {node.dateAdded && <span className="row__meta">{dateFmt.format(node.dateAdded)}</span>}
      <span className="row__actions">
        <Button variant="subtle" iconOnly icon={<CopyIcon />} aria-label="Kopiuj adres" onClick={(e) => { e.stopPropagation(); navigator.clipboard.writeText(node.url ?? ""); toast.show({ text: "Skopiowano adres" }); }} />
        <Button variant="subtle" iconOnly icon={<ExternalLink />} aria-label="Otwórz" onClick={(e) => { e.stopPropagation(); node.url && openExternal(node.url); }} />
      </span>
    </div>
  );
});
