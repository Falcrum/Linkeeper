import { AnimatePresence, motion } from "motion/react";
import { AlertCircle, Check, Loader2 } from "lucide-react";
import { browserMeta } from "../lib/browsers";
import { spring } from "../lib/motion";
import type { ScanProgress } from "../lib/types";
import "./scan.css";

/** Lista profili przeglądarek pojawiająca się na żywo podczas skanowania. */
export function ScanPanel({ progress }: { progress: ScanProgress[] }) {
  return (
    <div className="scan-list">
      {progress.length === 0 && <div className="scan-row scan-row--muted"><Loader2 className="spin" /> Szukam przeglądarek…</div>}
      <AnimatePresence initial={false}>
        {progress.map((p) => {
          const m = browserMeta(p.browser);
          return (
            <motion.div
              key={p.key}
              layout
              className="scan-row"
              initial={{ opacity: 0, y: 8, scale: 0.98 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              transition={spring.snappy}
            >
              <span className="tile" style={{ background: m.color }}>{m.short}</span>
              <div className="scan-row__text">
                <div>{p.browserName}</div>
                <div className="text-caption">{p.error ?? `Profil: ${p.profileName}`}</div>
              </div>
              <AnimatePresence mode="wait" initial={false}>
                <motion.span
                  key={p.status}
                  className={`scan-status scan-status--${p.status}`}
                  initial={{ opacity: 0, scale: 0.6 }}
                  animate={{ opacity: 1, scale: 1 }}
                  exit={{ opacity: 0, scale: 0.6 }}
                  transition={spring.bouncy}
                >
                  {p.status === "reading" && <Loader2 className="spin" />}
                  {p.status === "done" && <><span className="tabular">{p.bookmarks}</span><Check /></>}
                  {p.status === "error" && <AlertCircle />}
                </motion.span>
              </AnimatePresence>
            </motion.div>
          );
        })}
      </AnimatePresence>
    </div>
  );
}
