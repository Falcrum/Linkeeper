import { AnimatePresence, motion } from "motion/react";
import {
  Archive, ArrowRight, Check, CircleSlash, ExternalLink, Link2Off, MoveRight, RefreshCw, ScanSearch, ShieldQuestion, Square, Trash2, X,
} from "lucide-react";
import { useCallback, useMemo, useState } from "react";
import { Badge, Button, Card, Checkbox, Dialog, Progress, useToast } from "../components/ui";
import { openExternal } from "../lib/ai";
import { browserMeta, domainHue, domainOf } from "../lib/browsers";
import { useLibrary } from "../lib/library";
import { useLinkCheck } from "../lib/linkcheck";
import { spring } from "../lib/motion";
import { useRangeSelect } from "../lib/rangeSelect";
import type { BNode, CheckResult, LinkStatus } from "../lib/types";
import "./deadlinks.css";

type Tab = "dead" | "redirect" | "unsure";
const PAGE = 50;
const num = new Intl.NumberFormat("pl-PL");
const ago = (t: number) => {
  const d = Math.round((Date.now() - t) / 86400000);
  return d <= 0 ? "dziś" : d === 1 ? "wczoraj" : `${d} dni temu`;
};
const inTab = (s: LinkStatus, t: Tab) => (t === "unsure" ? s === "unsure" || s === "blocked" : s === t);

interface Row {
  key: string;
  result: CheckResult;
  nodes: BNode[];
}

export function DeadLinks() {
  const { library, apply, undo, scan, scanning } = useLibrary();
  const { results, checking, progress, counts, unchecked, error, check, cancel } = useLinkCheck();
  const toast = useToast();
  const [tab, setTab] = useState<Tab>("dead");
  const [limit, setLimit] = useState(PAGE);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [confirm, setConfirm] = useState<null | { kind: "remove" | "update"; keys: string[] }>(null);

  const byKey = useMemo(() => {
    const m = new Map<string, BNode[]>();
    for (const n of library?.nodes ?? []) {
      if (n.kind !== "url" || !n.urlKey) continue;
      const arr = m.get(n.urlKey);
      if (arr) arr.push(n);
      else m.set(n.urlKey, [n]);
    }
    return m;
  }, [library]);
  const sources = useMemo(() => new Map(library?.sources.map((s) => [s.key, s]) ?? []), [library]);

  const rows = useMemo<Row[]>(() => {
    const out: Row[] = [];
    for (const [key, result] of results) if (inTab(result.status, tab)) out.push({ key, result, nodes: byKey.get(key) ?? [] });
    return out.sort((a, b) => b.nodes.length - a.nodes.length || domainOf(a.result.url).localeCompare(domainOf(b.result.url)));
  }, [results, byKey, tab]);
  const order = useMemo(() => rows.slice(0, limit).map((r) => r.key), [rows, limit]);
  const setMany = useCallback((keys: string[], on: boolean) => setSelected((cur) => {
    const n = new Set(cur);
    for (const k of keys) if (on) n.add(k); else n.delete(k);
    return n;
  }), []);
  const toggleRange = useRangeSelect(order, setMany);

  if (!library) {
    return (
      <Card className="soon">
        <div>
          <div className="soon__icon"><ScanSearch /></div>
          <h2 className="soon__title">Najpierw zeskanuj przeglądarki</h2>
          <p className="soon__desc">Potem sprawdzę, które zapisane strony jeszcze działają.</p>
          <div style={{ marginTop: 20 }}><Button variant="accent" icon={<ScanSearch />} onClick={scan} disabled={scanning}>{scanning ? "Skanuję…" : "Skanuj przeglądarki"}</Button></div>
        </div>
      </Card>
    );
  }

  const total = byKey.size;
  const checked = results.size;
  const visibleKeys = new Set(rows.map((r) => r.key));
  const sel = [...selected].filter((k) => visibleKeys.has(k));

  const switchTab = (t: Tab) => { setTab(t); setLimit(PAGE); setSelected(new Set()); };
  const toggle = (k: string, on: boolean, shift: boolean) => toggleRange(k, on, shift);
  const undoToast = (text: string) => toast.show({ text, actionLabel: "Cofnij", onAction: async () => { const l = await undo(); if (l) toast.show({ text: `Cofnięto: ${l}` }); } });

  const removeKeys = async (keys: string[]) => {
    const ids = keys.flatMap((k) => byKey.get(k)?.map((n) => n.id) ?? []);
    if (!ids.length) return;
    await apply(keys.length === 1 ? `Usunięto martwy link ${domainOf(results.get(keys[0])?.url ?? null)}` : `Usunięto ${keys.length} martwych linków`, { type: "remove", ids });
    setSelected(new Set());
    undoToast(`Usunięto ${num.format(ids.length)} ${ids.length === 1 ? "zakładkę" : "zakładek"}`);
  };

  const updateKeys = async (keys: string[]) => {
    const changes = keys.flatMap((k) => {
      const to = results.get(k)?.finalUrl;
      return to ? (byKey.get(k) ?? []).map((n) => ({ id: n.id, url: to })) : [];
    });
    if (!changes.length) return;
    await apply(keys.length === 1 ? `Zaktualizowano adres ${domainOf(results.get(keys[0])?.url ?? null)}` : `Zaktualizowano ${keys.length} adresów`, { type: "setUrl", changes });
    setSelected(new Set());
    undoToast(`Zaktualizowano ${num.format(changes.length)} ${changes.length === 1 ? "zakładkę" : "zakładek"}`);
  };

  const tabs: { id: Tab; label: string; value: number; hint: string; icon: typeof Link2Off; color: string }[] = [
    { id: "dead", label: "Martwe", value: counts.dead, hint: "nie istnieją – do usunięcia", icon: Link2Off, color: "var(--danger)" },
    { id: "redirect", label: "Przeniesione", value: counts.redirect, hint: "działają pod nowym adresem", icon: MoveRight, color: "var(--accent)" },
    { id: "unsure", label: "Do sprawdzenia", value: counts.unsure + counts.blocked, hint: "chwilowe błędy, logowanie", icon: ShieldQuestion, color: "var(--warning)" },
  ];

  return (
    <div>
      {/* Pasek stanu: przycisk sprawdzania albo postęp */}
      <Card className="lc-hero">
        <AnimatePresence mode="wait" initial={false}>
          {checking ? (
            <motion.div key="run" className="lc-hero__row" initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -6 }} transition={spring.gentle}>
              <span className="lc-hero__icon lc-hero__icon--spin"><RefreshCw /></span>
              <div className="lc-hero__text">
                <div className="lc-hero__title tabular">
                  Sprawdzam {progress?.total ? <>{num.format(progress.done)} / {num.format(progress.total)}</> : "…"}
                </div>
                <Progress value={progress?.total ? progress.done / progress.total : 0} />
              </div>
              <Button icon={<Square />} onClick={cancel}>Zatrzymaj</Button>
            </motion.div>
          ) : (
            <motion.div key="idle" className="lc-hero__row" initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -6 }} transition={spring.gentle}>
              <span className="lc-hero__icon"><Link2Off /></span>
              <div className="lc-hero__text">
                <div className="lc-hero__title">
                  {checked === 0 ? `${num.format(total)} unikalnych adresów do sprawdzenia` : `Sprawdzono ${num.format(checked)} z ${num.format(total)} adresów`}
                </div>
                <div className="text-secondary lc-hero__desc">
                  {checked === 0
                    ? "Linkeeper odwiedzi każdą stronę tylko po to, żeby sprawdzić, czy odpowiada – niczego nie pobiera ani nie zmienia. Kilka minut przy dużych bibliotekach."
                    : unchecked > 0
                      ? `${num.format(unchecked)} nowych adresów czeka na sprawdzenie. Wyniki są ważne przez tydzień.`
                      : "Wszystkie adresy sprawdzone. Wyniki są ważne przez tydzień."}
                </div>
              </div>
              {checked > 0 && <Button variant="subtle" icon={<RefreshCw />} onClick={() => check({ force: true })}>Sprawdź wszystko od nowa</Button>}
              <Button variant="accent" icon={<ScanSearch />} disabled={checked > 0 && unchecked === 0} onClick={() => check()}>
                {checked === 0 ? "Sprawdź linki" : `Sprawdź nowe (${num.format(unchecked)})`}
              </Button>
            </motion.div>
          )}
        </AnimatePresence>
        {error && <div className="callout callout--danger" style={{ marginTop: 12 }}><X /><div>{error}</div></div>}
      </Card>

      {(checked > 0 || checking) && (
        <>
          <div className="dup-tabs" role="tablist">
            {tabs.map((t) => (
              <button key={t.id} role="tab" aria-selected={tab === t.id} className="dup-tab" onClick={() => switchTab(t.id)}>
                {tab === t.id && <motion.span layoutId="lc-tab" className="dup-tab__bg" transition={spring.snappy} />}
                <span className="stat__icon" style={{ background: `color-mix(in oklab, ${t.color} 16%, transparent)`, color: t.color }}><t.icon /></span>
                <span className="dup-tab__text">
                  <span className="dup-tab__label">{t.label}</span>
                  <motion.span key={t.value} className="dup-tab__value tabular" initial={{ y: -6, opacity: 0 }} animate={{ y: 0, opacity: 1 }} transition={spring.bouncy}>{num.format(t.value)}</motion.span>
                  <span className="dup-tab__hint">{t.hint}</span>
                </span>
              </button>
            ))}
          </div>

          <div className="dup-bar">
            {rows.length > 0 && (
              <Checkbox checked={sel.length > 0 && sel.length === rows.length} onChange={(on) => setSelected(on ? new Set(rows.map((r) => r.key)) : new Set())}>
                <span className="text-secondary">{sel.length ? `Zaznaczono ${num.format(sel.length)}` : "Zaznacz wszystkie"}</span>
                {!sel.length && <span className="text-caption" style={{ marginLeft: 8 }}>· Shift+klik zaznacza zakres</span>}
              </Checkbox>
            )}
            <div style={{ flex: 1 }} className="text-secondary">
              {tab === "unsure" && "Te strony mogły mieć chwilową awarię albo wymagają logowania. Sprawdź je ponownie za jakiś czas, zanim cokolwiek usuniesz."}
            </div>
            {sel.length > 0 && (
              <>
                <Button icon={<RefreshCw />} disabled={checking} onClick={() => check({ only: sel })}>Sprawdź ponownie</Button>
                {tab === "redirect"
                  ? <Button variant="accent" icon={<ArrowRight />} onClick={() => setConfirm({ kind: "update", keys: sel })}>Zaktualizuj adresy ({num.format(sel.length)})</Button>
                  : <Button variant="accent" icon={<Trash2 />} onClick={() => setConfirm({ kind: "remove", keys: sel })}>Usuń ({num.format(sel.length)})</Button>}
              </>
            )}
          </div>

          {rows.length === 0 && !checking && (
            <Card className="soon">
              <div>
                <motion.div className="soon__icon" initial={{ scale: 0.6 }} animate={{ scale: 1 }} transition={spring.bouncy}><Check /></motion.div>
                <h2 className="soon__title">{tab === "dead" ? "Brak martwych linków" : tab === "redirect" ? "Nic się nie przeniosło" : "Nic do sprawdzenia"}</h2>
                <p className="soon__desc">{checked < total ? "Na razie – nie wszystkie adresy są jeszcze sprawdzone." : "Wszystko w porządku."}</p>
              </div>
            </Card>
          )}

          <Card className="lc-list" style={{ display: rows.length ? undefined : "none" }}>
            <AnimatePresence initial={false}>
              {rows.slice(0, limit).map((r) => (
                <LinkRow
                  key={r.key}
                  row={r}
                  tab={tab}
                  selected={selected.has(r.key)}
                  onSelect={(on, shift) => toggle(r.key, on, shift)}
                  sourceName={(k) => sources.get(k)}
                  onRemove={() => removeKeys([r.key])}
                  onUpdate={() => updateKeys([r.key])}
                  onRecheck={() => check({ only: [r.key] })}
                  busy={checking}
                />
              ))}
            </AnimatePresence>
          </Card>
          {rows.length > limit && (
            <div style={{ display: "flex", justifyContent: "center", marginTop: 16 }}>
              <Button onClick={() => setLimit((l) => l + PAGE)}>Pokaż więcej ({num.format(rows.length - limit)})</Button>
            </div>
          )}
        </>
      )}

      <Dialog
        open={!!confirm}
        onClose={() => setConfirm(null)}
        title={confirm?.kind === "update" ? "Zaktualizować adresy?" : "Usunąć zaznaczone linki?"}
        footer={
          <>
            <Button onClick={() => setConfirm(null)}>Anuluj</Button>
            <Button
              variant="accent"
              icon={confirm?.kind === "update" ? <ArrowRight /> : <Trash2 />}
              onClick={async () => { const c = confirm!; setConfirm(null); if (c.kind === "update") await updateKeys(c.keys); else await removeKeys(c.keys); }}
            >
              {confirm?.kind === "update" ? "Zaktualizuj" : "Usuń"}
            </Button>
          </>
        }
      >
        {confirm && (
          <p className="text-secondary">
            {confirm.kind === "update"
              ? `Zakładki dla ${num.format(confirm.keys.length)} stron dostaną nowe adresy, pod które przekierowują.`
              : `Usunę ${num.format(confirm.keys.reduce((s, k) => s + (byKey.get(k)?.length ?? 0), 0))} zakładek (${num.format(confirm.keys.length)} adresów) ze wszystkich przeglądarek.`}
          </p>
        )}
        <div className="callout callout--info"><Check /><div>Zmiana trafia na razie tylko do biblioteki Linkeepera i da się ją cofnąć (Ctrl+Z). Przeglądarki zmienią się przy synchronizacji, po automatycznej kopii zapasowej.</div></div>
      </Dialog>
    </div>
  );
}

function LinkRow({ row, tab, selected, onSelect, sourceName, onRemove, onUpdate, onRecheck, busy }: {
  row: Row;
  tab: Tab;
  selected: boolean;
  onSelect: (on: boolean, shift: boolean) => void;
  sourceName: (key: string) => { browser: string; browserName: string; profileName: string } | undefined;
  onRemove: () => void;
  onUpdate: () => void;
  onRecheck: () => void;
  busy: boolean;
}) {
  const { result: r, nodes } = row;
  const d = domainOf(r.url);
  const title = nodes.find((n) => n.title.trim())?.title ?? d;
  const browsers = [...new Set(nodes.map((n) => n.source))];
  const tone = r.status === "dead" ? "danger" : r.status === "redirect" ? "accent" : "warning";

  return (
    <motion.div
      layout
      className={`lc-row ${selected ? "lc-row--selected" : ""}`}
      initial={{ opacity: 0, y: 6 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, x: -24, transition: { duration: 0.18 } }}
      transition={spring.gentle}
    >
      <Checkbox checked={selected} onChange={onSelect}><span className="sr-only">Zaznacz</span></Checkbox>
      <span className="row__icon" style={{ background: `oklch(0.62 0.14 ${domainHue(d)})`, opacity: r.status === "dead" ? 0.55 : 1 }}>{d[0]?.toUpperCase()}</span>
      <div className="lc-row__text">
        <div className="lc-row__title">{title}</div>
        <div className="lc-row__url">
          <span title={r.url}>{r.url.replace(/^https?:\/\/(www\.)?/, "")}</span>
          {r.finalUrl && <><ArrowRight className="lc-row__arrow" /><span className="lc-row__to" title={r.finalUrl}>{r.finalUrl.replace(/^https?:\/\/(www\.)?/, "")}</span></>}
        </div>
      </div>
      <div className="lc-row__meta">
        <Badge tone={tone}>{r.reason}</Badge>
        <div className="lc-row__sub">
          <span className="lc-row__browsers">
            {browsers.map((s) => { const src = sourceName(s); const m = browserMeta(src?.browser ?? ""); return <span key={s} className="tile tile--xs" style={{ background: m.color }} title={`${src?.browserName} · ${src?.profileName}`}>{m.short}</span>; })}
          </span>
          {nodes.length > 1 && <span>×{nodes.length}</span>}
          <span>{ago(r.checkedAt)}</span>
        </div>
      </div>
      <div className="lc-row__actions">
        <Button variant="subtle" iconOnly icon={<ExternalLink />} aria-label="Otwórz stronę" title="Otwórz stronę" onClick={() => openExternal(r.finalUrl ?? r.url)} />
        {tab !== "redirect" && <Button variant="subtle" iconOnly icon={<Archive />} aria-label="Szukaj w Web Archive" title="Szukaj w Web Archive" onClick={() => openExternal(`https://web.archive.org/web/*/${r.url}`)} />}
        <Button variant="subtle" iconOnly icon={<RefreshCw />} aria-label="Sprawdź ponownie" title="Sprawdź ponownie" disabled={busy} onClick={onRecheck} />
        {tab === "redirect"
          ? <Button icon={<ArrowRight />} onClick={onUpdate}>Zaktualizuj</Button>
          : <Button variant="subtle" iconOnly icon={r.status === "dead" ? <Trash2 /> : <CircleSlash />} aria-label="Usuń zakładkę" title="Usuń" onClick={onRemove} />}
      </div>
    </motion.div>
  );
}
