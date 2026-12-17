import type { Transition } from "motion/react";

/** Wspólne presety ruchu – dzięki nim cała aplikacja „czuje się” spójnie. */
export const spring = {
  snappy: { type: "spring", stiffness: 520, damping: 38, mass: 0.8 } satisfies Transition,
  gentle: { type: "spring", stiffness: 260, damping: 30 } satisfies Transition,
  bouncy: { type: "spring", stiffness: 420, damping: 22 } satisfies Transition,
};

export const pressable = {
  whileHover: { scale: 1.0 },
  whileTap: { scale: 0.97 },
  transition: spring.snappy,
};

/** Przejście strony: krótki fade + lekki ruch w górę. */
export const pageVariants = {
  initial: { opacity: 0, y: 8, filter: "blur(2px)" },
  animate: { opacity: 1, y: 0, filter: "blur(0px)", transition: { duration: 0.22, ease: [0.16, 1, 0.3, 1] } },
  exit: { opacity: 0, y: -4, transition: { duration: 0.12, ease: [0.65, 0, 0.35, 1] } },
} as const;

/** Kaskadowe wejście dzieci (karty, wiersze listy). */
export const stagger = {
  animate: { transition: { staggerChildren: 0.035, delayChildren: 0.04 } },
};
export const staggerItem = {
  initial: { opacity: 0, y: 10 },
  animate: { opacity: 1, y: 0, transition: spring.gentle },
};
