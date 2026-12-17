import { Minus, Search, Square, Copy, X } from "lucide-react";
import { useEffect, useState } from "react";
import { appWindow, isTauri } from "../../lib/tauri";

export function TitleBar({ onSearch }: { onSearch: () => void }) {
  const [maximized, setMaximized] = useState(false);

  useEffect(() => {
    let unlisten: (() => void) | undefined;
    const sync = () => appWindow.isMaximized().then(setMaximized);
    sync();
    appWindow.onResized(sync).then((u) => (unlisten = u));
    return () => unlisten?.();
  }, []);

  return (
    <header className="titlebar" data-tauri-drag-region>
      <div className="titlebar__brand">
        <img src="/logo.svg" alt="" />
        <span>Linkeeper</span>
      </div>
      <div className="titlebar__drag" data-tauri-drag-region />
      <button className="titlebar__search" onClick={onSearch} aria-label="Szukaj (Ctrl+K)">
        <Search />
        Szukaj zakładek, folderów, poleceń…
        <span className="kbd">Ctrl K</span>
      </button>
      <div className="titlebar__drag" data-tauri-drag-region />
      {isTauri && (
        <div className="wincontrols">
          <button onClick={appWindow.minimize} aria-label="Minimalizuj"><Minus /></button>
          <button onClick={appWindow.toggleMaximize} aria-label={maximized ? "Przywróć" : "Maksymalizuj"}>
            {maximized ? <Copy style={{ transform: "scaleX(-1)", width: 14 }} /> : <Square style={{ width: 13 }} />}
          </button>
          <button className="close" onClick={appWindow.close} aria-label="Zamknij"><X /></button>
        </div>
      )}
    </header>
  );
}
