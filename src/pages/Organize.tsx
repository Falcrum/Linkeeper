import { AnimatePresence, motion } from "motion/react";
import { ChevronRight, FolderInput, FolderTree, Info } from "lucide-react";
import { useCallback, useMemo, useState } from "react";
import { AnalyzeCard } from "../components/ai/AnalyzeCard";
import { Button, Card, Checkbox, Segmented, useToast } from "../components/ui";
import { domainHue, domainOf } from "../lib/browsers";
import { useLibrary } from "../lib/library";
import { spring } from "../lib/motion";
import { useRangeSelect } from "../lib/rangeSelect";
import type { RouteId } from "../lib/routes";
import { useSuggestions } from "../lib/suggestions";
import "./ai-pages.css";

const num = new Intl.NumberFormat("pl-PL");
const plural = (n: number, one: string, few: string, many: string) =>
  n === 1 ? one : n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 10 || n % 100 >= 20) ? few : many;
const SHOW = 40;

interface Leaf {
  key: string;
  name: string;
  domain: string;
}
interface Cat {
  path: string;
  title: string;
  items: Leaf[];
  subs: Cat[];
}

/** Drzewo tematów z propozycji AI: „Pogoda/Radary” → Pogoda › Radary. */
function buildTree(entries: { key: string; category: string; name: string; domain: string }[]): Cat[] {
  const top = new Map<string, Cat>();
  for (const e of entries) {
    const [t = "Inne", ...rest] = e.category.split("/").map((x) => x.trim()).filter(Boolean);
    let c = top.get(t);
    if (!c) top.set(t, (c = { path: t, title: t, items: [], subs: [] }));
    if (rest.length) {
      const sp = `${t}/${rest.join("/")}`;
      let sub = c.subs.find((x) => x.path === sp);
      if (!sub) c.subs.push((sub = { path: sp, title: rest.join(" / "), items: [], subs: [] }));
      sub.items.push(e);
    } else c.items.push(e);
  }
  const size = (c: Cat): number => c.items.length + c.subs.reduce((a, s) => a + s.items.length, 0);
  const cats = [...top.values()];
  for (const c of cats) c.subs.sort((a, b) => b.items.length - a.items.length);
  return cats.sort((a, b) => size(b) - size(a));
}

export function Organize({ onNavigate }: { onNavigate: (r: RouteId) => void }) {
  const { apply } = useLibrary();
  const s = useSuggestions();
  const toast = useToast();
  const [root, setRoot] = useState<"toolbar" | "other">("toolbar");
  const [prune, setPrune] = useState(true);
  const [names, setNames] = useState<Map<string, string>>(new Map());
  // „Inne” to strony bez wyraźnego tematu – domyślnie zostają na miejscu.
  const [off, setOff] = useState<Set<string>>(() => new Set(["Inne"]));
  const [open, setOpen] = useState<Set<string>>(new Set());

  const tree = useMemo(() => {
    const entries = s.unique
      .filter((n) => s.proposals.has(n.urlKey!))
      .map((n) => {
        const p = s.proposals.get(n.urlKey!)!;
        return { key: n.urlKey!, category: p.category || "Inne", name: p.name, domain: domainOf(n.url) };
      });
    return buildTree(entries);
  }, [s.unique, s.proposals]);

  const nameOf = (c: Cat) => names.get(c.path) ?? c.title;
  const isOff = (path: string) => off.has(path) || off.has(path.split("/")[0]!);

  // Docelowa ścieżka dla każdej strony.
  const plan = useMemo(() => {
    const out: { key: string; path: string[] }[] = [];
    for (const c of tree) {
      if (isOff(c.path)) continue;
      const top = nameOf(c).trim();
      for (const it of c.items) out.push({ key: it.key, path: [top] });
      for (const sub of c.subs) {
        if (isOff(sub.path)) continue;
        const subName = nameOf(sub).trim();
        for (const it of sub.items) out.push({ key: it.key, path: [top, ...subName.split("/").map((x) => x.trim()).filter(Boolean)] });
      }
    }
    return out.filter((p) => p.path.every(Boolean));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tree, names, off]);

  const moves = useMemo(() => plan.flatMap((p) => (s.copies.get(p.key) ?? []).map((c) => ({ id: c.id, path: p.path }))), [plan, s.copies]);
  const folderCount = useMemo(() => new Set(plan.map((p) => p.path.join("/"))).size, [plan]);
  const browsers = useMemo(() => new Set(moves.map((m) => m.id.split("/")[0])).size, [moves]);

  const order = useMemo(() => tree.flatMap((c) => [c.path, ...c.subs.map((x) => x.path)]), [tree]);
  const setMany = useCallback((paths: string[], on: boolean) =>
    setOff((prev) => {
      const n = new Set(prev);
      for (const p of paths) if (on) n.delete(p); else n.add(p);
      return n;
    }), []);
  const toggleOff = useRangeSelect(order, setMany);
  const toggleOpen = (path: string) =>
    setOpen((prev) => {
      const n = new Set(prev);
      if (n.has(path)) n.delete(path);
      else n.add(path);
      return n;
    });

  const run = async () => {
    if (!moves.length) return;
    await apply(`Uporządkowano ${num.format(moves.length)} ${plural(moves.length, "zakładkę", "zakładki", "zakładek")} w ${folderCount} ${plural(folderCount, "folderze", "folderach", "folderach")}`, {
      type: "organize",
      root,
      moves,
      pruneEmpty: prune,
    });
    toast.show({ text: "Nowy układ folderów czeka na zapis do przeglądarek" });
  };

  const renderItems = (items: Leaf[], path: string) => (
    <AnimatePresence initial={false}>
      {open.has(path) && items.length > 0 && (
        <motion.div className="org-items" initial={{ height: 0, opacity: 0 }} animate={{ height: "auto", opacity: 1 }} exit={{ height: 0, opacity: 0 }} transition={spring.gentle}>
          {items.slice(0, SHOW).map((it) => (
            <div key={it.key} className="org-item">
              <span className="rn-fav" style={{ background: `hsl(${domainHue(it.domain)} 55% 45%)` }}>{it.domain.slice(0, 1).toUpperCase()}</span>
              <span>{it.name}</span>
              <span className="text-caption">· {it.domain}</span>
            </div>
          ))}
          {items.length > SHOW && <div className="org-item">i jeszcze {num.format(items.length - SHOW)}…</div>}
        </motion.div>
      )}
    </AnimatePresence>
  );

  const head = (c: Cat, count: number, sub: boolean) => (
    <div className="org-cat__head">
      <button className="org-cat__toggle" onClick={() => toggleOpen(c.path)} aria-label={open.has(c.path) ? "Zwiń" : "Rozwiń"} aria-expanded={open.has(c.path)}>
        <motion.span animate={{ rotate: open.has(c.path) ? 90 : 0 }} transition={spring.snappy} style={{ display: "flex" }}><ChevronRight /></motion.span>
      </button>
      <Checkbox checked={!isOff(c.path)} onChange={(on, shift) => toggleOff(c.path, on, shift)}>{""}</Checkbox>
      <FolderTree className="org-cat__icon" style={sub ? { opacity: 0.7 } : undefined} />
      <input
        className="org-cat__name"
        value={nameOf(c)}
        aria-label={`Nazwa folderu ${c.title}`}
        onChange={(e) => {
          const val = e.target.value;
          setNames((prev) => new Map(prev).set(c.path, val));
        }}
      />
      <span className="text-caption tabular">{num.format(count)}</span>
    </div>
  );

  return (
    <div>
      <AnalyzeCard onSettings={() => onNavigate("settings")} />

      {tree.length > 0 && (
        <div className="org-grid">
          <Card className="org-tree">
            {tree.map((c) => {
              const count = c.items.length + c.subs.reduce((a, x) => a + x.items.length, 0);
              return (
                <div key={c.path} className={`org-cat ${isOff(c.path) ? "org-cat--off" : ""}`}>
                  {head(c, count, false)}
                  {renderItems(c.items, c.path)}
                  {c.subs.map((sub) => (
                    <div key={sub.path} className={`org-cat org-cat--sub ${isOff(sub.path) ? "org-cat--off" : ""}`}>
                      {head(sub, sub.items.length, true)}
                      {renderItems(sub.items, sub.path)}
                    </div>
                  ))}
                </div>
              );
            })}
          </Card>

          <Card className="org-side">
            <div>
              <div className="org-side__label">Gdzie utworzyć foldery</div>
              <Segmented<"toolbar" | "other">
                ariaLabel="Folder główny"
                value={root}
                onChange={setRoot}
                options={[
                  { value: "toolbar", label: "Pasek zakładek" },
                  { value: "other", label: "Inne zakładki" },
                ]}
              />
            </div>
            <Checkbox checked={prune} onChange={setPrune}>Usuń foldery, które zostaną puste</Checkbox>
            <div className="callout"><Info /><div>
              Przeniosę {num.format(moves.length)} {plural(moves.length, "zakładkę", "zakładki", "zakładek")} do {folderCount} {plural(folderCount, "folderu", "folderów", "folderów")}
              {browsers > 1 && ` w ${browsers} profilach przeglądarek`}. Istniejące foldery o tej samej nazwie zostaną użyte ponownie. Zakładki bez propozycji zostają na miejscu.
            </div></div>
            <Button variant="accent" icon={<FolderInput />} disabled={!moves.length} onClick={run}>Zastosuj układ</Button>
            <div className="text-caption">Nazwy folderów możesz poprawić, klikając w nie. Zmianę cofniesz Ctrl+Z – do przeglądarek trafi dopiero przy synchronizacji.</div>
          </Card>
        </div>
      )}
    </div>
  );
}
