import { useVirtualizer } from "@tanstack/react-virtual";
import { motion } from "motion/react";
import { ArrowRight, FolderInput, FolderTree, RotateCcw, Search } from "lucide-react";
import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { AnalyzeCard } from "../components/ai/AnalyzeCard";
import { Button, Card, Checkbox, Segmented, useToast } from "../components/ui";
import { domainHue, domainOf } from "../lib/browsers";
import { plural } from "../lib/format";
import { useLibrary } from "../lib/library";
import { spring } from "../lib/motion";
import { NEW_PREFIX, organize } from "../lib/ops";
import { useRangeSelect } from "../lib/rangeSelect";
import type { RouteId } from "../lib/routes";
import { useSuggestions } from "../lib/suggestions";
import type { BNode } from "../lib/types";
import "./ai-pages.css";

const num = new Intl.NumberFormat("pl-PL");
const SOURCE_KEY = "linkeeper.organize.source";
const OTHER = "Inne";
const ROOTS = { toolbar: ["toolbar", "other", "unsorted", "menu"], other: ["other", "unsorted", "menu", "toolbar"] } as const;

const segs = (p: string) => p.split("/").map((x) => x.trim()).filter(Boolean);
const same = (a: string[], b: string[]) => a.length === b.length && a.every((x, i) => x.toLocaleLowerCase("pl-PL") === b[i]!.toLocaleLowerCase("pl-PL"));

type State = "move" | "same" | "keep" | "off";
interface Row {
  n: BNode;
  domain: string;
  /** Obecny folder do wyświetlenia (względem miejsca porządkowania albo pełna ścieżka, gdy strona leży poza nim). */
  currentLabel: string;
  category: string;
  proposed: string;
  overridden: boolean;
  state: State;
}

/**
 * Porządkowanie jednego profilu (całego albo wybranego folderu): każda strona osobno,
 * „obecny → nowy folder”, z możliwością poprawienia pojedynczej pozycji.
 */
export function Organize({ onNavigate }: { onNavigate: (r: RouteId) => void }) {
  const { library, index, apply } = useLibrary();
  const s = useSuggestions();
  const toast = useToast();

  const sources = useMemo(() => {
    const urls = new Map<string, number>();
    for (const n of library?.nodes ?? []) if (n.kind === "url") urls.set(n.source, (urls.get(n.source) ?? 0) + 1);
    return (library?.sources ?? []).filter((x) => urls.get(x.key)).map((x) => ({ ...x, urls: urls.get(x.key)! })).sort((a, b) => b.urls - a.urls);
  }, [library]);

  const [sourceKey, setSourceKey] = useState<string>(() => localStorage.getItem(SOURCE_KEY) ?? "");
  const source = sources.find((x) => x.key === sourceKey) ?? sources[0];
  const [folderId, setFolderId] = useState("");
  const [root, setRoot] = useState<"toolbar" | "other">("other");
  const [prune, setPrune] = useState(false);
  const [catNames, setCatNames] = useState<Map<string, string>>(new Map());
  const [catOff, setCatOff] = useState<Set<string>>(() => new Set([OTHER]));
  const [itemPath, setItemPath] = useState<Map<string, string>>(new Map());
  const [itemOff, setItemOff] = useState<Set<string>>(new Set());
  const [filterCat, setFilterCat] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const q = useDeferredValue(query.trim().toLocaleLowerCase("pl-PL"));

  const resetItems = () => {
    setItemPath(new Map());
    setItemOff(new Set());
    setFilterCat(null);
  };
  const pickSource = (key: string) => {
    localStorage.setItem(SOURCE_KEY, key);
    setSourceKey(key);
    setFolderId("");
    resetItems();
  };

  /** Tytuły folderów od `stop` (wyłącznie) do `id` (włącznie). */
  const pathTo = useCallback(
    (id: string | null, stop: string | null): string[] => {
      const out: string[] = [];
      for (let p = id ? index.byId.get(id) : undefined; p && p.id !== stop; p = p.parentId ? index.byId.get(p.parentId) : undefined) out.unshift(p.title);
      return out;
    },
    [index],
  );
  const isUnder = useCallback(
    (id: string | null, ancestor: string) => {
      for (let p = id; p; p = index.byId.get(p)?.parentId ?? null) if (p === ancestor) return true;
      return false;
    },
    [index],
  );

  // Foldery profilu do wyboru zakresu.
  const folders = useMemo(() => {
    if (!source || !library) return [];
    return library.nodes
      .filter((n) => n.source === source.key && n.kind === "folder" && (index.counts.get(n.id) ?? 0) > 0)
      .map((n) => ({ id: n.id, label: pathTo(n.id, null).join(" › "), count: index.counts.get(n.id) ?? 0 }))
      .sort((a, b) => a.label.localeCompare(b.label, "pl"));
  }, [library, source, index, pathTo]);

  // Miejsce porządkowania: wybrany folder albo folder główny profilu.
  const target = useMemo(() => {
    if (!source || !library) return null;
    const f = folderId ? index.byId.get(folderId) : undefined;
    if (f) return f;
    for (const r of ROOTS[root]) {
      const top = library.nodes.find((n) => n.source === source.key && !n.parentId && n.root === r);
      if (top) return top;
    }
    return null;
  }, [source, library, folderId, root, index]);

  // Zakładki w zakresie: cały profil albo poddrzewo wybranego folderu.
  const scope = useMemo(() => {
    if (!source || !library) return [];
    return library.nodes.filter((n) => n.kind === "url" && n.source === source.key && (!folderId || isUnder(n.parentId, folderId)));
  }, [library, source, folderId, isUnder]);

  // W wybranym folderze temat o tej samej nazwie co folder to on sam: „POGODA” + „Pogoda/Radary” → „Radary”.
  const catName = useCallback(
    (c: string) => {
      const named = catNames.get(c) ?? c;
      if (!folderId || !target) return named;
      const parts = segs(named);
      while (parts.length && parts[0]!.toLocaleLowerCase("pl-PL") === target.title.trim().toLocaleLowerCase("pl-PL")) parts.shift();
      return parts.join("/");
    },
    [catNames, folderId, target],
  );

  const rows = useMemo<Row[]>(() => {
    const out: Row[] = [];
    for (const n of scope) {
      const p = n.urlKey ? s.proposals.get(n.urlKey) : undefined;
      const category = p ? segs(p.category).join("/") || OTHER : "";
      const override = itemPath.get(n.id);
      const proposed = override ?? (category ? catName(category) : "");
      // Strona spoza miejsca porządkowania (np. w innym folderze głównym) zawsze zmienia folder.
      const under = !!target && isUnder(n.parentId, target.id);
      const current = under ? pathTo(n.parentId, target!.id) : null;
      let state: State;
      if (!proposed.trim()) state = "keep";
      else if (itemOff.has(n.id) || (override === undefined && catOff.has(category))) state = "off";
      else if (current && same(current, segs(proposed))) state = "same";
      else state = "move";
      out.push({ n, domain: domainOf(n.url), currentLabel: (current ?? pathTo(n.parentId, null)).join(" › "), category, proposed, overridden: override !== undefined, state });
    }
    // Kolejność zależy tylko od propozycji AI – wiersz nie ucieka spod kursora, gdy go poprawiasz.
    return out.sort((a, b) => Number(!a.category) - Number(!b.category) || a.category.localeCompare(b.category, "pl") || a.n.title.localeCompare(b.n.title, "pl"));
  }, [scope, s.proposals, itemPath, itemOff, catOff, catName, pathTo, isUnder, target]);

  const cats = useMemo(() => {
    const m = new Map<string, number>();
    for (const r of rows) if (r.category) m.set(r.category, (m.get(r.category) ?? 0) + 1);
    return [...m.entries()].sort((a, b) => b[1] - a[1]);
  }, [rows]);

  const visible = useMemo(() => {
    const terms = q.split(/\s+/).filter(Boolean);
    return rows.filter((r) => {
      if (filterCat && r.category !== filterCat) return false;
      if (!terms.length) return true;
      const hay = `${r.n.title} ${r.domain} ${r.currentLabel} ${r.proposed}`.toLocaleLowerCase("pl-PL");
      return terms.every((t) => hay.includes(t));
    });
  }, [rows, filterCat, q]);

  const moves = useMemo(() => rows.filter((r) => r.state === "move").map((r) => ({ id: r.n.id, path: segs(r.proposed) })), [rows]);

  // Pełna różnica przed zapisem: ile folderów powstanie, ile zostanie pustych.
  const diff = useMemo(() => {
    if (!library || !moves.length) return { created: 0, emptied: 0 };
    const base = folderId || null;
    const isNew = (n: BNode) => n.kind === "folder" && n.id.includes(`/${NEW_PREFIX}`);
    const kept = organize(library.nodes, root, moves, false, base);
    const pruned = organize(library.nodes, root, moves, true, base);
    return { created: Math.max(0, kept.filter(isNew).length - library.nodes.filter(isNew).length), emptied: kept.length - pruned.length };
  }, [library, moves, root, folderId]);

  const setCatMany = useCallback((keys: string[], on: boolean) =>
    setCatOff((prev) => {
      const n = new Set(prev);
      for (const k of keys) if (on) n.delete(k); else n.add(k);
      return n;
    }), []);
  const catOrder = useMemo(() => cats.map(([c]) => c), [cats]);
  const toggleCat = useRangeSelect(catOrder, setCatMany);

  const visibleIds = useMemo(() => visible.map((r) => r.n.id), [visible]);
  const setItemMany = useCallback((ids: string[], on: boolean) => {
    const byId = new Map(rows.map((r) => [r.n.id, r]));
    setItemOff((prev) => {
      const n = new Set(prev);
      for (const id of ids) if (on) n.delete(id); else n.add(id);
      return n;
    });
    // Włączenie strony z wyłączonego tematu: przypinamy jej folder, żeby nie zależała od tematu.
    if (on)
      setItemPath((prev) => {
        const n = new Map(prev);
        for (const id of ids) {
          const r = byId.get(id);
          if (r && !n.has(id) && r.category && catOff.has(r.category)) n.set(id, catName(r.category));
        }
        return n;
      });
  }, [rows, catOff, catName]);
  const toggleItem = useRangeSelect(visibleIds, setItemMany);

  useEffect(() => {
    setFilterCat((c) => (c && cats.some(([k]) => k === c) ? c : null));
  }, [cats]);

  const parentRef = useRef<HTMLDivElement>(null);
  const v = useVirtualizer({ count: visible.length, getScrollElement: () => parentRef.current, estimateSize: () => 52, overscan: 12 });

  const datalist = useMemo(() => [...new Set(cats.map(([c]) => catName(c)))], [cats, catName]);

  if (!library || !source) return <AnalyzeCard onSettings={() => onNavigate("settings")} />;

  const profileLabel = `${source.browserName} – ${source.profileName}`;
  const where = folderId ? `${profileLabel} › ${index.byId.get(folderId)?.title ?? ""}` : profileLabel;
  const folderCount = new Set(moves.map((m) => m.path.join("/").toLocaleLowerCase("pl-PL"))).size;
  const hasProposals = rows.some((r) => r.category);

  const run = async () => {
    if (!moves.length) return;
    await apply(`Uporządkowano ${num.format(moves.length)} ${plural(moves.length, "zakładkę", "zakładki", "zakładek")} · ${where}`, {
      type: "organize",
      root,
      moves,
      pruneEmpty: prune && diff.emptied > 0,
      base: folderId || null,
    });
    // Poprawki zostają – po przeniesieniu te strony pokażą „już tu jest”, a nie wrócą do propozycji AI.
    toast.show({ text: "Nowy układ czeka na zapis do przeglądarki – Ctrl+Z cofa" });
  };

  return (
    <div>
      <Card className="org-scope">
        <label className="org-scope__field">
          <span className="org-side__label">Profil</span>
          <select className="select" value={source.key} onChange={(e) => pickSource(e.target.value)}>
            {sources.map((x) => (
              <option key={x.key} value={x.key}>{x.browserName} – {x.profileName} ({num.format(x.urls)})</option>
            ))}
          </select>
        </label>
        <label className="org-scope__field org-scope__field--wide">
          <span className="org-side__label">Co porządkować</span>
          <select className="select" value={folderId} onChange={(e) => { setFolderId(e.target.value); resetItems(); }}>
            <option value="">Cały profil ({num.format(source.urls)})</option>
            {folders.map((f) => <option key={f.id} value={f.id}>{f.label} ({num.format(f.count)})</option>)}
          </select>
        </label>
        {!folderId && (
          <div className="org-scope__field">
            <span className="org-side__label">Foldery tematyczne w</span>
            <Segmented<"toolbar" | "other">
              ariaLabel="Folder główny"
              value={root}
              onChange={setRoot}
              options={[{ value: "other", label: "Inne zakładki" }, { value: "toolbar", label: "Pasek zakładek" }]}
            />
          </div>
        )}
      </Card>

      <AnalyzeCard onSettings={() => onNavigate("settings")} scope={scope} scopeLabel={folderId ? index.byId.get(folderId)?.title : profileLabel} />

      {hasProposals && (
        <div className="org-grid">
          <Card className="org-tree">
            <button className={`org-cat__all ${filterCat === null ? "is-on" : ""}`} onClick={() => setFilterCat(null)}>
              <span>Wszystkie strony</span> <span className="text-caption tabular">{num.format(rows.length)}</span>
            </button>
            {cats.map(([c, count]) => (
              <div key={c} className={`org-cat__head org-cat ${catOff.has(c) ? "org-cat--off" : ""} ${filterCat === c ? "is-on" : ""}`}>
                <Checkbox checked={!catOff.has(c)} onChange={(on, shift) => toggleCat(c, on, shift)}>{""}</Checkbox>
                <FolderTree className="org-cat__icon" />
                <input
                  className="org-cat__name"
                  value={catNames.get(c) ?? c}
                  aria-label={`Nazwa folderu ${c}`}
                  onFocus={() => setFilterCat(c)}
                  onChange={(e) => {
                    const val = e.target.value;
                    setCatNames((prev) => new Map(prev).set(c, val));
                  }}
                />
                <button className="org-cat__count text-caption tabular" onClick={() => setFilterCat(filterCat === c ? null : c)} aria-label={`Pokaż tylko ${c}`}>
                  {num.format(count)}
                </button>
              </div>
            ))}
            <div className="text-caption org-tree__hint">Kliknij temat, żeby zobaczyć jego strony. Nazwę folderu zmieniasz w miejscu, „/” tworzy podfolder.</div>
          </Card>

          <div className="org-main">
            <div className="ai-toolbar" style={{ marginTop: 0 }}>
              <label className="ai-toolbar__search">
                <Search />
                <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Szukaj po nazwie, adresie albo folderze…" />
              </label>
              <span className="text-caption tabular">{num.format(visible.length)} z {num.format(rows.length)}</span>
            </div>
            <div className="org-table__head">
              <span />
              <span>Zakładka</span>
              <span>Obecny folder</span>
              <span />
              <span>Nowy folder</span>
            </div>
            <div ref={parentRef} className="rn-list org-table">
              <div style={{ height: v.getTotalSize(), position: "relative" }}>
                {v.getVirtualItems().map((vi) => {
                  const r = visible[vi.index]!;
                  return (
                    <div key={r.n.id} className={`org-row org-row--${r.state}`} style={{ position: "absolute", top: 0, left: 0, right: 0, transform: `translateY(${vi.start}px)` }}>
                      <Checkbox checked={r.state === "move" || r.state === "same"} onChange={(val, shift) => toggleItem(r.n.id, val, shift)}>{""}</Checkbox>
                      <div className="org-row__page">
                        <span className="rn-fav" style={{ background: `hsl(${domainHue(r.domain)} 55% 45%)` }}>{r.domain.slice(0, 1).toUpperCase()}</span>
                        <div className="rn-old">
                          <div className="org-row__title" title={r.n.url ?? ""}>{r.n.title || r.n.url}</div>
                          <div className="rn-old__meta">{r.domain}{r.category ? "" : " · bez propozycji AI"}</div>
                        </div>
                      </div>
                      <div className="org-row__cur" title={r.currentLabel}>{r.currentLabel || <span className="text-caption">(bezpośrednio)</span>}</div>
                      <ArrowRight className="rn-arrow" />
                      <div className="org-row__new">
                        <input
                          className="rn-new"
                          list="org-cats"
                          value={r.proposed}
                          placeholder="zostaw na miejscu"
                          aria-label={`Nowy folder dla ${r.n.title}`}
                          onChange={(e) => {
                            const val = e.target.value;
                            setItemPath((prev) => new Map(prev).set(r.n.id, val));
                          }}
                        />
                        {r.overridden && (
                          <button
                            className="org-row__reset"
                            title="Przywróć propozycję AI"
                            aria-label="Przywróć propozycję AI"
                            onClick={() => setItemPath((prev) => { const n = new Map(prev); n.delete(r.n.id); return n; })}
                          >
                            <RotateCcw />
                          </button>
                        )}
                        {r.state === "same" && <span className="org-row__tag">już tu jest</span>}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
            <datalist id="org-cats">{datalist.map((c) => <option key={c} value={c} />)}</datalist>
          </div>
        </div>
      )}

      {hasProposals && (
        <motion.div className="ai-cta org-cta" layout transition={spring.snappy}>
          <div className="org-cta__text">
            <div>
              <b>{num.format(moves.length)}</b> {plural(moves.length, "zakładka zmieni", "zakładki zmienią", "zakładek zmieni")} folder
              {moves.length > 0 && (
                <> do {folderCount} {plural(folderCount, "folderu", "folderów", "folderów")}{diff.created > 0 && ` · utworzę ${diff.created} ${plural(diff.created, "nowy folder", "nowe foldery", "nowych folderów")}`}</>
              )}
              {" "}· tylko w: {where}
            </div>
            {diff.emptied > 0 && (
              <Checkbox checked={prune} onChange={setPrune}>
                Usuń też {diff.emptied} {plural(diff.emptied, "folder, który zostanie pusty", "foldery, które zostaną puste", "folderów, które zostaną puste")}
              </Checkbox>
            )}
          </div>
          <Button variant="accent" icon={<FolderInput />} disabled={!moves.length} onClick={run}>
            Przenieś ({num.format(moves.length)})
          </Button>
        </motion.div>
      )}
    </div>
  );
}
