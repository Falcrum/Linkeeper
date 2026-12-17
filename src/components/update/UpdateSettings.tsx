import { AnimatePresence, motion } from "motion/react";
import { AlertCircle, CheckCircle2, DownloadCloud, Loader2, RefreshCw, Rocket } from "lucide-react";
import { Badge, Button, Checkbox, Progress } from "../ui";
import { useUpdater } from "../../lib/updater";
import { spring } from "../../lib/motion";
import "./update.css";

const time = new Intl.DateTimeFormat("pl-PL", { hour: "2-digit", minute: "2-digit" });

/** Wiersz „Aktualizacje” w Ustawieniach. */
export function UpdateSettings({ currentVersion }: { currentVersion?: string }) {
  const u = useUpdater();
  const working = u.status === "checking" || u.status === "downloading" || u.status === "installing";

  const desc = (() => {
    switch (u.status) {
      case "checking": return "Sprawdzam…";
      case "none": return `Masz najnowszą wersję${u.checkedAt ? ` · sprawdzono o ${time.format(u.checkedAt)}` : ""}`;
      case "available": return `Dostępna wersja ${u.version} (masz ${currentVersion ?? "starszą"})`;
      case "downloading": return `Pobieram wersję ${u.version}…`;
      case "installing": return "Instaluję – Linkeeper uruchomi się ponownie";
      case "error": return u.error ?? "Nie udało się sprawdzić aktualizacji";
      default: return "Aktualizacje są podpisane – instaluję tylko wersje wydane przez Falcrum";
    }
  })();

  return (
    <>
      <div className="settings-row">
        <DownloadCloud className="settings-row__icon" />
        <div className="settings-row__text">
          <div className="settings-row__title">
            Aktualizacje {u.status === "available" && <Badge tone="accent">nowa wersja</Badge>}
          </div>
          <AnimatePresence mode="wait" initial={false}>
            <motion.div
              key={u.status}
              className={`settings-row__desc ${u.status === "error" ? "update-error" : ""}`}
              initial={{ opacity: 0, y: 3 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -3 }}
              transition={{ duration: 0.15 }}
            >
              {u.status === "none" && <CheckCircle2 className="ico-inline update-ok" />}
              {u.status === "error" && <AlertCircle className="ico-inline" />}
              {desc}
            </motion.div>
          </AnimatePresence>
        </div>
        {u.status === "available" ? (
          <Button variant="accent" icon={<Rocket />} onClick={u.install}>Zainstaluj i uruchom ponownie</Button>
        ) : (
          <Button
            icon={working ? <Loader2 className="spin" /> : <RefreshCw />}
            disabled={working}
            onClick={() => u.check()}
          >
            Sprawdź teraz
          </Button>
        )}
      </div>

      <AnimatePresence initial={false}>
        {(u.status === "available" || u.status === "downloading" || u.status === "installing") && (
          <motion.div
            className="update-panel"
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: "auto", opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={spring.gentle}
          >
            <div className="update-panel__inner">
              {u.notes && (
                <>
                  <div className="update-panel__label">Co nowego w {u.version}</div>
                  <div className="update-panel__notes">{u.notes}</div>
                </>
              )}
              {(u.status === "downloading" || u.status === "installing") && (
                <div className="update-panel__progress">
                  <Progress value={u.progress ?? 0.05} />
                  <span className="text-caption tabular">{u.progress != null ? `${Math.round(u.progress * 100)}%` : "…"}</span>
                </div>
              )}
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      <div className="settings-row">
        <span className="settings-row__icon" />
        <div className="settings-row__text">
          <Checkbox checked={u.auto} onChange={u.setAuto}>Sprawdzaj przy uruchomieniu</Checkbox>
        </div>
      </div>
    </>
  );
}
