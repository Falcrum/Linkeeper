import { AnimatePresence, motion } from "motion/react";
import { Redo2, Undo2 } from "lucide-react";
import { useEffect } from "react";
import { useLibrary } from "../../lib/library";
import { spring } from "../../lib/motion";
import { Button, useToast } from "../ui";

const plural = (n: number) => (n === 1 ? "zmiana" : n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 10 || n % 100 >= 20) ? "zmiany" : "zmian");

/** Pływający pasek: ile zmian czeka na zapis do przeglądarek + cofnij / ponów. Obsługuje Ctrl+Z / Ctrl+Y. */
export function ChangesBar({ onSync }: { onSync: () => void }) {
  const { pending, canRedo, undo, redo } = useLibrary();
  const toast = useToast();

  useEffect(() => {
    const onKey = async (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (t.closest("input, textarea, [contenteditable]")) return;
      if (!(e.ctrlKey || e.metaKey)) return;
      const k = e.key.toLowerCase();
      if (k === "z" && !e.shiftKey) {
        e.preventDefault();
        const l = await undo();
        if (l) toast.show({ text: `Cofnięto: ${l}` });
      } else if (k === "y" || (k === "z" && e.shiftKey)) {
        e.preventDefault();
        const l = await redo();
        if (l) toast.show({ text: `Ponowiono: ${l}` });
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [undo, redo, toast]);

  return (
    <AnimatePresence>
      {(pending.length > 0 || canRedo) && (
        <motion.div className="changes" initial={{ opacity: 0, y: 24, scale: 0.95 }} animate={{ opacity: 1, y: 0, scale: 1 }} exit={{ opacity: 0, y: 24, scale: 0.95 }} transition={spring.bouncy}>
          {pending.length > 0 && <span className="changes__dot" />}
          <span>
            {pending.length > 0 ? <><b className="tabular">{pending.length}</b> {plural(pending.length)} czeka na zapis do przeglądarek</> : "Brak niezapisanych zmian"}
          </span>
          <Button variant="subtle" iconOnly icon={<Undo2 />} aria-label="Cofnij (Ctrl+Z)" title="Cofnij (Ctrl+Z)" disabled={!pending.length} onClick={async () => { const l = await undo(); if (l) toast.show({ text: `Cofnięto: ${l}` }); }} />
          <Button variant="subtle" iconOnly icon={<Redo2 />} aria-label="Ponów (Ctrl+Y)" title="Ponów (Ctrl+Y)" disabled={!canRedo} onClick={async () => { const l = await redo(); if (l) toast.show({ text: `Ponowiono: ${l}` }); }} />
          {pending.length > 0 && <Button variant="accent" onClick={onSync}>Przejrzyj</Button>}
        </motion.div>
      )}
    </AnimatePresence>
  );
}
