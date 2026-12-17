import { motion } from "motion/react";
import { Badge } from "../ui";
import { routes, type RouteId } from "../../lib/routes";
import { spring } from "../../lib/motion";
import { useLibrary } from "../../lib/library";
import { useLinkCheck } from "../../lib/linkcheck";

export function Sidebar({ current, onNavigate }: { current: RouteId; onNavigate: (id: RouteId) => void }) {
  const { library } = useLibrary();
  const { counts: links } = useLinkCheck();
  const counts: Partial<Record<RouteId, { n: number; tone: "danger" | "warning" | "accent" | "neutral" }>> = library
    ? {
        library: { n: library.stats.bookmarks, tone: "neutral" },
        duplicates: { n: library.stats.redundant, tone: "warning" },
        deadlinks: { n: links.dead, tone: "danger" },
      }
    : {};

  let lastSection: string | undefined;
  const main = routes.filter((r) => r.id !== "settings");
  const settings = routes.find((r) => r.id === "settings")!;

  const item = (r: (typeof routes)[number]) => {
    const active = r.id === current;
    const Icon = r.icon;
    const c = counts[r.id];
    return (
      <button key={r.id} className="navitem" aria-current={active ? "page" : undefined} onClick={() => onNavigate(r.id)} title={r.label}>
        {active && <motion.span layoutId="nav-pill" className="navitem__pill" transition={spring.snappy} />}
        <motion.span
          style={{ display: "flex" }}
          animate={active ? { scale: [1, 0.86, 1] } : { scale: 1 }}
          transition={{ duration: 0.28, ease: [0.16, 1, 0.3, 1] }}
        >
          <Icon />
        </motion.span>
        <span className="navitem__label">{r.label}</span>
        {c && c.n > 0 && <Badge tone={c.tone}>{c.n.toLocaleString("pl-PL")}</Badge>}
      </button>
    );
  };

  return (
    <nav className="sidebar" aria-label="Nawigacja główna">
      {main.map((r) => {
        const header = r.section && r.section !== lastSection ? <div key={`s-${r.section}`} className="sidebar__section">{r.section}</div> : null;
        lastSection = r.section;
        return [header, item(r)];
      })}
      <div className="sidebar__spacer" />
      {item(settings)}
    </nav>
  );
}
