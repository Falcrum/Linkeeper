import { Info, Monitor, Moon, Palette, Sun } from "lucide-react";
import { useEffect, useState } from "react";
import { Card, Segmented } from "../components/ui";
import { UpdateSettings } from "../components/update/UpdateSettings";
import { AiSettings } from "../components/ai/AiSettings";
import { ExtensionSettings } from "../components/extension/ExtensionSettings";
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

      <ExtensionSettings />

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
        <UpdateSettings currentVersion={info?.version} />
      </Card>
    </div>
  );
}
