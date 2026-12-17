import { DownloadCloud, Info, Monitor, Moon, Palette, Sun } from "lucide-react";
import { useEffect, useState } from "react";
import { Button, Card, Segmented } from "../components/ui";
import { AiSettings } from "../components/ai/AiSettings";
import { getAppInfo, type AppInfo } from "../lib/tauri";
import { useTheme, type ThemePref } from "../lib/theme";

export function Settings() {
  const { pref, setPref } = useTheme();
  const [info, setInfo] = useState<AppInfo | null>(null);
  useEffect(() => { getAppInfo().then(setInfo); }, []);

  return (
    <div>
      <div className="settings-label">Wygląd</div>
      <Card>
        <div className="settings-row">
          <Palette className="settings-row__icon" />
          <div className="settings-row__text">
            <div className="settings-row__title">Motyw</div>
            <div className="settings-row__desc">Domyślnie zgodny z ustawieniami Windows</div>
          </div>
          <Segmented<ThemePref>
            ariaLabel="Motyw"
            value={pref}
            onChange={setPref}
            options={[
              { value: "system", label: "System", icon: <Monitor /> },
              { value: "light", label: "Jasny", icon: <Sun /> },
              { value: "dark", label: "Ciemny", icon: <Moon /> },
            ]}
          />
        </div>
      </Card>

      <AiSettings />

      <div className="settings-label">Informacje</div>
      <Card>
        <div className="settings-row">
          <Info className="settings-row__icon" />
          <div className="settings-row__text">
            <div className="settings-row__title">{info?.name ?? "…"}</div>
            <div className="settings-row__desc tabular">
              Wersja {info?.version ?? "…"} · {info?.os} {info?.arch}
            </div>
          </div>
        </div>
        <div className="settings-row">
          <DownloadCloud className="settings-row__icon" />
          <div className="settings-row__text">
            <div className="settings-row__title">Aktualizacje</div>
            <div className="settings-row__desc">Automatyczne aktualizacje pojawią się w fazie 5</div>
          </div>
          <Button disabled>Sprawdź aktualizacje</Button>
        </div>
      </Card>
    </div>
  );
}
