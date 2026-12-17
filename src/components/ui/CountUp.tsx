import { animate, useMotionValue, useTransform, motion, useReducedMotion } from "motion/react";
import { useEffect } from "react";

const fmt = new Intl.NumberFormat("pl-PL");

/** Liczba „nabijająca się” od zera – drobny detal, który ożywia dashboard. */
export function CountUp({ value, delay = 0 }: { value: number; delay?: number }) {
  const reduce = useReducedMotion();
  const mv = useMotionValue(reduce ? value : 0);
  const text = useTransform(mv, (v) => fmt.format(Math.round(v)));

  useEffect(() => {
    if (reduce) { mv.set(value); return; }
    const c = animate(mv, value, { duration: 0.9, delay, ease: [0.16, 1, 0.3, 1] });
    return () => c.stop();
  }, [value, delay, reduce, mv]);

  return <motion.span className="tabular">{text}</motion.span>;
}
