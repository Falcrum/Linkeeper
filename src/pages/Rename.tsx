import { useVirtualizer } from "@tanstack/react-virtual";
import { motion } from "motion/react";
import { ArrowRight, PenLine, Search } from "lucide-react";
import { useCallback, useDeferredValue, useMemo, useRef, useState } from "react";
import { AnalyzeCard } from "../components/ai/AnalyzeCard";
import { Button, Checkbox, Segmented, useToast } from "../components/ui";
import { domainHue, domainOf } from "../lib/browsers";
import { useLibrary } from "../lib/library";
import { spring } from "../lib/motion";
import { useRangeSelect } from "../lib/rangeSelect";
import type { RouteId } from "../lib/routes";
import { styledName, useSuggestions } from "../lib/suggestions";
import "./ai-pages.css";

type Style = "short" | "topic";
const STYLE_KEY = "linkeeper.nameStyle";
const num = new Intl.NumberFormat("pl-PL");
const plural = (n: number, one: string, few: string, many: string) =>
  n === 1 ? one : n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 10 || n % 100 >= 20) ? few : many;

interface Row {
  key: string;
  current: string;
  proposed: string;
  domain: string;
  category: string;
  browsers: number;
}

export function Rename({ onNavigate }: { onNavigate: (r: RouteId) => void }) {
  const { apply } = useLibrary();
  const s = useSuggestions();
  const toast = useToast();
  const [style, setStyleState] = useState<Style>(() => (localStorage.getItem(STYLE_KEY) as Style) || "short");
  const [edits, setEdits] = useState<Map<string, string>>(new Map());
  const [off, setOff] = useState<Set<string>>(new Set());
  const [query, setQuery] = useState("");
  const q = useDeferredValue(query.trim().toLowerCase());

  const setStyle = (v: Style) => {
    localStorage.setItem(STYLE_KEY, v);
    setStyleState(v);
    setEdits(new Map());
  };

  const rows = useMemo<Row[]>(() => {
    const out: Row[] = [];
    for (const n of s.unique) {
      const p = s.proposals.get(n.urlKey!);
      if (!p) continue;
      const proposed = edits.get(n.urlKey!) ?? styledName(p, style);
      const copies = s.copies.get(n.urlKey!) ?? [n];
      // Pokazujemy, gdy którakolwiek kopia ma inną nazwę.
      if (copies.every((c) => c.title === proposed) && !edits.has(n.urlKey!)) continue;
      out.push({
        key: n.urlKey!,
        current: n.title || n.url || "",
        proposed,
        domain: domainOf(n.url),
        category: p.category,
        browsers: new Set(copies.map((c) => c.source)).size,
      });
    }
    return q ? out.filter((r) => `${r.current} ${r.proposed} ${r.domain}`.toLowerCase().includes(q)) : out;
  }, [s.unique, s.proposals, s.copies, edits, style, q]);

  const selected = rows.filter((r) => !off.has(r.key) && r.proposed.trim());
  const order = useMemo(() => rows.map((r) => r.key), [rows]);
  const setMany = useCallback((keys: string[], on: boolean) =>
    setOff((prev) => {
      const n = new Set(prev);
      for (const k of keys) if (on) n.delete(k); else n.add(k);
      return n;
    }), []);
  const toggleRow = useRangeSelect(order, setMany);

  const applyNames = async () => {
    const changes = selected.flatMap((r) =>
      (s.copies.get(r.key) ?? []).filter((c) => c.title !== r.proposed.trim()).map((c) => ({ id: c.id, title: r.proposed.trim() })),
    );
    if (!changes.length) return;
    await apply(`Zmieniono nazwy ${num.format(changes.length)} ${plural(changes.length, "zakładki", "zakładek", "zakładek")}`, { type: "rename", changes });
    setEdits(new Map());
    setOff(new Set());
    toast.show({ text: `Nowe nazwy dla ${num.format(selected.length)} ${plural(selected.length, "strony", "stron", "stron")} – czekają na zapis` });
  };

  const parentRef = useRef<HTMLDivElement>(null);
  const v = useVirtualizer({ count: rows.length, getScrollElement: () => parentRef.current, estimateSize: () => 56, overscan: 12 });

  return (
    <div>
      <AnalyzeCard onSettings={() => onNavigate("settings")} />

      {s.proposals.size > 0 && (
        <>
          <div className="ai-toolbar">
            <Segmented<Style>
              ariaLabel="Styl nazw"
              value={style}
              onChange={setStyle}
              options={[
                { value: "short", label: "Krótka nazwa" },
                { value: "topic", label: "TEMAT | Nazwa" },
              ]}
            />
            <label className="ai-toolbar__search">
              <Search />
              <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Szukaj w propozycjach…" />
            </label>
            <Checkbox
              checked={rows.length > 0 && off.size === 0}
              onChange={(on) => setOff(on ? new Set() : new Set(rows.map((r) => r.key)))}
            >
              Wszystkie
            </Checkbox>
          </div>

          {rows.length === 0 ? (
            <div className="callout"><PenLine /><div>Wszystkie przeanalizowane zakładki mają już proponowane nazwy.</div></div>
          ) : (
            <div ref={parentRef} className="rn-list">
              <div style={{ height: v.getTotalSize(), position: "relative" }}>
                {v.getVirtualItems().map((vi) => {
                  const r = rows[vi.index]!;
                  const isOff = off.has(r.key);
                  return (
                    <div key={r.key} className={`rn-row ${isOff ? "rn-row--off" : ""}`} style={{ position: "absolute", top: 0, left: 0, right: 0, transform: `translateY(${vi.start}px)` }}>
                      <Checkbox
                        checked={!isOff}
                        onChange={(on, shift) => toggleRow(r.key, on, shift)}
                      >
                        {""}
                      </Checkbox>
                      <span className="rn-fav" style={{ background: `hsl(${domainHue(r.domain)} 55% 45%)` }}>{r.domain.slice(0, 1).toUpperCase()}</span>
                      <div className="rn-old">
                        <div className="rn-old__title" title={r.current}>{r.current}</div>
                        <div className="rn-old__meta">
                          {r.domain} · {r.category || "bez tematu"}
                          {r.browsers > 1 && ` · w ${r.browsers} przeglądarkach`}
                        </div>
                      </div>
                      <ArrowRight className="rn-arrow" />
                      <input
                        className="rn-new"
                        value={r.proposed}
                        aria-label={`Nowa nazwa dla ${r.current}`}
                        onChange={(e) => {
                          const val = e.target.value;
                          setEdits((prev) => new Map(prev).set(r.key, val));
                        }}
                      />
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          <motion.div className="ai-cta" layout transition={spring.snappy}>
            <span className="text-secondary">
              {num.format(selected.length)} z {num.format(rows.length)} {plural(rows.length, "propozycji", "propozycji", "propozycji")} · nazwy zmienią się we wszystkich przeglądarkach z tą stroną
            </span>
            <Button variant="accent" icon={<PenLine />} disabled={!selected.length} onClick={applyNames}>
              Zmień nazwy ({num.format(selected.length)})
            </Button>
          </motion.div>
        </>
      )}
    </div>
  );
}
