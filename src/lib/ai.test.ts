import { describe, expect, it } from "vitest";
import { bridgeFile, bridgePrompt, chunk, parseSuggestions, ParseError } from "./ai";
import type { BNode } from "./types";

const mk = (i: number, title: string, url: string): BNode => ({
  id: `chrome:Default/${i}`, source: "chrome:Default", parentId: null, kind: "url", title, url, urlKey: url, dateAdded: null, position: i, root: null,
});
const nodes = [mk(1, "RADAR POGODOWY | Ventusky", "https://www.ventusky.com/"), mk(2, "Allegro", "https://allegro.pl/moje-allegro")];

describe("parseSuggestions", () => {
  it("reads a clean JSON answer and maps short ids to nodes", () => {
    const r = parseSuggestions('{"items":[{"id":"2","name":"Allegro – konto","category":"Zakupy","what":"Konto."},{"id":"1","name":"Ventusky","category":"Pogoda / Radary","what":"Mapy pogody."}]}', nodes);
    expect(r.missing).toBe(0);
    expect(r.suggestions.find((s) => s.nodeId === "chrome:Default/1")?.category).toBe("Pogoda/Radary");
  });

  it("tolerates chat chatter and code fences around the JSON", () => {
    const pasted = 'Jasne! Oto wynik:\n```json\n{"items":[{"id":"1","name":"Ventusky","category":"Pogoda","what":"x"}]}\n```\nDaj znać, jeśli…';
    const r = parseSuggestions(pasted, nodes);
    expect(r.suggestions).toHaveLength(1);
    expect(r.missing).toBe(1);
  });

  it("ignores unknown and duplicate ids", () => {
    const r = parseSuggestions('{"items":[{"id":"1","name":"A","category":"","what":""},{"id":"1","name":"B","category":"","what":""},{"id":"9","name":"C","category":"","what":""}]}', nodes);
    expect(r.suggestions.map((s) => s.name)).toEqual(["A"]);
  });

  it("explains broken input", () => {
    expect(() => parseSuggestions("nie wiem", nodes)).toThrow(ParseError);
    expect(() => parseSuggestions('{"items":[{"id":"1",', nodes)).toThrow(ParseError);
    expect(() => parseSuggestions('{"items":[]}', nodes)).toThrow(/porcję/);
  });
});

describe("bridgePrompt", () => {
  it("lists every bookmark with a short id and marks the part", () => {
    const p = bridgePrompt(nodes, { index: 1, total: 3 });
    expect(p).toContain("Porcja 2 z 3");
    expect(p).toContain('"id":"2"');
    expect(p).toContain("allegro.pl/moje-allegro");
  });

  it("chunks", () => {
    expect(chunk([1, 2, 3, 4, 5], 2)).toEqual([[1, 2], [3, 4], [5]]);
  });
});

describe("most przez jeden plik", () => {
  it("plik ma polecenie i wszystkie zakładki z numerami, a 'only' ogranicza do brakujących", () => {
    const md = bridgeFile(nodes);
    expect(md).toContain("1 | RADAR POGODOWY | Ventusky | https://www.ventusky.com/");
    expect(md).toContain("2 | Allegro | https://allegro.pl/moje-allegro");
    expect(md).toContain("wszystkie 2 zakładek");
    const part = bridgeFile(nodes, new Set([2]));
    expect(part).not.toContain("ventusky");
    expect(part).toContain("2 | Allegro");
  });

  it("czyta odpowiedź w liniach, także z blokiem kodu i nazwą zawierającą „|”", () => {
    const answer = "Oto plik:\n```\n1 | Ventusky | Pogoda/Radary\n2 | Allegro | konto | Zakupy\n```\nGotowe.";
    const r = parseSuggestions(answer, nodes);
    expect(r.missing).toBe(0);
    expect(r.suggestions.map((s) => [s.name, s.category])).toEqual([["Ventusky", "Pogoda/Radary"], ["Allegro | konto", "Zakupy"]]);
  });
});
