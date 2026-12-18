import { describe, expect, it } from "vitest";
import { batchTag, bridgeFile, bridgePrompt, chunk, parseSuggestions, ParseError } from "./ai";
import type { BNode } from "./types";

const mk = (i: number, title: string, url: string): BNode => ({
  id: `chrome:Default/${i}`, source: "chrome:Default", parentId: null, kind: "url", title, url, urlKey: url, dateAdded: null, position: i, root: null,
});
const nodes = [mk(1, "RADAR POGODOWY | Ventusky", "https://www.ventusky.com/"), mk(2, "Allegro", "https://allegro.pl/moje-allegro")];
const t = batchTag(nodes);

describe("parseSuggestions", () => {
  it("reads a clean JSON answer and maps tagged ids to nodes", () => {
    const r = parseSuggestions(`{"items":[{"id":"${t}2","name":"Allegro – konto","category":"Zakupy","what":"Konto."},{"id":"${t}1","name":"Ventusky","category":"Pogoda / Radary","what":"Mapy pogody."}]}`, nodes);
    expect(r.missing).toBe(0);
    expect(r.suggestions.find((s) => s.nodeId === "chrome:Default/1")?.category).toBe("Pogoda/Radary");
  });

  it("tolerates chat chatter and code fences around the JSON", () => {
    const pasted = `Jasne! Oto wynik:\n\`\`\`json\n{"items":[{"id":"${t}1","name":"Ventusky","category":"Pogoda","what":"x"}]}\n\`\`\`\nDaj znać, jeśli…`;
    const r = parseSuggestions(pasted, nodes);
    expect(r.suggestions).toHaveLength(1);
    expect(r.missing).toBe(1);
  });

  it("ignores unknown and duplicate ids", () => {
    const r = parseSuggestions(`{"items":[{"id":"${t}1","name":"A","category":"","what":""},{"id":"${t}1","name":"B","category":"","what":""},{"id":"${t}9","name":"C","category":"","what":""}]}`, nodes);
    expect(r.suggestions.map((s) => s.name)).toEqual(["A"]);
  });

  it("rejects an answer to a different export instead of mapping numbers to the wrong pages", () => {
    const other = [mk(7, "Inna", "https://inna.pl/"), mk(8, "Druga", "https://druga.pl/")];
    expect(batchTag(other)).not.toBe(t);
    expect(() => parseSuggestions(`{"items":[{"id":"${batchTag(other)}1","name":"Inna","category":"","what":""}]}`, nodes)).toThrow(/inny eksport/);
    expect(() => parseSuggestions('1 | Ventusky | Pogoda\n2 | Allegro | Zakupy', nodes)).toThrow(/inny eksport/);
  });

  it("explains broken input", () => {
    expect(() => parseSuggestions("nie wiem", nodes)).toThrow(ParseError);
    expect(() => parseSuggestions(`{"items":[{"id":"${t}1",`, nodes)).toThrow(ParseError);
    expect(() => parseSuggestions('{"items":[]}', nodes)).toThrow(/porcję/);
  });
});

describe("bridgePrompt", () => {
  it("lists every bookmark with a tagged id and marks the part", () => {
    const p = bridgePrompt(nodes, { index: 1, total: 3 });
    expect(p).toContain("Porcja 2 z 3");
    expect(p).toContain(`"id":"${t}2"`);
    expect(p).toContain("allegro.pl/moje-allegro");
  });

  it("chunks", () => {
    expect(chunk([1, 2, 3, 4, 5], 2)).toEqual([[1, 2], [3, 4], [5]]);
  });
});

describe("most przez jeden plik", () => {
  it("plik ma polecenie i wszystkie zakładki, „|” w tytule nie myli pól, 'only' ogranicza do brakujących", () => {
    const md = bridgeFile(nodes);
    expect(md).toContain(`${t}1 | RADAR POGODOWY ¦ Ventusky | https://www.ventusky.com/`);
    expect(md).toContain(`${t}2 | Allegro | https://allegro.pl/moje-allegro`);
    expect(md).toContain("wszystkie 2 zakładek");
    expect(md).not.toMatch(/"what"/);
    const part = bridgeFile(nodes, new Set([2]));
    expect(part).not.toContain("ventusky");
    expect(part).toContain(`${t}2 | Allegro`);
  });

  it("czyta odpowiedź w liniach, także z blokiem kodu i nazwą zawierającą „|”", () => {
    const answer = `Oto plik:\n\`\`\`\n${t}1 | Ventusky | Pogoda/Radary\n${t}2 | Allegro | konto | Zakupy\n\`\`\`\nGotowe.`;
    const r = parseSuggestions(answer, nodes);
    expect(r.missing).toBe(0);
    expect(r.suggestions.map((s) => [s.name, s.category])).toEqual([["Ventusky", "Pogoda/Radary"], ["Allegro | konto", "Zakupy"]]);
  });
});
