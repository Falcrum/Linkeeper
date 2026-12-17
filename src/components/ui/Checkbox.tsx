import { motion } from "motion/react";
import { spring } from "../../lib/motion";

export function Checkbox({ checked, onChange, children }: { checked: boolean; onChange: (v: boolean) => void; children: React.ReactNode }) {
  return (
    <label className="checkbox">
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} />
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
