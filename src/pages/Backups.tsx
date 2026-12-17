import { AnimatePresence, motion } from "motion/react";
import { AlertTriangle, ArchiveRestore, CalendarClock, FolderOpen, Hand, Info, Loader2, PenLine, RotateCcw, ShieldCheck, Trash2, XCircle } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { Badge, Button, Card, Checkbox, Dialog, Skeleton, useToast } from "../components/ui";
import { backupsApi, runningBrowsers } from "../lib/backups";
import { closeBrowsers, launchBrowsers } from "../lib/procs";
import { browserMeta } from "../lib/browsers";
import { spring, stagger, staggerItem } from "../lib/motion";
import { isTauri } from "../lib/tauri";
import type { Backup, BackupReason } from "../lib/types";
import "./backups.css";

const REASON: Record<BackupReason, { label: string; icon: typeof Hand; tone: string }> = {
  manual: { label: "Kopia ręczna", icon: Hand, tone: "var(--accent)" },
  auto: { label: "Kopia automatyczna (codzienna)", icon: CalendarClock, tone: "var(--success)" },
  "before-write": { label: "Przed zapisem zmian", icon: PenLine, tone: "var(--warning)" },
  "before-restore": { label: "Przed przywróceniem", icon: RotateCcw, tone: "var(--info)" },
};

const time = new Intl.DateTimeFormat("pl-PL", { hour: "2-digit", minute: "2-digit" });
const dayFmt = new Intl.DateTimeFormat("pl-PL", { weekday: "long", day: "numeric", month: "long" });
const num = new Intl.NumberFormat("pl-PL");

function size(bytes: number) {
  if (bytes < 1000 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / 1024 / 1024).toLocaleString("pl-PL", { maximumFractionDigits: 1 })} MB`;
}

function dayLabel(ts: number) {
  const d = new Date(ts), today = new Date();
  const diff = Math.round((new Date(today.toDateString()).getTime() - new Date(d.toDateString()).getTime()) / 86_400_000);
  if (diff === 0) return "Dzisiaj";
  if (diff === 1) return "Wczoraj";
  return dayFmt.format(d);
}

export function Backups() {
  const toast = useToast();
  const [list, setList] = useState<Backup[] | null>(null);
  const [creating, setCreating] = useState(false);
  const [restoring, setRestoring] = useState<Backup | null>(null);
  const [deleting, setDeleting] = useState<Backup | null>(null);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(() => backupsApi.list().then(setList).catch((e) => setError(String(e))), []);
  useEffect(() => { refresh(); }, [refresh]);

  const create = async () => {
    setCreating(true);
    setError(null);
    try {
      const b = await backupsApi.create();
      await refresh();
      toast.show({ text: `Utworzono kopię ${b.entries.length} profili (${size(b.totalBytes)})` });
    } catch (e) {
      setError(String(e));
    } finally {
      setCreating(false);
    }
  };

  const groups = useMemo(() => {
    const g: { label: string; items: Backup[] }[] = [];
    for (const b of list ?? []) {
      const label = dayLabel(b.createdAt);
      const last = g[g.length - 1];
      if (last?.label === label) last.items.push(b);
      else g.push({ label, items: [b] });
    }
    return g;
  }, [list]);

  return (
    <div>
      <div className="backups-top">
        <div className="callout callout--info">
          <ShieldCheck />
          <div>
            <b>Linkeeper nigdy nie zmienia zakładek bez kopii.</b> Kopia powstaje automatycznie przed każdym zapisem do przeglądarek,
            przed każdym przywróceniem i raz dziennie przy skanowaniu. Ręczne kopie są trzymane zawsze, automatycznych – ostatnie 20.
          </div>
        </div>
        <div className="backups-actions">
          <Button variant="accent" icon={creating ? <Loader2 className="spin" /> : <ArchiveRestore />} onClick={create} disabled={creating}>
            {creating ? "Tworzę kopię…" : "Utwórz kopię teraz"}
          </Button>
          {isTauri && <Button icon={<FolderOpen />} onClick={() => backupsApi.openFolder()}>Folder kopii</Button>}
        </div>
      </div>

      {error && <div className="callout callout--danger" style={{ marginTop: 12 }}><XCircle /><div>{error}</div></div>}

      {list === null && (
        <div className="backup-group">
          {[0, 1].map((i) => <Card key={i} className="backup"><Skeleton width={36} height={36} radius={10} /><div style={{ flex: 1, display: "grid", gap: 8 }}><Skeleton width="40%" /><Skeleton width="70%" height={10} /></div></Card>)}
        </div>
      )}

      {list?.length === 0 && (
        <Card className="soon" style={{ marginTop: 16 }}>
          <div>
            <div className="soon__icon"><ArchiveRestore /></div>
            <h2 className="soon__title">Nie ma jeszcze żadnej kopii</h2>
            <p className="soon__desc">Pierwsza kopia powstanie przy skanowaniu przeglądarek. Możesz też zrobić ją teraz.</p>
          </div>
        </Card>
      )}

      <motion.div variants={stagger} initial="initial" animate="animate">
        {groups.map((g) => (
          <div key={g.label} className="backup-group">
            <div className="backup-group__label">{g.label}</div>
            <AnimatePresence initial={false}>
              {g.items.map((b) => {
                const r = REASON[b.reason];
                const total = b.entries.reduce((s, e) => s + e.bookmarks, 0);
                return (
                  <motion.div key={b.id} layout variants={staggerItem} exit={{ opacity: 0, height: 0, marginBottom: 0, transition: { duration: 0.18 } }} transition={spring.gentle}>
                    <Card className="backup">
                      <span className="backup__icon" style={{ color: r.tone, background: `color-mix(in oklab, ${r.tone} 15%, transparent)` }}><r.icon /></span>
                      <div className="backup__main">
                        <div className="backup__title">
                          {r.label}
                          <span className="backup__time tabular">{time.format(b.createdAt)}</span>
                        </div>
                        <div className="backup__chips">
                          {b.entries.map((e) => {
                            const m = browserMeta(e.browser);
                            return (
                              <span key={e.sourceKey} className="chip" title={`${e.browserName} – ${e.profileName}`}>
                                <span className="tile tile--xs" style={{ background: m.color }}>{m.short}</span>
                                {e.browserName}
                                <span className="chip__n tabular">{num.format(e.bookmarks)}</span>
                              </span>
                            );
                          })}
                          {b.failed.length > 0 && <Badge tone="danger">{b.failed.length} pominięte</Badge>}
                        </div>
                      </div>
                      <div className="backup__meta">
                        <span className="tabular">{num.format(total)} zakładek</span>
                        <span className="text-caption tabular">{size(b.totalBytes)}</span>
                      </div>
                      <div className="backup__actions">
                        <Button icon={<RotateCcw />} onClick={() => setRestoring(b)}>Przywróć</Button>
                        {isTauri && <Button variant="subtle" iconOnly icon={<FolderOpen />} aria-label="Pokaż pliki" onClick={() => backupsApi.openFolder(b.id)} />}
                        <Button variant="subtle" iconOnly icon={<Trash2 />} aria-label="Usuń kopię" onClick={() => setDeleting(b)} />
                      </div>
                    </Card>
                  </motion.div>
                );
              })}
            </AnimatePresence>
          </div>
        ))}
      </motion.div>

      <RestoreDialog backup={restoring} onClose={() => setRestoring(null)} onDone={refresh} />

      <Dialog
        open={!!deleting}
        onClose={() => setDeleting(null)}
        title="Usunąć tę kopię?"
        footer={
          <>
            <Button onClick={() => setDeleting(null)}>Anuluj</Button>
            <Button
              variant="accent"
              className="btn--danger"
              icon={<Trash2 />}
              onClick={async () => {
                const b = deleting!;
                setDeleting(null);
                await backupsApi.remove(b.id);
                await refresh();
                toast.show({ text: "Kopia usunięta" });
              }}
            >
              Usuń na stałe
            </Button>
          </>
        }
      >
        {deleting && (
          <p className="text-secondary">
            {REASON[deleting.reason].label} z {dayLabel(deleting.createdAt).toLowerCase()}, {time.format(deleting.createdAt)} ({size(deleting.totalBytes)}).
            Tej operacji nie da się cofnąć – pliki kopii zostaną skasowane z dysku.
          </p>
        )}
      </Dialog>
    </div>
  );
}

function RestoreDialog({ backup, onClose, onDone }: { backup: Backup | null; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [running, setRunning] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (backup) {
      setSelected(new Set(backup.entries.map((e) => e.sourceKey)));
      setRunning(null);
      setError(null);
    }
  }, [backup]);

  const restore = async (id: string, only: string[]) => backupsApi.restore(id, only);

  const run = async () => {
    if (!backup) return;
    setBusy(true);
    setError(null);
    // Gdy wcześniej wyszło, że przeglądarki są otwarte – zamykamy je za użytkownika.
    let closed: string[] = [];
    if (running) {
      const res = await closeBrowsers(running.split(", "));
      closed = res.closed;
      if (res.stillRunning.length) {
        setRunning(res.stillRunning.join(", "));
        setBusy(false);
        return;
      }
    }
    setRunning(null);
    const all = selected.size === backup.entries.length;
    const only = all ? [] : [...selected];
    try {
      const res = await restore(backup.id, only);
      await launchBrowsers(closed);
      onClose();
      onDone();
      toast.show({
        text: `Przywrócono ${res.restored.length} ${res.restored.length === 1 ? "profil" : "profile"}${closed.length ? "" : ". Uruchom przeglądarki ponownie"}`,
        actionLabel: res.safetyBackupId ? "Cofnij" : undefined,
        onAction: res.safetyBackupId
          ? async () => {
              try {
                await restore(res.safetyBackupId!, res.restored);
                onDone();
                toast.show({ text: "Cofnięto przywrócenie" });
              } catch (e) {
                toast.show({ text: runningBrowsers(e) ? `Zamknij: ${runningBrowsers(e)} i spróbuj ponownie w Kopiach` : String(e) });
              }
            }
          : undefined,
      });
    } catch (e) {
      const r = runningBrowsers(e);
      if (r) setRunning(r);
      else setError(String(e));
    } finally {
      setBusy(false);
    }
  };

  const toggle = (key: string, on: boolean) =>
    setSelected((s) => {
      const n = new Set(s);
      if (on) n.add(key);
      else n.delete(key);
      return n;
    });

  return (
    <Dialog
      open={!!backup}
      onClose={onClose}
      title="Przywróć zakładki z kopii"
      footer={
        <>
          <Button onClick={onClose}>Anuluj</Button>
          <Button variant="accent" icon={busy ? <Loader2 className="spin" /> : <RotateCcw />} onClick={run} disabled={busy || selected.size === 0}>
            {running ? "Zamknij je i przywróć" : `Przywróć (${selected.size})`}
          </Button>
        </>
      }
    >
      {backup && (
        <>
          <p className="text-secondary">
            Kopia z {dayLabel(backup.createdAt).toLowerCase()}, {time.format(backup.createdAt)}. Wybierz, które przeglądarki przywrócić –
            ich obecne zakładki zostaną zastąpione zawartością kopii.
          </p>
          <div className="restore-list">
            {backup.entries.map((e) => {
              const m = browserMeta(e.browser);
              return (
                <Checkbox key={e.sourceKey} checked={selected.has(e.sourceKey)} onChange={(v) => toggle(e.sourceKey, v)}>
                  <span className="tile tile--sm" style={{ background: m.color }}>{m.short}</span>
                  <span style={{ flex: 1, minWidth: 0 }}>
                    {e.browserName} <span className="text-caption">· {e.profileName}</span>
                  </span>
                  <span className="text-caption tabular">{num.format(e.bookmarks)} zakładek</span>
                </Checkbox>
              );
            })}
          </div>

          <AnimatePresence mode="wait">
            {running ? (
              <motion.div key="run" className="callout callout--danger" initial={{ opacity: 0, y: -4 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }} transition={spring.snappy}>
                <XCircle />
                <div><b>Otwarte: {running}.</b> Przeglądarka nadpisałaby przywrócone zakładki przy zamykaniu. Kliknij „Zamknij je i przywróć” – zamknę je, przywrócę kopię i uruchomię je ponownie.</div>
              </motion.div>
            ) : error ? (
              <motion.div key="err" className="callout callout--danger" initial={{ opacity: 0 }} animate={{ opacity: 1 }}><XCircle /><div>{error}</div></motion.div>
            ) : (
              <motion.div key="info" className="callout callout--warning" initial={{ opacity: 0 }} animate={{ opacity: 1 }}>
                <AlertTriangle />
                <div>
                  Przeglądarki muszą być <b>zamknięte</b>. Przed przywróceniem Linkeeper zrobi kopię obecnego stanu, więc będzie można to cofnąć.
                  Jeśli masz włączoną synchronizację konta (Chrome, Edge, Opera, Firefox), serwer synchronizacji może później nadpisać przywrócone zakładki.
                </div>
              </motion.div>
            )}
          </AnimatePresence>
          {!isTauri && <span className="demo-note"><Info /> Podgląd w przeglądarce – przywracanie jest symulowane</span>}
        </>
      )}
    </Dialog>
  );
}
