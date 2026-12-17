import { AnimatePresence, motion } from "motion/react";
import { useEffect } from "react";
import { createPortal } from "react-dom";
import { spring } from "../../lib/motion";

export function Dialog({ open, onClose, title, children, footer, width = 520 }: {
  open: boolean;
  onClose: () => void;
  title: string;
  children: React.ReactNode;
  footer?: React.ReactNode;
  width?: number;
}) {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  // Portal do <body>: rodzic z backdrop-filter/transform (np. karta) inaczej przycina i przykrywa okno.
  return createPortal(
    <AnimatePresence>
      {open && (
        <motion.div
          className="dialog-backdrop"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0, transition: { duration: 0.12 } }}
          onMouseDown={onClose}
        >
          <motion.div
            className="dialog"
            role="dialog"
            aria-modal
            aria-label={title}
            style={{ width }}
            initial={{ opacity: 0, scale: 0.94, y: 10 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.97, transition: { duration: 0.12 } }}
            transition={spring.snappy}
            onMouseDown={(e) => e.stopPropagation()}
          >
            <div className="dialog__body">
              <h2 className="dialog__title">{title}</h2>
              {children}
            </div>
            {footer && <div className="dialog__footer">{footer}</div>}
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>,
    document.body,
  );
}
