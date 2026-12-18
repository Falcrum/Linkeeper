import { AnimatePresence, motion } from "motion/react";
import { Loader2, RotateCcw, Sparkles, Square } from "lucide-react";
import { BRIDGE_APPS, loadAiSettings, MODELS } from "../../lib/ai";
import { missingIn, useSuggestions } from "../../lib/suggestions";
import type { BNode } from "../../lib/types";
import { useMemo } from "react";
import { spring } from "../../lib/motion";
import { Button, Card, Progress } from "../ui";

const num = new Intl.NumberFormat("pl-PL");
const usd = new Intl.NumberFormat("pl-PL", { style: "currency", currency: "USD", maximumFractionDigits: 2 });

/** Analiza AI wszystkich (jeszcze nieprzeanalizowanych) zakładek – wspólna dla Nazw i Reorganizacji. */
export function AnalyzeCard({ onSettings, scope, scopeLabel }: { onSettings: () => void; scope?: BNode[]; scopeLabel?: string }) {
  const s = useSuggestions();
  const settings = loadAiSettings();
  // Zakres (np. jeden folder) – liczymy tylko jego strony, jedna na adres.
  const { total, missing } = useMemo(() => {
    if (!scope) return { total: s.unique.length, missing: s.missing.length };
    const keys = new Set(scope.filter((n) => n.kind === "url" && n.urlKey).map((n) => n.urlKey!));
    return { total: keys.size, missing: missingIn(scope, s.proposals).length };
  }, [scope, s.unique.length, s.missing.length, s.proposals]);
  const done = total - missing;
  const where = scopeLabel ? ` w „${scopeLabel}”` : "";
  const via =
    settings.mode === "api"
      ? `przez API · ${MODELS.find((m) => m.id === settings.model)?.label ?? settings.model}`
      : `przez ${BRIDGE_APPS.find((a) => a.id === settings.bridgeApp)?.label ?? "czat"} (jeden plik albo kopiuj–wklej)`;

  return (
    <Card className="analyze">
      <div className="analyze__row">
        <div className="analyze__icon"><Sparkles /></div>
        <div className="analyze__text">
          <div className="analyze__title">
            {total === 0
              ? scope ? `Brak zakładek${where}` : "Najpierw zeskanuj przeglądarki"
              : missing === 0
                ? `Wszystkie ${num.format(total)} stron${where} przeanalizowane`
                : done
                  ? `Przeanalizowano ${num.format(done)} z ${num.format(total)} stron${where}`
                  : `${num.format(total)} stron${where} do przeanalizowania`}
          </div>
          <div className="analyze__desc">
            AI proponuje krótką nazwę i temat każdej strony – {via}.{" "}
            {s.estimate != null && missing > 0 && !scope && <>Szacunkowo {usd.format(Math.max(s.estimate, 0.01))}. </>}
            Nic nie zmienia się bez Twojej zgody.{" "}
            <button className="link" onClick={onSettings}>Zmień sposób</button>
          </div>
        </div>
        {s.running ? (
          <Button icon={<Square />} onClick={s.cancel}>Zatrzymaj</Button>
        ) : missing > 0 ? (
          <Button variant="accent" icon={<Sparkles />} onClick={() => s.analyze(scope)} disabled={!total}>
            {done ? `Dokończ (${num.format(missing)})` : "Przeanalizuj"}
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
