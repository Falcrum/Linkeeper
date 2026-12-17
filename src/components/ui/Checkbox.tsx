import { useRef } from "react";
import { motion } from "motion/react";
import { spring } from "../../lib/motion";

/** `onChange` dostaje też informację, czy przy kliknięciu był wciśnięty Shift (zaznaczanie zakresu). */
export function Checkbox({ checked, onChange, children }: { checked: boolean; onChange: (v: boolean, shift: boolean) => void; children: React.ReactNode }) {
  const shift = useRef(false);
  return (
    <label className="checkbox" onMouseDown={(e) => { if (e.shiftKey) e.preventDefault(); }}>
      <input
        type="checkbox"
        checked={checked}
        onClick={(e) => { shift.current = e.shiftKey; }}
        onKeyDown={(e) => { shift.current = e.shiftKey; }}
        onChange={(e) => { onChange(e.target.checked, shift.current); shift.current = false; }}
      />
      <span className={`checkbox__box ${checked ? "checkbox__box--on" : ""}`} aria-hidden>
        <svg viewBox="0 0 16 16">
          <motion.path
            d="M3.5 8.5l3 3 6-7"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.8"
            strokeLinecap="round"
            strokeLinejoin="round"
            initial={false}
            animate={{ pathLength: checked ? 1 : 0, opacity: checked ? 1 : 0 }}
            transition={spring.snappy}
          />
        </svg>
      </span>
      <span className="checkbox__label">{children}</span>
    </label>
  );
}
