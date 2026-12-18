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

  it("w wybranym folderze tworzy tematy wewnątrz niego i nie rusza innych profili", () => {
    const edge = base.map((x) => ({ ...x, id: x.id.replace("c/", "e/"), source: "e", parentId: x.parentId?.replace("c/", "e/") ?? null }));
    const out = applyOps([...base, ...edge], [rec({ type: "organize", root: "toolbar", pruneEmpty: false, base: "c/f1", moves: [
      { id: "c/a1", path: ["Prognozy"] }, { id: "e/a1", path: ["Prognozy"] },
    ] })]);
    const made = out.filter((x) => x.title === "Prognozy");
    expect(made).toHaveLength(1);
    expect(made[0]!.parentId).toBe("c/f1");
    expect(made[0]!.id).toBe("c/new:in:f1:Prognozy");
    expect(out.find((x) => x.id === "e/a1")!.parentId).toBe("e/f1");
  });

  it("usuwa tylko opróżnione foldery, a cofnięcie przywraca stan", () => {
    const op = rec({ type: "organize", root: "other", pruneEmpty: true, moves: [{ id: "c/a1", path: ["X"] }, { id: "c/a2", path: ["X"] }] });
    const out = applyOps(base, [op]);
    expect(out.some((x) => x.id === "c/f1")).toBe(false);
    expect(out.find((x) => x.title === "X")!.parentId).toBe("c/other");
    expect(applyOps(base, [{ ...op, undone: true }])).toEqual(base);
  });
});

describe("missingPages + add", () => {
  it("uzupełnia brakujące strony w innych profilach, w tym samym folderze, bez duplikatów", async () => {
    const { missingPages, addItemsFor } = await import("./duplicates");
    const f: BNode[] = [
      { ...n("f/bar", null, "folder", "Pasek", "toolbar"), source: "f" },
      { ...n("f/menu", null, "folder", "Menu", "menu"), source: "f" },
      { ...n("f/a3", "f/bar", "url", "ventusky", null, 0), source: "f" },
    ];
    const nodes = [...base, ...f];
    const byId = new Map(nodes.map((x) => [x.id, x]));
    const lib = { sources: [], nodes, stats: {} } as unknown as import("./types").Library;
    const pages = missingPages(lib, byId, ["c", "f"]);
    expect(pages.map((p) => p.key).sort()).toEqual(["meteo.pl", "radar.pl"]);
    const meteo = pages.find((p) => p.key === "meteo.pl")!;
    expect(meteo).toMatchObject({ missing: ["f"], root: "toolbar", path: ["POGODA"] });

    const after = applyOps(nodes, [rec({ type: "add", items: addItemsFor(pages) })]);
    const pogoda = after.filter((x) => x.source === "f" && x.title === "POGODA");
    expect(pogoda).toHaveLength(1);
    expect(after.filter((x) => x.source === "f" && x.parentId === pogoda[0].id).map((x) => x.title).sort()).toEqual(["meteo", "radar"]);
    expect(missingPages({ ...lib, nodes: after }, new Map(after.map((x) => [x.id, x])), ["c", "f"])).toEqual([]);
    // Ponowne dodanie nic nie zmienia.
    expect(applyOps(after, [rec({ type: "add", items: addItemsFor(pages) })])).toHaveLength(after.length);
  });
});

describe("zakładki usunięte w przeglądarce", () => {
  it("nie wracają przy uzupełnianiu, a „Usuń wszędzie” obejmuje pozostałe profile", async () => {
    const { missingPages, deletedPages } = await import("./duplicates");
    const f: BNode[] = [
      { ...n("f/bar", null, "folder", "Pasek", "toolbar"), source: "f" },
      { ...n("f/menu", null, "folder", "Menu", "menu"), source: "f" },
      { ...n("f/a3", "f/bar", "url", "ventusky", null, 0), source: "f" },
    ];
    const nodes = [...base, ...f];
    const byId = new Map(nodes.map((x) => [x.id, x]));
    const removals = [{ sourceKey: "f", urlKey: "meteo.pl", title: "meteo", url: "https://meteo.pl/", removedAt: 1 }];
    const lib = { sources: [], nodes, stats: {}, removals } as unknown as import("./types").Library;
    expect(missingPages(lib, byId, ["c", "f"]).map((p) => p.key)).toEqual(["radar.pl"]);
    const del = deletedPages(lib, ["c", "f"]);
    expect(del).toHaveLength(1);
    expect(del[0].copies.map((x) => x.source)).toEqual(["c"]);
    // Profil „c” odznaczony – nie ma czego usuwać.
    expect(deletedPages(lib, ["f"])).toEqual([]);
  });
});
