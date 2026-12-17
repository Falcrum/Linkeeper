import { AnimatePresence, motion } from "motion/react";
import { Bot, Cpu, ExternalLink, KeyRound, MessagesSquare, Sparkles, Trash2, Wand2 } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import {
  aiKey, BRIDGE_APPS, loadAiSettings, MODELS, openExternal, saveAiSettings, suggestViaApi,
  type AiSettings as Settings, type KeyStatus, type Suggestion,
} from "../../lib/ai";
import { domainHue } from "../../lib/browsers";
import { useLibrary } from "../../lib/library";
import { spring } from "../../lib/motion";
import { Badge, Button, Card, Segmented, useToast } from "../ui";
import { BridgeDialog } from "./BridgeDialog";
import "./ai.css";

const SAMPLE = 8;
const usd = new Intl.NumberFormat("pl-PL", { style: "currency", currency: "USD", maximumFractionDigits: 2 });

export function AiSettings() {
  const [s, setS] = useState<Settings>(loadAiSettings);
  const [key, setKey] = useState<KeyStatus | null>(null);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [keyError, setKeyError] = useState<string | null>(null);
  const toast = useToast();

  useEffect(() => { aiKey.status().then(setKey).catch(() => setKey({ configured: false, hint: null })); }, []);
  const update = (p: Partial<Settings>) => setS((x) => { const n = { ...x, ...p }; saveAiSettings(n); return n; });

  const saveKey = async () => {
    setBusy(true);
    setKeyError(null);
    try {
      setKey(await aiKey.set(draft));
      setDraft("");
      toast.show({ text: "Klucz zapisany w Menedżerze poświadczeń Windows" });
    } catch (e) {
      setKeyError(String(e));
    } finally {
      setBusy(false);
    }
  };

  const removeKey = async () => {
    await aiKey.clear();
    setKey({ configured: false, hint: null });
    toast.show({ text: "Klucz usunięty" });
  };

  return (
    <>
      <div className="settings-label">Sztuczna inteligencja</div>
      <Card>
        <div className="settings-row">
          <Sparkles className="settings-row__icon" />
          <div className="settings-row__text">
            <div className="settings-row__title">Sposób działania</div>
            <div className="settings-row__desc">AI proponuje krótkie nazwy i tematy folderów. Nic nie zmienia się bez Twojej zgody.</div>
          </div>
          <Segmented
            ariaLabel="Tryb AI"
            value={s.mode}
            onChange={(mode) => update({ mode })}
            options={[
              { value: "bridge", label: "Aplikacja AI", icon: <MessagesSquare /> },
              { value: "api", label: "Klucz API", icon: <KeyRound /> },
            ]}
          />
        </div>

        <AnimatePresence mode="wait" initial={false}>
          {s.mode === "bridge" ? (
            <motion.div key="bridge" initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: "auto" }} exit={{ opacity: 0, height: 0 }} transition={spring.gentle} style={{ overflow: "hidden" }}>
              <div className="settings-row settings-row--stack">
                <div className="settings-row__text">
                  <div className="settings-row__title">Twoja aplikacja AI</div>
                  <div className="settings-row__desc">
                    Działa na Twojej obecnej subskrypcji, bez klucza. Linkeeper przygotuje polecenie, Ty wklejasz je do czatu, a odpowiedź z powrotem.
                    Duże biblioteki najwygodniej przekazać jednym plikiem: zapisujesz go, dodajesz w czacie, a plik z odpowiedzią wczytujesz z powrotem.
                  </div>
                </div>
                <div className="ai-apps" role="radiogroup" aria-label="Aplikacja AI">
                  {BRIDGE_APPS.map((a) => (
                    <button key={a.id} role="radio" aria-checked={s.bridgeApp === a.id} className="ai-app" onClick={() => update({ bridgeApp: a.id })}>
                      {s.bridgeApp === a.id && <motion.span layoutId="ai-app" className="ai-app__sel" transition={spring.snappy} />}
                      <span className="ai-app__logo" style={{ background: a.color }}>{a.letter}</span>
                      <span>{a.label}</span>
                    </button>
                  ))}
                </div>
              </div>
            </motion.div>
          ) : (
            <motion.div key="api" initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: "auto" }} exit={{ opacity: 0, height: 0 }} transition={spring.gentle} style={{ overflow: "hidden" }}>
              <div className="settings-row">
                <KeyRound className="settings-row__icon" />
                <div className="settings-row__text">
                  <div className="settings-row__title">
                    Klucz API Anthropic {key?.configured ? <Badge tone="success">zapisany · …{key.hint}</Badge> : <Badge>brak</Badge>}
                  </div>
                  <div className="settings-row__desc">
                    Konto API to osobne konto w Claude Console (nie subskrypcja Claude). Płacisz tylko za użycie.
                    Klucz trzymam w Menedżerze poświadczeń Windows – nie trafia do żadnego pliku.
                  </div>
                  {!key?.configured && (
                    <form className="ai-key" onSubmit={(e) => { e.preventDefault(); saveKey(); }}>
                      <input type="password" className="input" placeholder="sk-ant-…" value={draft} onChange={(e) => { setDraft(e.target.value); setKeyError(null); }} autoComplete="off" spellCheck={false} aria-label="Klucz API" />
                      <Button type="submit" variant="accent" disabled={!draft.trim() || busy}>Zapisz</Button>
                    </form>
                  )}
                  {keyError && <div className="ai-key__error">{keyError}</div>}
                </div>
                {key?.configured
                  ? <Button variant="subtle" icon={<Trash2 />} onClick={removeKey}>Usuń</Button>
                  : <Button icon={<ExternalLink />} onClick={() => openExternal("https://platform.claude.com/settings/keys")}>Utwórz klucz</Button>}
              </div>
              <div className="settings-row">
                <Cpu className="settings-row__icon" />
                <div className="settings-row__text">
                  <div className="settings-row__title">Model</div>
                  <div className="settings-row__desc">
                    {MODELS.find((m) => m.id === s.model)?.hint} · ok. {usd.format(MODELS.find((m) => m.id === s.model)!.costPer1000)} za 1000 zakładek
                  </div>
                </div>
                <Segmented ariaLabel="Model" value={s.model} onChange={(model) => update({ model })} options={MODELS.map((m) => ({ value: m.id, label: m.label }))} />
              </div>
            </motion.div>
          )}
        </AnimatePresence>
      </Card>

      <AiTry settings={s} keyReady={!!key?.configured} />
    </>
  );
}

/** Próba na kilku zakładkach – pokazuje, jak działa wybrany tryb, bez zmieniania czegokolwiek. */
function AiTry({ settings, keyReady }: { settings: Settings; keyReady: boolean }) {
  const { library } = useLibrary();
  const [results, setResults] = useState<Suggestion[] | null>(null);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [bridgeOpen, setBridgeOpen] = useState(false);
  const [usage, setUsage] = useState<string | null>(null);

  const sample = useMemo(() => {
    const urls = library?.nodes.filter((n) => n.kind === "url" && n.url) ?? [];
    const seen = new Set<string>();
    return urls.filter((n) => n.urlKey && !seen.has(n.urlKey) && seen.add(n.urlKey)).slice(0, SAMPLE);
  }, [library]);
  const byId = useMemo(() => new Map(sample.map((n) => [n.id, n])), [sample]);

  const run = async () => {
    setError(null);
    setResults(null);
    setUsage(null);
    if (settings.mode === "bridge") { setBridgeOpen(true); return; }
    setRunning(true);
    try {
      const r = await suggestViaApi(sample, settings.model);
      setResults(r.suggestions);
      if (r.usage.input) setUsage(`${r.usage.model} · ${r.usage.input} + ${r.usage.output} tokenów`);
    } catch (e) {
      setError(String(e));
    } finally {
      setRunning(false);
    }
  };

  const disabled = !sample.length || running || (settings.mode === "api" && !keyReady);
  const appLabel = BRIDGE_APPS.find((a) => a.id === settings.bridgeApp)?.label;

  return (
    <Card className="ai-try">
      <div className="settings-row">
        <Wand2 className="settings-row__icon" />
        <div className="settings-row__text">
          <div className="settings-row__title">Wypróbuj na {SAMPLE} zakładkach</div>
          <div className="settings-row__desc">
            {!sample.length ? "Najpierw zeskanuj przeglądarki." : settings.mode === "api" && !keyReady ? "Dodaj klucz API powyżej." : "Tylko podgląd propozycji – biblioteka się nie zmieni."}
          </div>
        </div>
        <Button variant="accent" icon={settings.mode === "api" ? <Bot /> : <MessagesSquare />} disabled={disabled} onClick={run}>
          {running ? "Pytam Claude…" : settings.mode === "api" ? "Zapytaj Claude" : `Przez ${appLabel}`}
        </Button>
      </div>

      {running && (
        <div className="ai-results">
          {sample.map((n) => <div key={n.id} className="ai-result ai-result--loading"><div className="skeleton" style={{ width: "40%" }} /><div className="skeleton" style={{ width: "25%" }} /></div>)}
        </div>
      )}
      {error && <div className="callout callout--danger" style={{ margin: "0 var(--sp-5) var(--sp-4)" }}><div>{error}</div></div>}
      {results && (
        <div className="ai-results">
          {results.map((r, i) => {
            const n = byId.get(r.nodeId);
            return (
              <motion.div key={r.nodeId} className="ai-result" initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} transition={{ ...spring.gentle, delay: i * 0.04 }}>
                <span className="row__icon" style={{ background: `oklch(0.62 0.14 ${domainHue(r.name)})` }}>{r.name[0]?.toUpperCase()}</span>
                <div className="ai-result__text">
                  <div className="ai-result__before" title={n?.title}>{n?.title || n?.url}</div>
                  <div className="ai-result__after"><b>{r.name}</b> <span className="text-caption">— {r.what}</span></div>
                </div>
                <Badge tone="accent">{r.category}</Badge>
              </motion.div>
            );
          })}
          {usage && <div className="text-caption ai-usage">{usage}</div>}
        </div>
      )}

      <BridgeDialog
        open={bridgeOpen}
        nodes={sample}
        app={settings.bridgeApp}
        onClose={() => setBridgeOpen(false)}
        onDone={(s) => { setBridgeOpen(false); setResults(s); }}
      />
    </Card>
  );
}
