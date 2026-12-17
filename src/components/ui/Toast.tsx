import { AnimatePresence, motion } from "motion/react";
import { CheckCircle2 } from "lucide-react";
import { createContext, useCallback, useContext, useRef, useState } from "react";
import { spring } from "../../lib/motion";
import { Button } from "./Button";

interface ToastItem { id: number; text: string; actionLabel?: string; onAction?: () => void }
interface ToastApi { show: (t: Omit<ToastItem, "id">) => void }

const Ctx = createContext<ToastApi | null>(null);

export function useToast() {
  const api = useContext(Ctx);
  if (!api) throw new Error("useToast poza ToastProvider");
  return api;
}

export function ToastProvider({ children }: { children: React.ReactNode }) {
  const [items, setItems] = useState<ToastItem[]>([]);
  const nextId = useRef(1);

  const dismiss = useCallback((id: number) => setItems((xs) => xs.filter((x) => x.id !== id)), []);

  const show = useCallback<ToastApi["show"]>((t) => {
    const id = nextId.current++;
    setItems((xs) => [...xs.slice(-2), { ...t, id }]);
    window.setTimeout(() => dismiss(id), 5000);
  }, [dismiss]);

  return (
    <Ctx.Provider value={{ show }}>
      {children}
      <div className="toast-region" aria-live="polite">
        <AnimatePresence initial={false}>
          {items.map((t) => (
            <motion.div
              key={t.id}
              layout
              className="toast"
              initial={{ opacity: 0, y: 24, scale: 0.96 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: 12, scale: 0.98, transition: { duration: 0.14 } }}
              transition={spring.snappy}
            >
              <CheckCircle2 className="toast__icon" />
              <span className="toast__text">{t.text}</span>
              {t.actionLabel && (
                <Button variant="subtle" onClick={() => { t.onAction?.(); dismiss(t.id); }}>
                  {t.actionLabel}
                </Button>
              )}
            </motion.div>
          ))}
        </AnimatePresence>
      </div>
    </Ctx.Provider>
  );
}
