import { AnimatePresence, motion } from "motion/react";
import { Loader2, RotateCcw, Sparkles, Square } from "lucide-react";
import { BRIDGE_APPS, loadAiSettings, MODELS } from "../../lib/ai";
import { useSuggestions } from "../../lib/suggestions";
import { spring } from "../../lib/motion";
import { Button, Card, Progress } from "../ui";

const num = new Intl.NumberFormat("pl-PL");
const usd = new Intl.NumberFormat("pl-PL", { style: "currency", currency: "USD", maximumFractionDigits: 2 });

/** Analiza AI wszystkich (jeszcze nieprzeanalizowanych) zakładek – wspólna dla Nazw i Reorganizacji. */
export function AnalyzeCard({ onSettings }: { onSettings: () => void }) {
  const s = useSuggestions();
  const settings = loadAiSettings();
  const done = s.unique.length - s.missing.length;
  const via =
    settings.mode === "api"
      ? `przez API · ${MODELS.find((m) => m.id === settings.model)?.label ?? settings.model}`
      : `przez ${BRIDGE_APPS.find((a) => a.id === settings.bridgeApp)?.label ?? "czat"} (kopiuj–wklej, po ${80} na raz)`;

  return (
    <Card className="analyze">
      <div className="analyze__row">
        <div className="analyze__icon"><Sparkles /></div>
        <div className="analyze__text">
          <div className="analyze__title">
            {s.unique.length === 0
              ? "Najpierw zeskanuj przeglądarki"
              : s.missing.length === 0
                ? `Wszystkie ${num.format(s.unique.length)} stron przeanalizowane`
                : done
                  ? `Przeanalizowano ${num.format(done)} z ${num.format(s.unique.length)} stron`
                  : `${num.format(s.unique.length)} stron do przeanalizowania`}
          </div>
          <div className="analyze__desc">
            AI proponuje krótką nazwę i temat każdej strony – {via}.{" "}
            {s.estimate != null && s.missing.length > 0 && <>Szacunkowo {usd.format(Math.max(s.estimate, 0.01))}. </>}
            Nic nie zmienia się bez Twojej zgody.{" "}
            <button className="link" onClick={onSettings}>Zmień sposób</button>
          </div>
        </div>
        {s.running ? (
          <Button icon={<Square />} onClick={s.cancel}>Zatrzymaj</Button>
        ) : s.missing.length > 0 ? (
          <Button variant="accent" icon={<Sparkles />} onClick={s.analyze} disabled={!s.unique.length}>
            {done ? `Dokończ (${num.format(s.missing.length)})` : "Przeanalizuj"}
          </Button>
        ) : done > 0 ? (
          <Button variant="subtle" icon={<RotateCcw />} onClick={s.clear}>Od nowa</Button>
        ) : null}
      </div>
      <AnimatePresence>
        {s.progress && (
          <motion.div className="analyze__progress" initial={{ height: 0, opacity: 0 }} animate={{ height: "auto", opacity: 1 }} exit={{ height: 0, opacity: 0 }} transition={spring.gentle}>
            <Progress value={s.progress.done / Math.max(1, s.progress.total)} />
            <span className="text-caption tabular"><Loader2 className="spin ico-inline" /> {num.format(s.progress.done)} / {num.format(s.progress.total)}</span>
          </motion.div>
        )}
      </AnimatePresence>
      {s.error && <div className="callout callout--danger" style={{ marginTop: 12 }}><div>{s.error}</div></div>}
    </Card>
  );
}
