import { AnimatePresence, motion } from "motion/react";
import { Check, ChevronDown, Copy, FolderOpen, Plug } from "lucide-react";
import { useEffect, useState } from "react";
import { browserMeta } from "../../lib/browsers";
import { EXTENSION_BROWSERS, getExtensionInfo, openExtensionFolder } from "../../lib/extension";
import { useLibrary } from "../../lib/library";
import { spring } from "../../lib/motion";
import type { ExtensionInfo } from "../../lib/types";
import { Badge, Button, Card, Segmented } from "../ui";
import "./extension.css";

const ago = (t: number) => {
  const m = Math.round((Date.now() - t) / 60000);
  return m < 1 ? "przed chwilą" : m < 60 ? `${m} min temu` : m < 1440 ? `${Math.round(m / 60)} godz. temu` : new Date(t).toLocaleDateString("pl-PL");
};

/** Ustawienia → Rozszerzenie przeglądarki: stan i instrukcja instalacji. */
export function ExtensionSettings() {
  const { library } = useLibrary();
  const [info, setInfo] = useState<ExtensionInfo | null>(null);
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState<string | null>(null);

  // Wykryte przeglądarki Chromium – instrukcja dla tych, które użytkownik ma.
  const installed = [...new Set((library?.sources ?? []).map((s) => s.browser).filter((b) => EXTENSION_BROWSERS[b]))];
  const choices = installed.length ? installed : ["chrome", "edge", "opera"];
  const [browser, setBrowser] = useState<string>(choices[0]!);

  useEffect(() => {
    let alive = true;
    const load = () => getExtensionInfo().then((i) => alive && setInfo(i)).catch(() => {});
    load();
    const t = window.setInterval(load, 5000);
    return () => { alive = false; window.clearInterval(t); };
  }, []);

  const connected = (info?.profiles ?? []).map((p) => ({ ...p, source: library?.sources.find((s) => s.key === p.sourceKey) }));
  const page = EXTENSION_BROWSERS[browser]?.page ?? "chrome://extensions";

  const copy = async (text: string) => {
    await navigator.clipboard.writeText(text);
    setCopied(text);
    window.setTimeout(() => setCopied(null), 1500);
  };

  return (
    <>
      <div className="settings-label">Rozszerzenie przeglądarki</div>
      <Card>
        <div className="settings-row">
          <Plug className="settings-row__icon" />
          <div className="settings-row__text">
            <div className="settings-row__title">Linkeeper Connector</div>
            <div className="settings-row__desc">
              Zapisuje zmiany w otwartej przeglądarce Chrome, Edge, Opera, Brave lub Vivaldi – bez zamykania jej i tak, że synchronizacja konta ich nie cofa.
              Firefox go nie potrzebuje.
            </div>
          </div>
          {connected.length ? <Badge tone="success"><Check className="ico-inline" /> działa w {connected.length} {connected.length === 1 ? "profilu" : "profilach"}</Badge> : <Badge>nie zainstalowane</Badge>}
        </div>

        {connected.length > 0 && (
          <div className="ext-profiles">
            {connected.map((p) => {
              const m = browserMeta(p.source?.browser ?? p.sourceKey.split(":")[0]!);
              return (
                <div key={p.sourceKey} className="ext-profile">
                  <span className="tile tile--sm" style={{ background: m.color }}>{m.short}</span>
                  <span>{p.source ? `${p.source.browserName} · ${p.source.profileName}` : p.sourceKey}</span>
                  <span className="text-caption">ostatnio {ago(p.lastSeen)}</span>
                </div>
              );
            })}
          </div>
        )}

        <button className="ext-howto-toggle" onClick={() => setOpen((o) => !o)} aria-expanded={open}>
          {connected.length ? "Zainstaluj w kolejnej przeglądarce" : "Jak zainstalować"}
          <motion.span animate={{ rotate: open ? 180 : 0 }} transition={spring.snappy} style={{ display: "flex" }}><ChevronDown /></motion.span>
        </button>
        <AnimatePresence initial={false}>
          {open && (
            <motion.div className="ext-howto" initial={{ height: 0, opacity: 0 }} animate={{ height: "auto", opacity: 1 }} exit={{ height: 0, opacity: 0 }} transition={spring.gentle}>
              {choices.length > 1 && (
                <Segmented<string>
                  ariaLabel="Przeglądarka"
                  value={browser}
                  onChange={setBrowser}
                  options={choices.map((b) => ({ value: b, label: EXTENSION_BROWSERS[b]!.name }))}
                />
              )}
              <ol className="ext-steps">
                <li>
                  Otwórz w przeglądarce stronę rozszerzeń:
                  <span className="ext-code">
                    <code>{page}</code>
                    <button className="ext-copy" onClick={() => copy(page)} aria-label="Kopiuj adres">{copied === page ? <Check /> : <Copy />}</button>
                  </span>
                </li>
                <li>Włącz <b>Tryb dewelopera</b> (przełącznik w rogu strony).</li>
                <li>
                  Kliknij <b>Załaduj rozpakowane</b> i wskaż folder rozszerzenia:
                  <div className="ext-folder">
                    <Button icon={<FolderOpen />} onClick={openExtensionFolder}>Pokaż folder</Button>
                    {info && (
                      <button className="ext-copy" onClick={() => copy(info.folder)} aria-label="Kopiuj ścieżkę">{copied === info.folder ? <Check /> : <Copy />}</button>
                    )}
                  </div>
                </li>
                <li>Gotowe – w ciągu kilku sekund profil pojawi się wyżej jako połączony. Przy zapisie Linkeeper sam użyje rozszerzenia.</li>
              </ol>
              <div className="text-caption">
                Rozszerzenie nie wysyła danych do internetu – rozmawia tylko z aplikacją Linkeeper na tym komputerze. Wersja ze sklepu Chrome Web Store pojawi się później.
              </div>
            </motion.div>
          )}
        </AnimatePresence>
      </Card>
    </>
  );
}
