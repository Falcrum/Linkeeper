import { describe, expect, it } from "vitest";
import { applyOps } from "./ops";
import type { BNode, Op, OpRecord } from "./types";

const n = (id: string, parentId: string | null, kind: "url" | "folder", title: string, root: string | null = null, position = 0): BNode => ({
  id, source: "c", parentId, kind, title, url: kind === "url" ? `https://${title}.pl/` : null, urlKey: kind === "url" ? `${title}.pl` : null, dateAdded: 0, position, root,
});
const base: BNode[] = [
  n("c/bar", null, "folder", "Pasek", "toolbar"),
  n("c/other", null, "folder", "Inne", "other"),
  n("c/f1", "c/bar", "folder", "POGODA", null, 0),
  n("c/a1", "c/f1", "url", "meteo", null, 0),
  n("c/a2", "c/f1", "url", "radar", null, 1),
  n("c/a3", "c/bar", "url", "ventusky", null, 1),
];
const rec = (op: Op): OpRecord => ({ seq: 1, label: "x", op, createdAt: 0, undone: false });

describe("applyOps – rename i organize", () => {
  it("zmienia nazwę", () => {
    const out = applyOps(base, [rec({ type: "rename", changes: [{ id: "c/a3", title: " Radar " }] })]);
    expect(out.find((x) => x.id === "c/a3")!.title).toBe("Radar");
  });

  it("używa istniejącego folderu (bez względu na wielkość liter) i tworzy brakujące", () => {
    const out = applyOps(base, [rec({ type: "organize", root: "toolbar", pruneEmpty: true, moves: [
      { id: "c/a1", path: ["Pogoda", "Radary"] }, { id: "c/a3", path: ["Pogoda", "Radary"] },
    ] })]);
    const radary = out.find((x) => x.title === "Radary")!;
    expect(radary.parentId).toBe("c/f1");
    expect(radary.id).toContain("/new:");
    expect(out.filter((x) => x.parentId === radary.id).map((x) => x.id)).toEqual(["c/a1", "c/a3"]);
  });

  it("usuwa tylko opróżnione foldery, a cofnięcie przywraca stan", () => {
    const op = rec({ type: "organize", root: "other", pruneEmpty: true, moves: [{ id: "c/a1", path: ["X"] }, { id: "c/a2", path: ["X"] }] });
    const out = applyOps(base, [op]);
    expect(out.some((x) => x.id === "c/f1")).toBe(false);
    expect(out.find((x) => x.title === "X")!.parentId).toBe("c/other");
    expect(applyOps(base, [{ ...op, undone: true }])).toEqual(base);
  });
});
