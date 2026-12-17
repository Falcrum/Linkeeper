import { motion } from "motion/react";
import { useId } from "react";
import { spring } from "../../lib/motion";

export interface SegmentedOption<T extends string> {
  value: T;
  label: string;
  icon?: React.ReactNode;
}

export function Segmented<T extends string>({
  options, value, onChange, ariaLabel,
}: { options: SegmentedOption<T>[]; value: T; onChange: (v: T) => void; ariaLabel: string }) {
  const id = useId();
  return (
    <div className="segmented" role="radiogroup" aria-label={ariaLabel}>
      {options.map((o) => (
        <button
          key={o.value}
          role="radio"
          aria-checked={value === o.value}
          className="segmented__item"
          onClick={() => onChange(o.value)}
        >
          {value === o.value && (
            <motion.span layoutId={`seg-${id}`} className="segmented__thumb" transition={spring.snappy} />
          )}
          {o.icon}
          {o.label}
        </button>
      ))}
    </div>
  );
}
