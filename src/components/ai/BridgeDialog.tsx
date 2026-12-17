import { AnimatePresence, motion } from "motion/react";
import { Check, ClipboardCopy, ClipboardPaste, ExternalLink } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { BRIDGE_APPS, BATCH_BRIDGE, bridgePrompt, chunk, openExternal, parseSuggestions, ParseError, type BridgeApp, type Suggestion } from "../../lib/ai";
import { spring } from "../../lib/motion";
import type { BNode } from "../../lib/types";
import { Button, Dialog, Progress } from "../ui";
import "./ai.css";

/**
 * Most przez aplikację AI: dla każdej porcji zakładek
 * 1) kopiujesz polecenie, 2) wklejasz je w czacie, 3) wklejasz odpowiedź tutaj.
 */
export function BridgeDialog({ open, nodes, app, onClose, onDone }: {
  open: boolean;
  nodes: BNode[];
  app: BridgeApp;
  onClose: () => void;
  onDone: (s: Suggestion[]) => void;
}) {
  const batches = useMemo(() => chunk(nodes, BATCH_BRIDGE), [nodes]);
  const [part, setPart] = useState(0);
  const [copied, setCopied] = useState(false);
  const [answer, setAnswer] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [collected, setCollected] = useState<Suggestion[]>([]);
  const area = useRef<HTMLTextAreaElement>(null);
  const meta = BRIDGE_APPS.find((a) => a.id === app) ?? BRIDGE_APPS[0];

  useEffect(() => {
    if (open) { setPart(0); setCollected([]); setAnswer(""); setError(null); setCopied(false); }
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

  const accept = () => {
    try {
      const { suggestions } = parseSuggestions(answer, batch);
      const all = [...collected, ...suggestions];
      if (part + 1 >= batches.length) {
        onDone(all);
        return;
      }
      setCollected(all);
      setPart(part + 1);
      setAnswer("");
      setCopied(false);
      setError(null);
    } catch (e) {
      setError(e instanceof ParseError ? e.message : String(e));
    }
  };

  return (
    <Dialog
      open={open}
      onClose={onClose}
      width={600}
      title={`Most przez ${meta.label}`}
      footer={
        <>
          <Button onClick={onClose}>Anuluj</Button>
          <Button variant="accent" icon={<Check />} disabled={!answer.trim()} onClick={accept}>
            {part + 1 < batches.length ? "Wczytaj i dalej" : "Wczytaj odpowiedź"}
          </Button>
        </>
      }
    >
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
              placeholder='{"items":[{"id":"1","name":"…"}]}'
              value={answer}
              onChange={(e) => { setAnswer(e.target.value); setError(null); }}
              spellCheck={false}
            />
          </li>
        </motion.ol>
      </AnimatePresence>

      <AnimatePresence>
        {error && (
          <motion.div className="callout callout--danger" initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: "auto" }} exit={{ opacity: 0, height: 0 }}>
            <div>{error}</div>
          </motion.div>
        )}
      </AnimatePresence>
    </Dialog>
  );
}
