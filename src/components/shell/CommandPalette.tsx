import { AnimatePresence, motion } from "motion/react";
import { CornerDownLeft, Search } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { routes, type RouteId } from "../../lib/routes";
import { spring } from "../../lib/motion";
import "./palette.css";

const norm = (s: string) => s.toLocaleLowerCase("pl").normalize("NFD").replace(/\p{M}/gu, "");

export function CommandPalette({ open, onClose, onNavigate }: {
  open: boolean; onClose: () => void; onNavigate: (id: RouteId) => void;
}) {
  const [q, setQ] = useState("");
  const [sel, setSel] = useState(0);
  const input = useRef<HTMLInputElement>(null);

  const items = useMemo(() => {
    const n = norm(q.trim());
    return routes.filter((r) => !n || norm(`${r.label} ${r.description}`).includes(n));
  }, [q]);

  useEffect(() => { if (open) { setQ(""); setSel(0); requestAnimationFrame(() => input.current?.focus()); } }, [open]);
  useEffect(() => setSel(0), [q]);

  const run = (id: RouteId) => { onNavigate(id); onClose(); };

  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === "ArrowDown") { e.preventDefault(); setSel((s) => Math.min(items.length - 1, s + 1)); }
    else if (e.key === "ArrowUp") { e.preventDefault(); setSel((s) => Math.max(0, s - 1)); }
    else if (e.key === "Enter" && items[sel]) run(items[sel].id);
    else if (e.key === "Escape") onClose();
  };

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          className="palette-backdrop"
          initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0, transition: { duration: 0.1 } }}
          transition={{ duration: 0.15 }}
          onMouseDown={onClose}
        >
          <motion.div
            className="palette" role="dialog" aria-label="Paleta poleceń"
            initial={{ opacity: 0, scale: 0.96, y: -8 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.98, y: -4, transition: { duration: 0.1 } }}
            transition={spring.snappy}
            onMouseDown={(e) => e.stopPropagation()}
            onKeyDown={onKey}
          >
            <div className="palette__input">
              <Search />
              <input ref={input} value={q} onChange={(e) => setQ(e.target.value)} placeholder="Przejdź do… (wkrótce też: szukaj zakładek)" />
            </div>
            <div className="palette__list" role="listbox">
              {items.length === 0 && <div className="palette__empty">Brak wyników dla „{q}”</div>}
              {items.map((r, i) => (
                <button
                  key={r.id}
                  role="option"
                  aria-selected={i === sel}
                  className="palette__item"
                  onMouseMove={() => setSel(i)}
                  onClick={() => run(r.id)}
                >
                  {i === sel && <motion.span layoutId="palette-sel" className="palette__sel" transition={spring.snappy} />}
                  <r.icon />
                  <span className="palette__label">{r.label}</span>
                  <span className="palette__desc">{r.description}</span>
                  {i === sel && <CornerDownLeft className="palette__enter" />}
                </button>
              ))}
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
