import { describe, expect, it } from "vitest";
import { analyze, applyRemovals, pickKeeper, removalFor } from "./duplicates";
import type { BNode, Library } from "./types";

let n = 0;
function node(p: Partial<BNode>): BNode {
  n++;
  return { id: `n${n}`, source: "chrome:Default", parentId: null, kind: "url", title: "", url: null, urlKey: null, dateAdded: null, position: 0, root: null, ...p };
}

function lib(nodes: BNode[]): Library {
  return { sources: [], nodes, ops: [], removals: [], stats: { sources: 0, bookmarks: 0, folders: 0, unique: 0, duplicates: 0, redundant: 0 } };
}

function setup() {
  const bar = node({ kind: "folder", title: "Pasek", root: "toolbar" });
  const other = node({ kind: "folder", title: "Inne", root: "other" });
  const pogoda = node({ kind: "folder", title: "POGODA", parentId: bar.id });
  const ffBar = node({ kind: "folder", title: "Pasek", root: "toolbar", source: "firefox:p" });
  const v1 = node({ title: "RADAR | Ventusky", url: "https://www.ventusky.com/", urlKey: "ventusky.com", parentId: pogoda.id, dateAdded: 200 });
  const v2 = node({ title: "Ventusky", url: "http://ventusky.com", urlKey: "ventusky.com", parentId: other.id, dateAdded: 100 });
  const v3 = node({ title: "Ventusky", url: "https://ventusky.com", urlKey: "ventusky.com", parentId: ffBar.id, source: "firefox:p" });
  const m1 = node({ title: "meteo", url: "https://meteo.pl/", urlKey: "meteo.pl", parentId: pogoda.id });
  const m2 = node({ title: "meteo", url: "https://meteo.pl/", urlKey: "meteo.pl", parentId: ffBar.id, source: "firefox:p" });
  const y1 = node({ title: "YouTube – muzyka", url: "https://youtube.com/watch?v=1", urlKey: "youtube.com/watch?v=1", parentId: other.id });
  const y2 = node({ title: "YouTube – muzyka", url: "https://youtube.com/watch?v=2", urlKey: "youtube.com/watch?v=2", parentId: other.id });
  const nodes = [bar, other, pogoda, ffBar, v1, v2, v3, m1, m2, y1, y2];
  return { nodes, byId: new Map(nodes.map((x) => [x.id, x])), v1, v2, v3, pogoda };
}

describe("analyze", () => {
  it("splits same-profile, cross-browser and similar groups", () => {
    const { nodes, byId, v1, v2 } = setup();
    const a = analyze(lib(nodes), byId);
    expect(a.same).toHaveLength(1);
    expect(a.same[0].items).toHaveLength(3);
    // Zostaje kopia z podfolderu POGODA, mimo że druga jest starsza.
    expect(a.same[0].remove).toEqual([v2.id]);
    expect(a.same[0].remove).not.toContain(v1.id);
    // Kopie w różnych folderach (POGODA i Inne) – nie liczą się do hurtowego scalania.
    expect(a.same[0].spread).toBe(true);
    expect(a.removable).toBe(0);
    expect(a.spread).toBe(1);
    expect(a.cross.map((g) => g.key)).toEqual(["meteo.pl"]);
    expect(a.similar).toHaveLength(1);
    expect(a.similar[0].items).toHaveLength(2);
  });

  it("copies in the same folder are merged in bulk", () => {
    const { nodes, byId, pogoda } = setup();
    const extra = node({ title: "meteo", url: "https://meteo.pl/#", urlKey: "meteo.pl", parentId: pogoda.id });
    const a = analyze(lib([...nodes, extra]), byId);
    const g = a.same.find((x) => x.key === "meteo.pl")!;
    expect(g.spread).toBe(false);
    expect(a.removable).toBe(1);
    expect(a.same[0]!.key).toBe("meteo.pl");
  });

  it("respects a user-chosen keeper", () => {
    const { nodes, byId, v1, v2 } = setup();
    const g = analyze(lib(nodes), byId).same[0];
    expect(removalFor(g.items, { "chrome:Default": v2.id })).toEqual([v1.id]);
  });

  it("prefers titled, then oldest when depth is equal", () => {
    const a = { node: node({ title: "", dateAdded: 1 }), path: ["X", "Y"] };
    const b = { node: node({ title: "ok", dateAdded: 5 }), path: ["X", "Y"] };
    const c = { node: node({ title: "ok", dateAdded: 2 }), path: ["X", "Y"] };
    expect(pickKeeper([a, b, c])).toBe(c);
  });
});

describe("applyRemovals", () => {
  it("removes whole folder subtrees", () => {
    const { nodes, pogoda } = setup();
    const left = applyRemovals(nodes, new Set([pogoda.id]));
    expect(left.find((x) => x.title === "meteo" && x.source === "chrome:Default")).toBeUndefined();
    expect(left).toHaveLength(nodes.length - 3);
  });
});

describe("titleScore", () => {
  it("prefers a real name over a URL-like title", () => {
    const a = { node: node({ title: "meteo.pl/meteogramy", dateAdded: 1 }), path: ["X", "Y"] };
    const b = { node: node({ title: "RADAR POGODOWY | ICM Meteo", dateAdded: 9 }), path: ["X", "Y"] };
    expect(pickKeeper([a, b])).toBe(b);
  });
});
