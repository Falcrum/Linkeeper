import { motion } from "motion/react";
import { Card, Skeleton } from "../components/ui";
import { spring } from "../lib/motion";
import type { Route } from "../lib/routes";

export function ComingSoon({ route }: { route: Route }) {
  const Icon = route.icon;
  return (
    <Card className="soon">
      <div>
        <motion.div
          className="soon__icon"
          initial={{ scale: 0.6, rotate: -12, opacity: 0 }}
          animate={{ scale: 1, rotate: 0, opacity: 1 }}
          transition={spring.bouncy}
        >
          <Icon />
        </motion.div>
        <h2 className="soon__title">{route.label} – faza {route.phase}</h2>
        <p className="soon__desc">{route.description}. Ten widok powstanie w fazie {route.phase} planu.</p>
        <div className="soon__skeleton" aria-hidden>
          {[0.9, 0.7, 0.82, 0.6].map((w, i) => (
            <div className="soon__row" key={i}>
              <Skeleton width={28} height={28} radius={8} />
              <div style={{ flex: 1, display: "flex", flexDirection: "column", gap: 6 }}>
                <Skeleton width={`${w * 100}%`} height={12} />
                <Skeleton width={`${w * 55}%`} height={10} />
              </div>
            </div>
          ))}
        </div>
      </div>
    </Card>
  );
}
