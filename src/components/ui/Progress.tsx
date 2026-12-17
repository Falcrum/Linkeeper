import { motion } from "motion/react";
import { spring } from "../../lib/motion";

export function Progress({ value, color }: { value: number; color?: string }) {
  const v = Math.max(0, Math.min(1, value));
  return (
    <div className="progress" role="progressbar" aria-valuenow={Math.round(v * 100)} aria-valuemin={0} aria-valuemax={100}>
      <motion.div
        className="progress__bar"
        style={{ background: color }}
        initial={{ scaleX: 0 }}
        animate={{ scaleX: v }}
        transition={spring.gentle}
      />
    </div>
  );
}
