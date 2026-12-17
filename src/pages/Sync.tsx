import { AnimatePresence, motion } from "motion/react";
import {
  AlertTriangle, ArchiveRestore, Check, ChevronDown, CircleX, CloudOff, History, Info, Loader2, Power, RefreshCw, Save, ShieldCheck,
} from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { Badge, Button, Card, Checkbox, Dialog, useToast } from "../components/ui";
import { browserMeta } from "../lib/browsers";
import { useLibrary } from "../lib/library";
import { spring, stagger, staggerItem } from "../lib/motion";
import type { RouteId } from "../lib/routes";
import { closeBrowsers, launchBrowsers } from "../lib/procs";
import { isTauri } from "../lib/tauri";
import type { SyncPlan, WriteReport } from "../lib/types";
import "./sync.css";

const num = new Intl.NumberFormat("pl-PL");
const plural = (n: number, one: string, few: string, many: string) =>
  n === 1 ? one : n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 10 || n % 100 >= 20) ? few : many;

export function Sync({ onNavigate }: { onNavigate: (r: RouteId) => void }) {
  const { library, pending, syncPlan, writeToBrowsers } = useLibrary();
  const toast = useToast();
  const [plan, setPlan] = useState<SyncPlan | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [writing, setWriting] = useState(false);
  const [report, setReport] = useState<WriteReport | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [showOps, setShowOps] = useState(false);
  const [phase, setPhase] = useState<"closing" | "writing" | null>(null);
  const [reopen, setReopen] = useState(true);
  const [relaunched, setRelaunched] = useState(false);

  const refresh = useCallback(async () => {
    setRefreshing(true);
    try {
      setPlan(await syncPlan());
    } catch (e) {
      setError(String(e));
    } finally {
      setRefreshing(false);
    }
  }, [syncPlan]);

  // Plan odświeżamy przy zmianach, a stan uruchomionych przeglądarek – co kilka sekund.
  useEffect(() => { refresh(); }, [refresh, library]);
  useEffect(() => {
    if (!isTauri || !plan?.items.some((i) => i.running)) return;
    const t = window.setInterval(refresh, 3000);
    return () => window.clearInterval(t);
  }, [plan, refresh]);

  const write = async () => {
    setConfirm(false);
    setWriting(true);
    setError(null);
    let closed: string[] = [];
    try {
      // Przeglądarki otwarte – zamykamy je za użytkownika (zgodził się w oknie potwierdzenia).
      const open = [...new Set(running.map((i) => i.browser))];
      if (open.length) {
        setPhase("closing");
        const res = await closeBrowsers(open);
        closed = res.closed;
        if (res.stillRunning.length) {
          setError(`Nie udało się zamknąć: ${res.stillRunning.join(", ")}. Zamknij ręcznie i spróbuj ponownie.`);
          refresh();
          return;
        }
      }
      setPhase("writing");
      const r = await writeToBrowsers();
      setReport(r);
      const ok = r.results.filter((x) => x.ok).length;
      toast.show({ text: r.synced ? "Zapisano zmiany we wszystkich przeglądarkach" : `Zapisano w ${ok} z ${r.results.length} profili` });
      if (reopen && closed.length) {
        await launchBrowsers(closed);
        setRelaunched(true);
      } else setRelaunched(false);
    } catch (e) {
      const msg = String(e);
      setError(msg.startsWith("RUNNING:") ? `Zamknij najpierw: ${msg.slice(8)}.` : msg);
      refresh();
    } finally {
      setWriting(false);
      setPhase(null);
    }
  };

  const items = plan?.items ?? [];
  const running = items.filter((i) => i.running);
  const blocked = items.some((i) => !i.found);
  const runningNames = [...new Set(running.map((r) => r.browserName))];
  const totals = items.reduce(
    (t, i) => ({ removed: t.removed + i.removedUrls, folders: t.folders + i.removedFolders, updated: t.updated + i.updatedUrls, renamed: t.renamed + i.renamed, moved: t.moved + i.moved }),
    { removed: 0, folders: 0, updated: 0, renamed: 0, moved: 0 },
  );

  /* -------- Wynik zapisu -------- */
  if (report) {
    return (
      <div>
        <Card className="sync-done">
          <motion.div className={`sync-done__icon ${report.synced ? "" : "sync-done__icon--warn"}`} initial={{ scale: 0.5, rotate: -20 }} animate={{ scale: 1, rotate: 0 }} transition={spring.bouncy}>
            {report.synced ? <Check /> : <AlertTriangle />}
          </motion.div>
          <h2 className="soon__title">{report.synced ? "Zapisane!" : "Zapisane częściowo"}</h2>
          <p className="soon__desc">
            {report.synced
              ? relaunched ? "Przeglądarki mają już nowe zakładki – uruchomiłem je ponownie." : "Przeglądarki mają już nowe zakładki. Możesz je teraz uruchomić."
              : "Część profili się nie zapisała – ich zmiany nadal czekają i możesz spróbować ponownie. Udane zapisy są już w przeglądarkach."}
          </p>
          <motion.div className="sync-results" variants={stagger} initial="initial" animate="animate">
            {report.results.map((r) => {
              const m = browserMeta(items.find((i) => i.key === r.key)?.browser ?? r.browserName.toLowerCase().split(" ").pop() ?? "");
              return (
                <motion.div key={r.key} className="sync-result" variants={staggerItem}>
                  <span className="tile" style={{ background: m.color }}>{m.short}</span>
                  <div className="sync-result__text">
                    <div><b>{r.browserName}</b> · {r.profileName}</div>
                    <div className="text-caption">
                      {r.ok
                        ? [r.removed && `usunięto ${num.format(r.removed)}`, r.updated && `zmieniono adres ${num.format(r.updated)}`, r.renamed && `nowe nazwy ${num.format(r.renamed)}`, r.foldersCreated && `nowe foldery ${num.format(r.foldersCreated)}`, r.moved && `przeniesiono ${num.format(r.moved)}`, r.skippedUrls && `pominięto ${r.skippedUrls} zmian adresów`].filter(Boolean).join(" · ") || "bez zmian"
                        : r.error}
                    </div>
                  </div>
                  {r.ok && !r.skippedUrls ? <Badge tone="success">zapisano</Badge> : r.ok ? <Badge tone="warning">częściowo</Badge> : <Badge tone="danger">błąd</Badge>}
                </motion.div>
              );
            })}
          </motion.div>
          <div className="sync-done__actions">
            <Button icon={<ArchiveRestore />} onClick={() => onNavigate("backups")}>Kopia sprzed zapisu</Button>
            <Button variant="accent" onClick={() => { setReport(null); refresh(); }}>Gotowe</Button>
          </div>
        </Card>
      </div>
    );
  }

  /* -------- Brak zmian -------- */
  if (plan && items.length === 0 && !writing) {
    return (
      <Card className="soon">
        <div>
          <motion.div className="soon__icon" initial={{ scale: 0.6 }} animate={{ scale: 1 }} transition={spring.bouncy}><ShieldCheck /></motion.div>
          <h2 className="soon__title">Wszystko zapisane</h2>
          <p className="soon__desc">Nie ma zmian czekających na zapis. Scal duplikaty albo usuń martwe linki – zmiany pojawią się tutaj.</p>
          <div style={{ marginTop: 20, display: "flex", gap: 8, justifyContent: "center" }}>
            <Button onClick={() => onNavigate("duplicates")}>Duplikaty</Button>
            <Button onClick={() => onNavigate("deadlinks")}>Martwe linki</Button>
          </div>
        </div>
      </Card>
    );
  }

  /* -------- Plan zapisu -------- */
  return (
    <div>
      <Card className="sync-summary">
        <div className="sync-summary__row">
          <div className="sync-summary__nums">
            {(totals.removed > 0 || !(totals.renamed || totals.moved || totals.updated)) && <Stat value={totals.removed} label={plural(totals.removed, "zakładka do usunięcia", "zakładki do usunięcia", "zakładek do usunięcia")} tone="danger" />}
            {totals.folders > 0 && <Stat value={totals.folders} label={plural(totals.folders, "folder do usunięcia", "foldery do usunięcia", "folderów do usunięcia")} tone="danger" />}
            {totals.updated > 0 && <Stat value={totals.updated} label={plural(totals.updated, "nowy adres", "nowe adresy", "nowych adresów")} tone="accent" />}
            {totals.renamed > 0 && <Stat value={totals.renamed} label={plural(totals.renamed, "nowa nazwa", "nowe nazwy", "nowych nazw")} tone="accent" />}
            {totals.moved > 0 && <Stat value={totals.moved} label={plural(totals.moved, "przeniesiona", "przeniesione", "przeniesionych")} tone="neutral" />}
            <Stat value={items.length} label={plural(items.length, "profil przeglądarki", "profile przeglądarek", "profili przeglądarek")} tone="neutral" />
          </div>
          <Button variant="subtle" icon={<RefreshCw className={refreshing ? "spin" : ""} />} onClick={refresh}>Odśwież</Button>
        </div>
        <button className="sync-ops-toggle" onClick={() => setShowOps((s) => !s)} aria-expanded={showOps}>
          <History /> {num.format(pending.length)} {plural(pending.length, "zmiana", "zmiany", "zmian")} w historii
          <motion.span animate={{ rotate: showOps ? 180 : 0 }} transition={spring.snappy} style={{ display: "flex" }}><ChevronDown /></motion.span>
        </button>
        <AnimatePresence initial={false}>
          {showOps && (
            <motion.ul className="sync-ops" initial={{ height: 0, opacity: 0 }} animate={{ height: "auto", opacity: 1 }} exit={{ height: 0, opacity: 0 }} transition={spring.gentle}>
              {[...pending].reverse().map((o) => <li key={o.seq}>{o.label}</li>)}
            </motion.ul>
          )}
        </AnimatePresence>
      </Card>

      <div className="settings-label">Gdzie zapiszę</div>
      <motion.div className="sync-profiles" variants={stagger} initial="initial" animate="animate">
        {items.map((i) => {
          const m = browserMeta(i.browser);
          return (
            <motion.div key={i.key} variants={staggerItem}>
              <Card className={`sync-profile ${i.running ? "sync-profile--running" : ""}`}>
                <span className="tile" style={{ background: m.color }}>{m.short}</span>
                <div className="sync-profile__text">
                  <div className="sync-profile__name">{i.browserName} <span className="text-secondary">· {i.profileName}</span></div>
                  <div className="sync-profile__chips">
                    {i.removedUrls > 0 && <Badge tone="danger">−{num.format(i.removedUrls)} {plural(i.removedUrls, "zakładka", "zakładki", "zakładek")}</Badge>}
                    {i.removedFolders > 0 && <Badge tone="danger">−{num.format(i.removedFolders)} {plural(i.removedFolders, "folder", "foldery", "folderów")}</Badge>}
                    {i.updatedUrls > 0 && <Badge tone="accent">{num.format(i.updatedUrls)} {plural(i.updatedUrls, "nowy adres", "nowe adresy", "nowych adresów")}</Badge>}
                    {i.renamed > 0 && <Badge tone="accent">{num.format(i.renamed)} {plural(i.renamed, "nowa nazwa", "nowe nazwy", "nowych nazw")}</Badge>}
                    {i.newFolders > 0 && <Badge tone="success">+{num.format(i.newFolders)} {plural(i.newFolders, "folder", "foldery", "folderów")}</Badge>}
                    {i.moved > 0 && <Badge>{num.format(i.moved)} {plural(i.moved, "przeniesiona", "przeniesione", "przeniesionych")}</Badge>}
                  </div>
                </div>
                <AnimatePresence mode="wait" initial={false}>
                  {!i.found ? (
                    <motion.span key="nf" initial={{ opacity: 0 }} animate={{ opacity: 1 }}><Badge tone="danger"><CloudOff className="ico-inline" /> profil nie istnieje</Badge></motion.span>
                  ) : i.running ? (
                    <motion.span key="run" className="sync-profile__state" initial={{ opacity: 0, scale: 0.9 }} animate={{ opacity: 1, scale: 1 }} exit={{ opacity: 0, scale: 0.9 }}>
                      <Badge tone="warning"><Power className="ico-inline" /> otwarta – zamknę ją przy zapisie</Badge>
                    </motion.span>
                  ) : (
                    <motion.span key="ok" initial={{ opacity: 0, scale: 0.9 }} animate={{ opacity: 1, scale: 1 }} exit={{ opacity: 0, scale: 0.9 }}>
                      <Badge tone="success"><Check className="ico-inline" /> gotowa</Badge>
                    </motion.span>
                  )}
                </AnimatePresence>
              </Card>
            </motion.div>
          );
        })}
      </motion.div>

      <div className="sync-notes">
        <div className="callout callout--info"><ShieldCheck /><div><b>Najpierw kopia zapasowa.</b> Przed zapisem zrobię kopię zakładek wszystkich tych profili – jednym kliknięciem przywrócisz stan sprzed zmian (Kopie zapasowe).</div></div>
        {running.length > 0 && (
          <div className="callout callout--warning"><Power /><div>
            <b>Otwarte: {runningNames.join(", ")}.</b> Przy zapisie zamknę je za Ciebie (przeglądarka nadpisałaby zmiany przy zamknięciu), a potem uruchomię ponownie – karty zwykle wracają same.
          </div></div>
        )}
        <div className="callout"><Info /><div>Jeśli masz włączoną <b>synchronizację konta</b> w Chrome, Edge lub Operze, serwer synchronizacji może przywrócić usunięte zakładki. Firefox Sync usunie je także na Twoich innych urządzeniach.</div></div>
        {error && <div className="callout callout--danger"><CircleX /><div>{error}</div></div>}
      </div>

      <div className="sync-cta">
        <Button variant="accent" size="lg" icon={writing ? <Loader2 className="spin" /> : <Save />} disabled={blocked || writing || !items.length} onClick={() => setConfirm(true)}>
          {phase === "closing" ? `Zamykam ${runningNames.join(", ")}…` : writing ? "Zapisuję…" : runningNames.length ? "Zamknij przeglądarki i zapisz" : "Zapisz do przeglądarek"}
        </Button>
      </div>

      <Dialog
        open={confirm}
        onClose={() => setConfirm(false)}
        title="Zapisać zmiany w przeglądarkach?"
        footer={<><Button onClick={() => setConfirm(false)}>Anuluj</Button><Button variant="accent" icon={runningNames.length ? <Power /> : <Save />} onClick={write}>{runningNames.length ? "Zamknij, zrób kopię i zapisz" : "Zrób kopię i zapisz"}</Button></>}
      >
        <p className="text-secondary">
          Zmienię zakładki w {items.length} {plural(items.length, "profilu", "profilach", "profilach")}: {items.map((i) => `${i.browserName} (${i.profileName})`).join(", ")}.
        </p>
        {runningNames.length > 0 && (
          <div className="callout callout--warning"><Power /><div>
            <b>Zamknę: {runningNames.join(", ")}.</b> Najpierw tak, jak kliknięcie „X”; jeśli przeglądarka nie zareaguje (np. Edge działający w tle) – siłą.
            Otwarte karty przeglądarki zwykle przywracają po ponownym uruchomieniu, ale niezapisany tekst w formularzach przepadnie.
          </div></div>
        )}
        <div className="callout callout--info"><ShieldCheck /><div>Najpierw powstanie kopia zapasowa. Po zapisie zmian z tej listy nie cofniesz już Ctrl+Z – tylko przywracając kopię.</div></div>
        {runningNames.length > 0 && <div style={{ marginTop: 12 }}><Checkbox checked={reopen} onChange={setReopen}>Uruchom je ponownie po zapisie</Checkbox></div>}
      </Dialog>
    </div>
  );
}

function Stat({ value, label, tone }: { value: number; label: string; tone: "danger" | "accent" | "neutral" }) {
  return (
    <div className={`sync-stat sync-stat--${tone}`}>
      <motion.span key={value} className="sync-stat__value tabular" initial={{ y: -6, opacity: 0 }} animate={{ y: 0, opacity: 1 }} transition={spring.bouncy}>{num.format(value)}</motion.span>
      <span className="sync-stat__label">{label}</span>
    </div>
  );
}
