import { motion, type HTMLMotionProps } from "motion/react";
import { forwardRef } from "react";
import { pressable } from "../../lib/motion";

type Variant = "standard" | "accent" | "subtle";

export interface ButtonProps extends Omit<HTMLMotionProps<"button">, "children"> {
  children?: React.ReactNode;
  variant?: Variant;
  size?: "md" | "lg";
  icon?: React.ReactNode;
  iconOnly?: boolean;
}

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { variant = "standard", size = "md", icon, iconOnly, className = "", children, ...rest },
  ref,
) {
  const cls = [
    "btn",
    variant !== "standard" && `btn--${variant}`,
    size === "lg" && "btn--lg",
    iconOnly && "btn--icon",
    className,
  ].filter(Boolean).join(" ");

  return (
    <motion.button ref={ref} className={cls} {...pressable} {...rest}>
      {icon}
      {!iconOnly && children}
    </motion.button>
  );
});
