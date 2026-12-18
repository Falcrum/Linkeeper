import { AnimatePresence, motion } from "motion/react";
import { openExternal } from "../lib/tauri";
import { Check, Combine, Copy, CopyPlus, ExternalLink, GitMerge, Info, Layers, ScanSearch, Sparkles, Trash2, Undo2, X } from "lucide-react";
import { useMemo, useState } from "react";
import { Badge, Button, Card, Dialog, useToast } from "../components/ui";
import { browserMeta, domainHue } from "../lib/browsers";
import { addItemsFor, analyze, deletedPages, missingPages, placement, removalFor, type DeletedPage, type DupGroup, type MissingPage } from "../lib/duplicates";
import { useLibrary } from "../lib/library";
import { spring } from "../lib/motion";
import type { Source } from "../lib/types";
import { plural } from "../lib/format";
import "./duplicates.css";

type Tab = "same" | "missing" | "similar";
const EXCLUDED_KEY = "linkeeper.missing.excluded";
const loadExcluded = (): string[] => { try { return JSON.parse(localStorage.getItem(EXCLUDED_KEY) ?? "[]"); } catch { return []; } };
const PAGE = 30;
const dateFmt = new Intl.DateTimeFormat("pl-PL", { day: "numeric", month: "short", year: "numeric" });
const num = new Intl.NumberFormat("pl-PL");

export function Duplicates() {
  const { library, index, apply, undo, scan, scanning, forgetRemoval } = useLibrary();
  const [confirmDelete, setConfirmDelete] = useState(false);
  const toast = useToast();
  const [tab, setTab] = useState<Tab>("same");
  const [limit, setLimit] = useState(PAGE);
  const [confirmAll, setConfirmAll] = useState(false);
  const [confirmFill, setConfirmFill] = useState(false);
  /** Profile pominięte przy uzupełnianiu (np. stary profil, którego nie chcesz zmieniać). */
  const [excluded, setExcluded] = useState<string[]>(loadExcluded);
  const toggleSource = (key: string) => setExcluded((xs) => {
    const next = xs.includes(key) ? xs.filter((x) => x !== key) : [...xs, key];
    localStorage.setItem(EXCLUDED_KEY, JSON.stringify(next));
    return next;
  });
  /** Wybrany przez użytkownika „zostaje” – per grupa, per profil. */
  const [keepers, setKeepers] = useState<Record<string, Record<string, string>>>({});

  const analysis = useMemo(() => (library ? analyze(library, index.byId) : null), [library, index]);
  const sources = useMemo(() => new Map(library?.sources.map((s) => [s.key, s]) ?? []), [library]);
  const included = useMemo(() => (library?.sources ?? []).filter((s) => !s.error && !excluded.includes(s.key)).map((s) => s.key), [library, excluded]);
  const missing = useMemo(() => (library ? missingPages(library, index.byId, included) : []), [library, index, included]);
  const deleted = useMemo(() => (library ? deletedPages(library, included) : []), [library, included]);
  const lacking = useMemo(() => {
    const m = new Map<string, number>();
    for (const p of missing) for (const s of p.missing) m.set(s, (m.get(s) ?? 0) + 1);
    return m;
  }, [missing]);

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

  const groups = tab === "missing" ? [] : analysis[tab];
  const toAdd = missing.reduce((n, p) => n + p.missing.length, 0);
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
    const ids = analysis.same.filter((g) => !g.spread).flatMap((g) => removalFor(g.items, keepers[g.key]));
    await apply(`Scalono wszystkie duplikaty (−${ids.length})`, { type: "remove", ids });
    undoToast(`Usunięto ${num.format(ids.length)} zbędnych kopii`);
  };

  const addPages = async (pages: MissingPage[], label: string) => {
    const items = addItemsFor(pages);
    if (!items.length) return;
    await apply(label, { type: "add", items });
    undoToast(`Dodano ${num.format(items.length)} ${items.length === 1 ? "zakładkę" : "zakładek"}`);
  };

  const deleteEverywhere = async (pages: DeletedPage[]) => {
    setConfirmDelete(false);
    const ids = pages.flatMap((p) => p.copies.map((n) => n.id));
    if (!ids.length) return;
    await apply(pages.length === 1 ? `Usunięto „${pages[0]!.removal.title || pages[0]!.domain}” we wszystkich przeglądarkach` : `Usunięto ${pages.length} stron usuniętych wcześniej w jednej przeglądarce`, { type: "remove", ids });
    undoToast(`Usunięto ${num.format(ids.length)} ${plural(ids.length, "zakładkę", "zakładki", "zakładek")}`);
  };

  const restore = async (p: DeletedPage) => {
    const best = p.copies[0]!;
    const { root, path } = placement(best, index.byId);
    await apply(`Przywrócono „${p.removal.title || p.domain}”`, { type: "add", items: [{ source: p.removal.sourceKey, root, path, title: p.removal.title || best.title, url: p.removal.url || best.url! }] });
    undoToast(`Przywrócono „${p.removal.title || p.domain}”`);
  };

  const fillAll = async () => {
    setConfirmFill(false);
    await addPages(missing, `Uzupełniono brakujące zakładki (+${toAdd})`);
  };

  const removeOne = async (id: string, title: string) => {
    await apply(`Usunięto „${title}”`, { type: "remove", ids: [id] });
    undoToast(`Usunięto „${title}”`);
  };

  const tabs: { id: Tab; label: string; value: number; hint: string; icon: typeof Copy; color: string }[] = [
    { id: "same", label: "W tej samej przeglądarce", value: analysis.removable, hint: analysis.spread ? `${analysis.same.length - analysis.spread} w tym samym folderze · ${analysis.spread} w różnych` : `${analysis.same.length} stron zapisanych kilka razy`, icon: Copy, color: "var(--warning)" },
    { id: "missing", label: "Brakuje w niektórych", value: missing.length + deleted.length, hint: "stron, których nie ma we wszystkich przeglądarkach", icon: Layers, color: "var(--accent)" },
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
            <div className="text-secondary">„Scal wszystkie” usuwa tylko kopie leżące w tym samym folderze. Strony zapisane w różnych folderach (np. w projekcie i w kolekcji) są na końcu listy – scalasz je pojedynczo. Kliknij wiersz, żeby wybrać, która kopia zostaje.</div>
            <Button variant="accent" icon={<GitMerge />} disabled={!analysis.removable} onClick={() => setConfirmAll(true)}>Scal wszystkie ({num.format(analysis.removable)})</Button>
          </>
        )}
        {tab === "missing" && (
          <>
            <div className="miss-sources">
              <span className="text-secondary">Uzupełniaj w:</span>
              {library.sources.filter((s) => !s.error).map((s) => {
                const on = !excluded.includes(s.key);
                const m = browserMeta(s.browser);
                return (
                  <button key={s.key} className={`miss-chip ${on ? "miss-chip--on" : ""}`} aria-pressed={on} onClick={() => toggleSource(s.key)} title={on ? "Kliknij, żeby pominąć ten profil" : "Kliknij, żeby uwzględnić ten profil"}>
                    <span className="tile tile--sm" style={{ background: m.color }}>{m.short}</span>
                    <span>{s.browserName}{library.sources.filter((x) => x.browser === s.browser).length > 1 ? ` · ${s.profileName}` : ""}</span>
                    {on && (lacking.get(s.key) ?? 0) > 0 && <Badge tone="accent">+{num.format(lacking.get(s.key)!)}</Badge>}
                  </button>
                );
              })}
            </div>
            <Button variant="accent" icon={<CopyPlus />} disabled={!toAdd} onClick={() => setConfirmFill(true)}>Uzupełnij wszystkie ({num.format(toAdd)})</Button>
          </>
        )}
        {tab === "similar" && <div className="callout callout--info" style={{ flex: 1 }}><Info /><div>Ta sama strona i tytuł, ale inny adres (np. inna podstrona). Sprawdź, czy potrzebujesz obu – usuń zbędne ikoną kosza.</div></div>}
      </div>

      {tab === "missing" && deleted.length > 0 && (
        <Card className="del-card">
          <div className="del-card__head">
            <Trash2 />
            <div>
              <div className="del-card__title">Usunięte w jednej przeglądarce ({num.format(deleted.length)})</div>
              <div className="text-caption">Te strony usunąłeś w przeglądarce sam, a w pozostałych nadal są. Nie dodam ich tam z powrotem przy uzupełnianiu.</div>
            </div>
            <Button variant="accent" icon={<Trash2 />} onClick={() => setConfirmDelete(true)}>Usuń wszędzie ({num.format(deleted.length)})</Button>
          </div>
          <div className="del-list">
            {deleted.slice(0, limit).map((p) => {
              const s = sources.get(p.removal.sourceKey);
              return (
                <div key={`${p.removal.sourceKey}|${p.removal.urlKey}`} className="del-row">
                  <span className="row__icon" style={{ background: `oklch(0.62 0.14 ${domainHue(p.domain)})` }}>{(p.domain[0] ?? "?").toUpperCase()}</span>
                  <div className="dup-row__text">
                    <span className="dup-row__title">{p.removal.title || p.domain}</span>
                    <span className="dup-row__path">Usunięta w {s?.browserName ?? "przeglądarce"} {dateFmt.format(p.removal.removedAt)} · nadal w: {p.others.map((k) => sources.get(k)?.browserName ?? k).join(", ")}</span>
                  </div>
                  <Button variant="subtle" iconOnly icon={<ExternalLink />} aria-label="Otwórz stronę" onClick={() => void openExternal(p.removal.url)} />
                  <Button variant="subtle" icon={<Undo2 />} onClick={() => void restore(p)} title={`Dodaj ją z powrotem w ${s?.browserName ?? "tej przeglądarce"}`}>Przywróć</Button>
                  <Button icon={<Trash2 />} onClick={() => void deleteEverywhere([p])}>Usuń wszędzie</Button>
                  <Button variant="subtle" iconOnly icon={<X />} aria-label="Ukryj" title="Ukryj – nic nie zmieniaj" onClick={() => void forgetRemoval(p.removal.sourceKey, p.removal.urlKey)} />
                </div>
              );
            })}
          </div>
        </Card>
      )}

      {tab === "missing" && (
        <>
          {missing.length === 0 ? (
            <Card className="soon">
              <div>
                <motion.div className="soon__icon" initial={{ scale: 0.6 }} animate={{ scale: 1 }} transition={spring.bouncy}><Check /></motion.div>
                <h2 className="soon__title">Wszystkie przeglądarki mają te same strony</h2>
                <p className="soon__desc">{included.length < 2 ? "Wybierz co najmniej dwa profile do porównania." : "Żadnej strony nie brakuje w wybranych profilach."}</p>
              </div>
            </Card>
          ) : (
            <div className="dup-list">
              <AnimatePresence initial={false} mode="popLayout">
                {missing.slice(0, limit).map((p) => (
                  <motion.div key={p.key} layout initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, scale: 0.96, transition: { duration: 0.18 } }} transition={spring.gentle}>
                    <MissingCard page={p} sources={sources} onAdd={() => addPages([p], `Dodano „${p.title}” do ${p.missing.length} ${p.missing.length === 1 ? "profilu" : "profili"}`)} />
                  </motion.div>
                ))}
              </AnimatePresence>
            </div>
          )}
          {missing.length > limit && (
            <div style={{ display: "flex", justifyContent: "center", marginTop: 16 }}>
              <Button onClick={() => setLimit((l) => l + PAGE)}>Pokaż więcej ({num.format(missing.length - limit)})</Button>
            </div>
          )}
        </>
      )}

      {tab !== "missing" && groups.length === 0 && (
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
        open={confirmDelete}
        onClose={() => setConfirmDelete(false)}
        title="Usunąć te strony we wszystkich przeglądarkach?"
        footer={<><Button onClick={() => setConfirmDelete(false)}>Anuluj</Button><Button variant="accent" icon={<Trash2 />} onClick={() => void deleteEverywhere(deleted)}>Usuń ({num.format(deleted.reduce((n, p) => n + p.copies.length, 0))})</Button></>}
      >
        <p className="text-secondary">
          Usunę {num.format(deleted.reduce((n, p) => n + p.copies.length, 0))} zakładek z {num.format(deleted.length)} stron, które sam usunąłeś w jednej z przeglądarek.
        </p>
        <div className="callout callout--info"><Info /><div>Zmiana trafia na razie tylko do biblioteki Linkeepera – przeglądarki zmienią się przy synchronizacji, po automatycznej kopii zapasowej. Możesz to cofnąć (Ctrl+Z).</div></div>
      </Dialog>

      <Dialog
        open={confirmFill}
        onClose={() => setConfirmFill(false)}
        title="Uzupełnić brakujące zakładki?"
        footer={<><Button onClick={() => setConfirmFill(false)}>Anuluj</Button><Button variant="accent" icon={<CopyPlus />} onClick={fillAll}>Dodaj ({num.format(toAdd)})</Button></>}
      >
        <p className="text-secondary">
          Dodam {num.format(toAdd)} zakładek, tak żeby każda z {num.format(missing.length)} stron była we wszystkich wybranych profilach. Trafią do folderów o tych samych nazwach co w przeglądarce, z której pochodzą – brakujące foldery utworzę.
        </p>
        <div className="callout callout--info"><Info /><div>Zmiana trafia na razie tylko do biblioteki Linkeepera – przeglądarki zmienią się dopiero przy synchronizacji, po automatycznej kopii zapasowej. Możesz to cofnąć (Ctrl+Z). Profil, którego nie chcesz zmieniać, odznacz na liście „Uzupełniaj w”.</div></div>
      </Dialog>

      <Dialog
        open={confirmAll}
        onClose={() => setConfirmAll(false)}
        title="Scalić wszystkie duplikaty?"
        footer={<><Button onClick={() => setConfirmAll(false)}>Anuluj</Button><Button variant="accent" icon={<GitMerge />} onClick={mergeAll}>Scal ({num.format(analysis.removable)})</Button></>}
      >
        <p className="text-secondary">
          Usunę {num.format(analysis.removable)} zbędnych kopii z {analysis.same.length - analysis.spread} grup – tylko te leżące w tym samym folderze.
          {analysis.spread > 0 && <> {analysis.spread} {analysis.spread === 1 ? "strona zapisana" : "stron zapisanych"} w różnych folderach zostaje bez zmian – zdecydujesz o nich pojedynczo.</>}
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
        {tab === "same" && group.spread && <Badge tone="accent">różne foldery</Badge>}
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

function MissingCard({ page, sources, onAdd }: { page: MissingPage; sources: Map<string, Source>; onAdd: () => void }) {
  const hue = domainHue(page.domain);
  const tile = (key: string, dim: boolean) => {
    const s = sources.get(key);
    const m = browserMeta(s?.browser ?? "");
    return <span key={key} className={`tile tile--sm ${dim ? "tile--missing" : ""}`} style={{ background: dim ? undefined : m.color }} title={`${s?.browserName} · ${s?.profileName}${dim ? " – brakuje" : ""}`}>{m.short}</span>;
  };
  return (
    <Card className="dup">
      <div className="dup__head">
        <span className="row__icon" style={{ background: `oklch(0.62 0.14 ${hue})` }}>{(page.domain[0] ?? "?").toUpperCase()}</span>
        <div className="dup__title">
          <div>{page.title}</div>
          <div className="text-caption">{page.domain}{page.path.length ? ` · ${page.path.join(" › ")}` : ""}</div>
        </div>
        <div className="miss-tiles" aria-label={`Jest w ${page.present.length}, brakuje w ${page.missing.length}`}>
          {page.present.map((k) => tile(k, false))}
          {page.missing.map((k) => tile(k, true))}
        </div>
        <Button variant="subtle" iconOnly icon={<ExternalLink />} aria-label="Otwórz stronę" onClick={() => void openExternal(page.url)} />
        <Button icon={<CopyPlus />} onClick={onAdd}>Dodaj</Button>
      </div>
    </Card>
  );
}
