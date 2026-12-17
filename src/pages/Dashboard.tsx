import { AnimatePresence, motion } from "motion/react";
import { AlertTriangle, BookMarked, ChevronRight, Copy, FolderTree, Info, Link2Off, PenLine, RefreshCw, ScanSearch, Sparkles } from "lucide-react";
import { useMemo } from "react";
import { ScanPanel } from "../components/ScanPanel";
import { Badge, Button, Card, Progress, Skeleton } from "../components/ui";
import { CountUp } from "../components/ui/CountUp";
import { browserMeta } from "../lib/browsers";
import { useLibrary } from "../lib/library";
import { useLinkCheck } from "../lib/linkcheck";
import { spring, stagger, staggerItem } from "../lib/motion";
import type { RouteId } from "../lib/routes";
import { plural } from "../lib/format";
import { isTauri } from "../lib/tauri";

const pl = new Intl.NumberFormat("pl-PL");

function greeting() {
  const h = new Date().getHours();
  return h < 5 ? "Dobry wieczór" : h < 18 ? "Dzień dobry" : "Dobry wieczór";
}

export function Dashboard({ onNavigate }: { onNavigate: (id: RouteId) => void }) {
  const { library, loading, scanning, progress, lastError, scan } = useLibrary();
  const { counts, results } = useLinkCheck();
  const checked = results.size > 0;

  const browsers = useMemo(() => {
    if (!library) return [];
    const map = new Map<string, { id: string; name: string; profiles: number; bookmarks: number; error: boolean }>();
    const perSource = new Map<string, number>();
    for (const n of library.nodes) if (n.kind === "url") perSource.set(n.source, (perSource.get(n.source) ?? 0) + 1);
    for (const s of library.sources) {
      const b = map.get(s.browser) ?? { id: s.browser, name: s.browserName, profiles: 0, bookmarks: 0, error: false };
      b.profiles++;
      b.bookmarks += perSource.get(s.key) ?? 0;
      b.error ||= !!s.error;
      map.set(s.browser, b);
    }
    return [...map.values()];
  }, [library]);

  if (loading) {
    return (
      <div className="stats" style={{ marginTop: 0 }}>
        {[0, 1, 2, 3].map((i) => <Card key={i} className="stat"><Skeleton width="60%" /><Skeleton width="40%" height={30} /><Skeleton width="50%" height={10} /></Card>)}
      </div>
    );
  }

  const stats = library?.stats;
  const max = Math.max(1, ...browsers.map((b) => b.bookmarks));
  const cards = stats && [
    { label: "Wszystkie zakładki", value: stats.bookmarks, hint: `${pl.format(stats.folders)} ${plural(stats.folders, "folder", "foldery", "folderów")}`, icon: BookMarked, color: "var(--accent)" },
    { label: "Unikalne strony", value: stats.unique, hint: "po scaleniu przeglądarek", icon: Sparkles, color: "var(--success)" },
    { label: "Duplikaty", value: stats.redundant, hint: "zbędnych kopii do scalenia", icon: Copy, color: "var(--warning)" },
    { label: "Martwe linki", value: checked ? counts.dead : null, hint: checked ? `${pl.format(counts.redirect)} ${plural(counts.redirect, "przeniesiona", "przeniesione", "przeniesionych")}` : "jeszcze nie sprawdzone", icon: Link2Off, color: "var(--danger)" },
  ];

  const steps: { id: RouteId; title: string; desc: string; icon: typeof Copy }[] = [
    { id: "library", title: "Przeglądaj bibliotekę", desc: "Wszystkie zakładki w jednym drzewie", icon: BookMarked },
    { id: "duplicates", title: "Scal duplikaty", desc: stats ? `${pl.format(stats.redundant)} zbędnych kopii` : "", icon: Copy },
    { id: "organize", title: "Uporządkuj foldery", desc: "Grupowanie według tematu", icon: FolderTree },
    { id: "rename", title: "Skróć nazwy", desc: "„RADAR POGODOWY | Ventusky” → „Ventusky”", icon: PenLine },
  ];

  const hasData = !!library && !scanning;

  return (
    <motion.div variants={stagger} initial="initial" animate="animate">
      <motion.div variants={staggerItem}>
        <Card className="hero">
          <div className="hero__text">
            <h1 className="hero__title">{greeting()} 👋</h1>
            <p className="hero__sub">
              {scanning
                ? "Czytam zakładki ze wszystkich przeglądarek. Niczego nie zmieniam – to tylko odczyt."
                : library
                  ? `Masz ${pl.format(library.stats.bookmarks)} zakładek w ${browsers.length} ${plural(browsers.length, "przeglądarce", "przeglądarkach", "przeglądarkach")}. Przejdź przez porządki krok po kroku.`
                  : "Zacznij od skanowania – Linkeeper znajdzie wszystkie przeglądarki i ich profile. Skan tylko czyta, niczego nie zmienia."}
            </p>
            {!isTauri && <span className="demo-note"><Info /> Podgląd w przeglądarce – skan pokazuje dane przykładowe</span>}
            {lastError && <span className="demo-note" style={{ color: "var(--danger)" }}><AlertTriangle /> {lastError}</span>}
          </div>
          <div className="hero__actions">
            <Button
              variant={library ? "standard" : "accent"}
              size="lg"
              icon={library ? <RefreshCw className={scanning ? "spin" : ""} /> : <ScanSearch />}
              onClick={scan}
              disabled={scanning}
            >
              {scanning ? "Skanuję…" : library ? "Skanuj ponownie" : "Skanuj przeglądarki"}
            </Button>
          </div>
        </Card>
      </motion.div>

      <AnimatePresence mode="popLayout">
        {scanning && (
          <motion.div key="scan" initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: "auto" }} exit={{ opacity: 0, height: 0 }} transition={spring.gentle} style={{ overflow: "hidden" }}>
            <Card className="panel" style={{ marginTop: "var(--sp-3)" }}>
              <div className="panel__title">Skanowanie</div>
              <ScanPanel progress={progress} />
            </Card>
          </motion.div>
        )}
      </AnimatePresence>

      {hasData && cards && (
        <motion.div variants={stagger} initial="initial" animate="animate">
          <div className="stats">
            {cards.map((s, i) => (
              <motion.div key={s.label} variants={staggerItem}>
                <Card className="stat">
                  <div className="stat__top">
                    <span className="stat__icon" style={{ background: `color-mix(in oklab, ${s.color} 16%, transparent)`, color: s.color }}><s.icon /></span>
                    {s.label}
                  </div>
                  <div className="stat__value">{s.value === null ? "—" : <CountUp value={s.value} delay={0.08 + i * 0.05} />}</div>
                  <div className="stat__hint">{s.hint}</div>
                </Card>
              </motion.div>
            ))}
          </div>

          <div className="grid-2">
            <motion.div variants={staggerItem}>
              <Card className="panel">
                <div className="panel__title">Przeglądarki <Badge>{browsers.length}</Badge></div>
                {browsers.map((b) => {
                  const m = browserMeta(b.id);
                  return (
                    <div className="browser-row" key={b.id}>
                      <span className="tile" style={{ background: m.color }}>{m.short}</span>
                      <div>
                        <div>{b.name}</div>
                        <div className="browser-meta">
                          {b.profiles} {plural(b.profiles, "profil", "profile", "profili")}
                          {b.error && " · błąd odczytu części profili"}
                        </div>
                        <Progress value={b.bookmarks / max} color={m.color} />
                      </div>
                      <div className="browser-count"><CountUp value={b.bookmarks} delay={0.2} /></div>
                    </div>
                  );
                })}
              </Card>
            </motion.div>

            <motion.div variants={staggerItem}>
              <Card className="panel">
                <div className="panel__title">Następne kroki</div>
                <div className="steps">
                  {steps.map((s) => (
                    <Card key={s.id} interactive className="step" onClick={() => onNavigate(s.id)} role="button" tabIndex={0}>
                      <span className="step__icon"><s.icon /></span>
                      <div>
                        <div className="step__title">{s.title}</div>
                        <div className="step__desc">{s.desc}</div>
                      </div>
                      <ChevronRight className="step__chev" />
                    </Card>
                  ))}
                </div>
              </Card>
            </motion.div>
          </div>
        </motion.div>
      )}
    </motion.div>
  );
}
