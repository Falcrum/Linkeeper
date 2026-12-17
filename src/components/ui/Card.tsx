import { motion, type HTMLMotionProps } from "motion/react";
import { spring } from "../../lib/motion";

export interface CardProps extends HTMLMotionProps<"div"> {
  interactive?: boolean;
}

export function Card({ interactive, className = "", children, ...rest }: CardProps) {
  return (
    <motion.div
      className={`card ${interactive ? "card--interactive" : ""} ${className}`}
      whileHover={interactive ? { y: -2 } : undefined}
      whileTap={interactive ? { scale: 0.985 } : undefined}
      transition={spring.snappy}
      {...rest}
    >
      {children}
    </motion.div>
  );
}
