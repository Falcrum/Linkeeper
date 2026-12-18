import { AnimatePresence, motion } from "motion/react";
import { Check, ClipboardCopy, ClipboardPaste, ExternalLink, FileDown, FileUp, FolderOpen } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { BRIDGE_APPS, BATCH_BRIDGE, BRIDGE_FILE_NAME, bridgeFile, bridgePrompt, chunk, openExternal, parseSuggestions, ParseError, type BridgeApp, type Suggestion } from "../../lib/ai";
import { revealFile, saveTextFile } from "../../lib/tauri";
import { spring } from "../../lib/motion";
import type { BNode } from "../../lib/types";
import { Button, Dialog, Progress, Segmented } from "../ui";
import "./ai.css";

type Mode = "file" | "chunks";
const MODE_KEY = "linkeeper.bridgeMode";

/**
 * Most przez aplikację AI. Dwa sposoby:
 * - jeden plik: zapisujesz plik z zakładkami, dodajesz go w czacie, wczytujesz plik z odpowiedzią,
 * - porcje: dla każdej porcji kopiujesz polecenie i wklejasz odpowiedź.
 */
export function BridgeDialog(props: {
  open: boolean;
  nodes: BNode[];
  app: BridgeApp;
  onClose: () => void;
  onDone: (s: Suggestion[]) => void;
}) {
  const { open, nodes, onClose } = props;
  const meta = BRIDGE_APPS.find((a) => a.id === props.app) ?? BRIDGE_APPS[0];
  const [mode, setModeState] = useState<Mode>(() => (localStorage.getItem(MODE_KEY) as Mode) || (nodes.length > BATCH_BRIDGE * 2 ? "file" : "chunks"));
  const setMode = (m: Mode) => { setModeState(m); localStorage.setItem(MODE_KEY, m); };
  const [footer, setFooter] = useState<React.ReactNode>(null);

  return (
    <Dialog open={open} onClose={onClose} width={600} title={`Most przez ${meta.label}`} footer={footer}>
      {(
        <div style={{ marginBottom: 12 }}>
          <Segmented<Mode>
            ariaLabel="Sposób przekazania zakładek"
            value={mode}
            onChange={setMode}
            options={[
              { value: "file", label: "Jeden plik", icon: <FileDown /> },
              { value: "chunks", label: nodes.length > BATCH_BRIDGE ? `Porcje po ${BATCH_BRIDGE}` : "Wklejanie", icon: <ClipboardCopy /> },
            ]}
          />
        </div>
      )}
      {mode === "file"
        ? <FileBridge {...props} label={meta.label} url={meta.url} setFooter={setFooter} />
        : <ChunkBridge {...props} label={meta.label} url={meta.url} setFooter={setFooter} />}
    </Dialog>
  );
}

type Inner = { open: boolean; nodes: BNode[]; onClose: () => void; onDone: (s: Suggestion[]) => void; label: string; url: string; setFooter: (n: React.ReactNode) => void };

/** Jeden plik z wszystkimi zakładkami i wczytanie pliku (albo kilku części) z odpowiedzią. */
function FileBridge({ open, nodes, onClose, onDone, label, url, setFooter }: Inner) {
  const [saved, setSaved] = useState<string | null>(null);
  const [answer, setAnswer] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [got, setGot] = useState<Map<string, Suggestion>>(new Map());
  const fileInput = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (open) { setSaved(null); setAnswer(""); setError(null); setGot(new Map()); }
  }, [open]);

  const missingIds = useMemo(() => {
    const ids = new Set<number>();
    nodes.forEach((n, i) => { if (!got.has(n.id)) ids.add(i + 1); });
    return ids;
  }, [nodes, got]);

  const save = async (only?: Set<number>) => {
    try {
      const name = only ? BRIDGE_FILE_NAME.replace(".md", `-brakujace-${only.size}.md`) : BRIDGE_FILE_NAME;
      setSaved(await saveTextFile(name, bridgeFile(nodes, only)));
      setError(null);
    } catch (e) {
      setError(`Nie udało się zapisać pliku: ${String(e)}`);
    }
  };

  const take = (text: string) => {
    try {
      const { suggestions } = parseSuggestions(text, nodes);
      setGot((prev) => {
        const n = new Map(prev);
        for (const s of suggestions) n.set(s.nodeId, s);
        return n;
      });
      setAnswer("");
      setError(null);
    } catch (e) {
      setError(e instanceof ParseError ? e.message : String(e));
    }
  };

  const readFiles = async (files: FileList | null) => {
    if (!files?.length) return;
    let text = "";
    for (const f of Array.from(files)) text += `${await f.text()}\n`;
    take(text);
    if (fileInput.current) fileInput.current.value = "";
  };

  const done = got.size;
  useEffect(() => {
    setFooter(
      <>
        <Button onClick={onClose}>Anuluj</Button>
        <Button variant="accent" icon={<Check />} disabled={!done} onClick={() => onDone([...got.values()])}>
          {done && done < nodes.length ? `Zakończ (${done} z ${nodes.length})` : "Gotowe"}
        </Button>
      </>,
    );
  }, [done, got, nodes.length, onClose, onDone, setFooter]);

  return (
    <>
      <ol className="bridge__steps">
        <li className={saved ? "is-done" : ""}>
          <div className="bridge__step-head">
            <span className="bridge__num">{saved ? <Check /> : 1}</span>
            <div>
              <div className="bridge__title">Zapisz plik z zakładkami</div>
              <div className="text-caption">{saved ? saved : `${nodes.length} zakładek i polecenie dla czatu – w folderze Pobrane`}</div>
            </div>
            {saved
              ? <Button icon={<FolderOpen />} onClick={() => void revealFile(saved)}>Pokaż</Button>
              : <Button variant="accent" icon={<FileDown />} onClick={() => void save()}>Zapisz plik</Button>}
          </div>
        </li>
        <li>
          <div className="bridge__step-head">
            <span className="bridge__num">2</span>
            <div>
              <div className="bridge__title">Dodaj go w nowej rozmowie w {label}</div>
              <div className="text-caption">Przeciągnij plik do okna czatu i napisz: „Wykonaj polecenie z pliku”. Poczekaj, aż czat przygotuje plik z odpowiedzią.</div>
            </div>
            <Button icon={<ExternalLink />} onClick={() => openExternal(url)}>Otwórz {label}</Button>
          </div>
        </li>
        <li>
          <div className="bridge__step-head">
            <span className="bridge__num">{done ? <Check /> : 3}</span>
            <div>
              <div className="bridge__title">Wczytaj plik z odpowiedzią</div>
              <div className="text-caption">Pobierz plik od czatu i wybierz go tutaj – możesz zaznaczyć kilka części naraz. Albo wklej odpowiedź poniżej.</div>
            </div>
            <Button variant={done ? "standard" : "accent"} icon={<FileUp />} onClick={() => fileInput.current?.click()}>Wybierz plik…</Button>
            <input ref={fileInput} type="file" accept=".txt,.md,.json,.csv,text/plain" multiple hidden onChange={(e) => void readFiles(e.target.files)} />
          </div>
          <textarea
            className="bridge__answer"
            placeholder="1 | Ventusky | Pogoda/Radary"
            value={answer}
            onChange={(e) => { setAnswer(e.target.value); setError(null); }}
            spellCheck={false}
          />
          {answer.trim() && <div style={{ display: "flex", justifyContent: "flex-end", marginTop: 8 }}><Button icon={<ClipboardPaste />} onClick={() => take(answer)}>Wczytaj wklejoną odpowiedź</Button></div>}
        </li>
      </ol>

      {done > 0 && (
        <div className="bridge__progress" style={{ marginTop: 12 }}>
          <span className="text-secondary tabular">Wczytano propozycje dla {done} z {nodes.length} zakładek</span>
          <Progress value={done / nodes.length} />
          {done < nodes.length && (
            <div className="text-caption" style={{ display: "flex", alignItems: "center", gap: 8, marginTop: 6, flexWrap: "wrap" }}>
              <span>Brakuje {missingIds.size}. Napisz w czacie „kontynuuj” i wczytaj kolejną część – albo</span>
              <Button icon={<FileDown />} onClick={() => void save(missingIds)}>zapisz plik z brakującymi</Button>
            </div>
          )}
        </div>
      )}

      <AnimatePresence>
        {error && (
          <motion.div className="callout callout--danger" initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: "auto" }} exit={{ opacity: 0, height: 0 }}>
            <div>{error}</div>
          </motion.div>
        )}
      </AnimatePresence>
    </>
  );
}

/** Porcje: dla każdej kopiujesz polecenie i wklejasz odpowiedź. */
function ChunkBridge({ open, nodes, onClose, onDone, label, url, setFooter }: Inner) {
  const batches = useMemo(() => chunk(nodes, BATCH_BRIDGE), [nodes]);
  const [part, setPart] = useState(0);
  const [copied, setCopied] = useState(false);
  const [answer, setAnswer] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [collected, setCollected] = useState<Suggestion[]>([]);
  const area = useRef<HTMLTextAreaElement>(null);
  const meta = { label, url };

  useEffect(() => {
    if (open) { setPart(0); setCollected([]); setPartGot(new Map()); setAnswer(""); setError(null); setCopied(false); }
  }, [open]);

  const batch = batches[part] ?? [];
  const prompt = useMemo(() => bridgePrompt(batch, { index: part, total: batches.length }), [batch, part, batches.length]);

  const copy = async () => {
    await navigator.clipboard.writeText(prompt);
    setCopied(true);
  };

  const pasteFromClipboard = async () => {
    try {
      setAnswer(await navigator.clipboard.readText());
      setError(null);
    } catch {
      area.current?.focus();
    }
  };

  // Odpowiedzi na bieżącą porcję – można je wczytywać na raty (czat uciął, „kontynuuj”).
  const [partGot, setPartGot] = useState<Map<string, Suggestion>>(new Map());
  const partMissing = batch.length - partGot.size;

  const advance = (got: Map<string, Suggestion>) => {
    const all = [...collected, ...got.values()];
    if (part + 1 >= batches.length) {
      onDone(all);
      return;
    }
    setCollected(all);
    setPartGot(new Map());
    setPart(part + 1);
    setAnswer("");
    setCopied(false);
    setError(null);
  };

  const accept = () => {
    try {
      const { suggestions } = parseSuggestions(answer, batch);
      const got = new Map(partGot);
      for (const s of suggestions) got.set(s.nodeId, s);
      setAnswer("");
      if (got.size >= batch.length) advance(got);
      else {
        setPartGot(got);
        setError(null);
      }
    } catch (e) {
      setError(e instanceof ParseError ? e.message : String(e));
    }
  };

  const acceptRef = useRef(accept);
  acceptRef.current = accept;
  const advanceRef = useRef(advance);
  advanceRef.current = advance;
  useEffect(() => {
    setFooter(
      <>
        <Button onClick={onClose}>Anuluj</Button>
        {partGot.size > 0 && !answer.trim() && (
          <Button onClick={() => advanceRef.current(partGot)}>{part + 1 < batches.length ? `Dalej bez ${partMissing}` : `Zakończ bez ${partMissing}`}</Button>
        )}
        <Button variant="accent" icon={<Check />} disabled={!answer.trim()} onClick={() => acceptRef.current()}>
          {partGot.size ? "Wczytaj dalszą część" : part + 1 < batches.length ? "Wczytaj i dalej" : "Wczytaj odpowiedź"}
        </Button>
      </>,
    );
  }, [answer, part, batches.length, onClose, setFooter, partGot, partMissing]);

  return (
    <>
      {batches.length > 1 && (
        <div className="bridge__progress">
          <span className="text-secondary tabular">Porcja {part + 1} z {batches.length} · {batch.length} zakładek</span>
          <Progress value={part / batches.length} />
        </div>
      )}

      <AnimatePresence mode="wait" initial={false}>
        <motion.ol key={part} className="bridge__steps" initial={{ opacity: 0, x: 16 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, x: -16 }} transition={spring.gentle}>
          <li className={copied ? "is-done" : ""}>
            <div className="bridge__step-head">
              <span className="bridge__num">{copied ? <Check /> : 1}</span>
              <div>
                <div className="bridge__title">Skopiuj polecenie</div>
                <div className="text-caption">{batch.length} zakładek, ok. {Math.round(prompt.length / 1000)} tys. znaków</div>
              </div>
              <Button variant={copied ? "standard" : "accent"} icon={copied ? <Check /> : <ClipboardCopy />} onClick={copy}>{copied ? "Skopiowano" : "Kopiuj"}</Button>
            </div>
          </li>
          <li>
            <div className="bridge__step-head">
              <span className="bridge__num">2</span>
              <div>
                <div className="bridge__title">Wklej je w nowej rozmowie w {meta.label}</div>
                <div className="text-caption">Ctrl+V i Enter. Poczekaj, aż czat skończy pisać.</div>
              </div>
              <Button icon={<ExternalLink />} onClick={() => openExternal(meta.url)}>Otwórz {meta.label}</Button>
            </div>
          </li>
          <li>
            <div className="bridge__step-head">
              <span className="bridge__num">3</span>
              <div>
                <div className="bridge__title">Skopiuj odpowiedź i wklej ją tutaj</div>
                <div className="text-caption">Całą – Linkeeper sam znajdzie w niej JSON.</div>
              </div>
              <Button icon={<ClipboardPaste />} onClick={pasteFromClipboard}>Wklej</Button>
            </div>
            <textarea
              ref={area}
              className="bridge__answer"
              placeholder='{"items":[{"id":"…","name":"…"}]}'
              value={answer}
              onChange={(e) => { setAnswer(e.target.value); setError(null); }}
              spellCheck={false}
            />
          </li>
        </motion.ol>
      </AnimatePresence>

      {partGot.size > 0 && (
        <div className="callout callout--warning">
          <div>
            <b>Wczytano {partGot.size} z {batch.length}</b> w tej porcji – czat nie odpowiedział na {partMissing}. Napisz w czacie „kontynuuj” i wklej dalszą część
            albo przejdź dalej bez brakujących.
          </div>
        </div>
      )}

      <AnimatePresence>
        {error && (
          <motion.div className="callout callout--danger" initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: "auto" }} exit={{ opacity: 0, height: 0 }}>
            <div>{error}</div>
          </motion.div>
        )}
      </AnimatePresence>
    </>
  );
}
