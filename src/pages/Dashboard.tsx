import { motion } from "motion/react";
import { BookMarked, ChevronRight, Copy, FolderTree, Info, Link2Off, PenLine, ScanSearch, Sparkles } from "lucide-react";
import { Badge, Button, Card, Progress, useToast } from "../components/ui";
import { CountUp } from "../components/ui/CountUp";
import { demoBrowsers, demoStats } from "../lib/demo";
import { stagger, staggerItem } from "../lib/motion";
import type { RouteId } from "../lib/routes";

const stats = [
  { label: "Wszystkie zakładki", value: demoStats.total, hint: `${demoStats.folders} folderów`, icon: BookMarked, color: "var(--accent)" },
  { label: "Unikalne strony", value: demoStats.unique, hint: "po scaleniu przeglądarek", icon: Sparkles, color: "var(--success)" },
  { label: "Duplikaty", value: demoStats.duplicates, hint: "do scalenia", icon: Copy, color: "var(--warning)" },
  { label: "Martwe linki", value: demoStats.dead, hint: "do sprawdzenia", icon: Link2Off, color: "var(--danger)" },
];

const steps: { id: RouteId; title: string; desc: string; icon: typeof Copy }[] = [
  { id: "duplicates", title: "Scal duplikaty", desc: `${demoStats.duplicates} stron zapisanych kilka razy`, icon: Copy },
  { id: "deadlinks", title: "Usuń martwe linki", desc: `${demoStats.dead} stron nie odpowiada`, icon: Link2Off },
  { id: "organize", title: "Uporządkuj foldery", desc: "Grupowanie według tematu", icon: FolderTree },
  { id: "rename", title: "Skróć nazwy", desc: "Np. „RADAR POGODOWY | Ventusky” → „Ventusky”", icon: PenLine },
];

export function Dashboard({ onNavigate }: { onNavigate: (id: RouteId) => void }) {
  const toast = useToast();
  const max = Math.max(...demoBrowsers.map((b) => b.bookmarks));

  return (
    <motion.div variants={stagger} initial="initial" animate="animate">
      <motion.div variants={staggerItem}>
        <Card className="hero">
          <div className="hero__text">
            <h1 className="hero__title">Dzień dobry 👋</h1>
            <p className="hero__sub">
              Znalazłem {demoBrowsers.length} przeglądarki z {new Intl.NumberFormat("pl-PL").format(demoStats.total)} zakładkami.
              Zacznij od skanowania, a potem przejdź przez porządki krok po kroku.
            </p>
            <span className="demo-note"><Info /> Dane przykładowe – prawdziwe skanowanie pojawi się w fazie 1</span>
          </div>
          <div className="hero__actions">
            <Button
              variant="accent"
              size="lg"
              icon={<ScanSearch />}
              onClick={() => toast.show({ text: "Skanowanie przeglądarek będzie dostępne w fazie 1", actionLabel: "OK" })}
            >
              Skanuj przeglądarki
            </Button>
          </div>
        </Card>
      </motion.div>

      <div className="stats">
        {stats.map((s, i) => (
          <motion.div key={s.label} variants={staggerItem}>
            <Card className="stat">
              <div className="stat__top">
                <span className="stat__icon" style={{ background: `color-mix(in oklab, ${s.color} 16%, transparent)`, color: s.color }}>
                  <s.icon />
                </span>
                {s.label}
              </div>
              <div className="stat__value"><CountUp value={s.value} delay={0.08 + i * 0.05} /></div>
              <div className="stat__hint">{s.hint}</div>
            </Card>
          </motion.div>
        ))}
      </div>

      <div className="grid-2">
        <motion.div variants={staggerItem}>
          <Card className="panel">
            <div className="panel__title">Przeglądarki <Badge>{demoBrowsers.length}</Badge></div>
            {demoBrowsers.map((b) => (
              <div className="browser-row" key={b.id}>
                <span className="browser-dot" style={{ background: b.color }}>{b.name.split(" ").pop()![0]}</span>
                <div>
                  <div>{b.name}</div>
                  <div className="browser-meta">
                    {b.profiles} {b.profiles === 1 ? "profil" : "profile"} · {b.sync ? "Sync włączony" : "bez synchronizacji"}
                  </div>
                  <Progress value={b.bookmarks / max} color={b.color} />
                </div>
                <div className="browser-count"><CountUp value={b.bookmarks} delay={0.2} /></div>
              </div>
            ))}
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
  );
}
