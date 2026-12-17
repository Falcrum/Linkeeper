import { AnimatePresence, motion } from "motion/react";
import { openExternal } from "../lib/tauri";
import { Check, Combine, Copy, ExternalLink, GitMerge, Info, Layers, ScanSearch, Sparkles, Trash2 } from "lucide-react";
import { useMemo, useState } from "react";
import { Badge, Button, Card, Dialog, useToast } from "../components/ui";
import { browserMeta, domainHue } from "../lib/browsers";
import { analyze, removalFor, type DupGroup } from "../lib/duplicates";
import { useLibrary } from "../lib/library";
import { spring } from "../lib/motion";
import type { Source } from "../lib/types";
import "./duplicates.css";

type Tab = "same" | "cross" | "similar";
const PAGE = 30;
const dateFmt = new Intl.DateTimeFormat("pl-PL", { day: "numeric", month: "short", year: "numeric" });
const num = new Intl.NumberFormat("pl-PL");

export function Duplicates() {
  const { library, index, apply, undo, scan, scanning } = useLibrary();
  const toast = useToast();
  const [tab, setTab] = useState<Tab>("same");
  const [limit, setLimit] = useState(PAGE);
  const [confirmAll, setConfirmAll] = useState(false);
  /** Wybrany przez użytkownika „zostaje” – per grupa, per profil. */
  const [keepers, setKeepers] = useState<Record<string, Record<string, string>>>({});

  const analysis = useMemo(() => (library ? analyze(library, index.byId) : null), [library, index]);
  const sources = useMemo(() => new Map(library?.sources.map((s) => [s.key, s]) ?? []), [library]);

  if (!library || !analysis) {
    return (
      <Card className="soon">
        <div>
          <div className="soon__icon"><ScanSearch /></div>
          <h2 className="soon__title">Najpierw zeskanuj przeglądarki</h2>
          <p className="soon__desc">Duplikaty wyszukam w zakładkach ze wszystkich przeglądarek naraz.</p>
          <div style={{ marginTop: 20 }}><Button variant="accent" icon={<ScanSearch />} onClick={scan} disabled={scanning}>{scanning ? "Skanuję…" : "Skanuj przeglądarki"}</Button></div>
        </div>
      </Card>
    );
  }

  const groups = analysis[tab];
  const undoToast = (text: string) =>
    toast.show({ text, actionLabel: "Cofnij", onAction: async () => { const l = await undo(); if (l) toast.show({ text: `Cofnięto: ${l}` }); } });

  const mergeGroup = async (g: DupGroup) => {
    const ids = removalFor(g.items, keepers[g.key]);
    if (!ids.length) return;
    await apply(`Scalono „${g.title}” (−${ids.length})`, { type: "remove", ids });
    undoToast(`Usunięto ${ids.length} ${ids.length === 1 ? "kopię" : "kopie"} „${g.title}”`);
  };

  const mergeAll = async () => {
    setConfirmAll(false);
    const ids = analysis.same.flatMap((g) => removalFor(g.items, keepers[g.key]));
    await apply(`Scalono wszystkie duplikaty (−${ids.length})`, { type: "remove", ids });
    undoToast(`Usunięto ${num.format(ids.length)} zbędnych kopii`);
  };

  const removeOne = async (id: string, title: string) => {
    await apply(`Usunięto „${title}”`, { type: "remove", ids: [id] });
    undoToast(`Usunięto „${title}”`);
  };

  const tabs: { id: Tab; label: string; value: number; hint: string; icon: typeof Copy; color: string }[] = [
    { id: "same", label: "W tej samej przeglądarce", value: analysis.removable, hint: `${analysis.same.length} stron zapisanych kilka razy`, icon: Copy, color: "var(--warning)" },
    { id: "cross", label: "W kilku przeglądarkach", value: analysis.cross.length, hint: "połączą się przy synchronizacji", icon: Layers, color: "var(--accent)" },
    { id: "similar", label: "Podobne", value: analysis.similar.length, hint: "ten sam tytuł, inny adres", icon: Sparkles, color: "var(--info)" },
  ];

  return (
    <div>
      <div className="dup-tabs" role="tablist">
        {tabs.map((t) => (
          <button key={t.id} role="tab" aria-selected={tab === t.id} className="dup-tab" onClick={() => { setTab(t.id); setLimit(PAGE); }}>
            {tab === t.id && <motion.span layoutId="dup-tab" className="dup-tab__bg" transition={spring.snappy} />}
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
        {tab === "same" && (
          <>
            <div className="text-secondary">W każdej przeglądarce zostawię jedną kopię – tę z podfolderu, z tytułem, najstarszą. Kliknij wiersz, żeby wybrać inną.</div>
            <Button variant="accent" icon={<GitMerge />} disabled={!analysis.removable} onClick={() => setConfirmAll(true)}>Scal wszystkie ({num.format(analysis.removable)})</Button>
          </>
        )}
        {tab === "cross" && <div className="callout callout--info" style={{ flex: 1 }}><Info /><div>To nie są błędy – ta sama strona jest w kilku przeglądarkach. Gdy w fazie synchronizacji wybierzesz wspólną bibliotekę, staną się jedną zakładką. Możesz też usunąć ją ręcznie z wybranej przeglądarki.</div></div>}
        {tab === "similar" && <div className="callout callout--info" style={{ flex: 1 }}><Info /><div>Ta sama strona i tytuł, ale inny adres (np. inna podstrona). Sprawdź, czy potrzebujesz obu – usuń zbędne ikoną kosza.</div></div>}
      </div>

      {groups.length === 0 && (
        <Card className="soon">
          <div>
            <motion.div className="soon__icon" initial={{ scale: 0.6 }} animate={{ scale: 1 }} transition={spring.bouncy}><Check /></motion.div>
            <h2 className="soon__title">Czysto!</h2>
            <p className="soon__desc">{tab === "same" ? "Żadna strona nie jest zapisana dwa razy w tej samej przeglądarce." : "Nic tu nie ma."}</p>
          </div>
        </Card>
      )}

      <div className="dup-list">
        <AnimatePresence initial={false} mode="popLayout">
          {groups.slice(0, limit).map((g) => (
            <motion.div
              key={g.key}
              layout
              initial={{ opacity: 0, y: 12 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.96, transition: { duration: 0.18 } }}
              transition={spring.gentle}
            >
              <GroupCard
                group={g}
                tab={tab}
                sources={sources}
                keepers={keepers[g.key] ?? {}}
                onKeep={(src, id) => setKeepers((k) => ({ ...k, [g.key]: { ...k[g.key], [src]: id } }))}
                onMerge={() => mergeGroup(g)}
                onRemoveOne={removeOne}
              />
            </motion.div>
          ))}
        </AnimatePresence>
      </div>
      {groups.length > limit && (
        <div style={{ display: "flex", justifyContent: "center", marginTop: 16 }}>
          <Button onClick={() => setLimit((l) => l + PAGE)}>Pokaż więcej ({num.format(groups.length - limit)})</Button>
        </div>
      )}

      <Dialog
        open={confirmAll}
        onClose={() => setConfirmAll(false)}
        title="Scalić wszystkie duplikaty?"
        footer={<><Button onClick={() => setConfirmAll(false)}>Anuluj</Button><Button variant="accent" icon={<GitMerge />} onClick={mergeAll}>Scal ({num.format(analysis.removable)})</Button></>}
      >
        <p className="text-secondary">
          Usunę {num.format(analysis.removable)} zbędnych kopii z {analysis.same.length} grup. W każdej przeglądarce zostanie jedna zakładka na stronę.
        </p>
        <div className="callout callout--info"><Info /><div>Zmiana trafia na razie tylko do biblioteki Linkeepera – przeglądarki zmienią się dopiero przy synchronizacji, po automatycznej kopii zapasowej. Możesz to cofnąć (Ctrl+Z).</div></div>
      </Dialog>
    </div>
  );
}

function GroupCard({ group, tab, sources, keepers, onKeep, onMerge, onRemoveOne }: {
  group: DupGroup;
  tab: Tab;
  sources: Map<string, Source>;
  keepers: Record<string, string>;
  onKeep: (source: string, id: string) => void;
  onMerge: () => void;
  onRemoveOne: (id: string, title: string) => void;
}) {
  const remove = new Set(tab === "same" ? removalFor(group.items, keepers) : []);
  const hue = domainHue(group.domain);
  const perSource = new Map<string, number>();
  for (const o of group.items) perSource.set(o.node.source, (perSource.get(o.node.source) ?? 0) + 1);

  return (
    <Card className="dup">
      <div className="dup__head">
        <span className="row__icon" style={{ background: `oklch(0.62 0.14 ${hue})` }}>{(group.domain[0] ?? "?").toUpperCase()}</span>
        <div className="dup__title">
          <div>{group.title}</div>
          <div className="text-caption">{group.domain}</div>
        </div>
        <Badge tone={tab === "same" ? "warning" : "accent"}>×{group.items.length}</Badge>
        <Button variant="subtle" iconOnly icon={<ExternalLink />} aria-label="Otwórz stronę" onClick={() => void openExternal(group.url)} />
        {tab === "same" && <Button icon={<Combine />} onClick={onMerge}>Scal</Button>}
      </div>
      <div className="dup__rows">
        {group.items.map((o) => {
          const s = sources.get(o.node.source);
          const m = browserMeta(s?.browser ?? "");
          const removing = remove.has(o.node.id);
          const choosable = tab === "same" && (perSource.get(o.node.source) ?? 0) > 1;
          return (
            <motion.div
              key={o.node.id}
              layout
              className={`dup-row ${removing ? "dup-row--remove" : ""} ${choosable ? "dup-row--choosable" : ""}`}
              onClick={choosable ? () => onKeep(o.node.source, o.node.id) : undefined}
              transition={spring.snappy}
            >
              <span className="tile tile--sm" style={{ background: m.color }} title={s?.browserName}>{m.short}</span>
              <div className="dup-row__text">
                <span className="dup-row__title">{o.node.title || "(bez tytułu)"}</span>
                <span className="dup-row__path">{s?.browserName} › {o.path.join(" › ")}</span>
              </div>
              {tab === "similar" && <span className="dup-row__url" title={o.node.url ?? ""}>{o.node.url?.replace(/^https?:\/\/(www\.)?/, "")}</span>}
              {o.node.dateAdded && <span className="row__meta">{dateFmt.format(o.node.dateAdded)}</span>}
              {tab === "same" && choosable && (
                <AnimatePresence mode="wait" initial={false}>
                  <motion.span key={removing ? "r" : "k"} initial={{ opacity: 0, scale: 0.8 }} animate={{ opacity: 1, scale: 1 }} exit={{ opacity: 0, scale: 0.8 }} transition={spring.snappy}>
                    {removing ? <Badge tone="danger">do usunięcia</Badge> : <Badge tone="success">zostaje</Badge>}
                  </motion.span>
                </AnimatePresence>
              )}
              {tab !== "same" && (
                <Button variant="subtle" iconOnly icon={<Trash2 />} aria-label="Usuń tę zakładkę" onClick={(e) => { e.stopPropagation(); onRemoveOne(o.node.id, o.node.title || group.domain); }} />
              )}
            </motion.div>
          );
        })}
      </div>
    </Card>
  );
}
