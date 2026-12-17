import { describe, expect, it } from "vitest";
import { rangeKeys } from "./rangeSelect";

describe("rangeKeys", () => {
  const order = ["a", "b", "c", "d", "e"];
  it("zaznacza zakres w obie strony", () => {
    expect(rangeKeys(order, "b", "d")).toEqual(["b", "c", "d"]);
    expect(rangeKeys(order, "e", "c")).toEqual(["c", "d", "e"]);
  });
  it("bez kotwicy albo gdy kotwica zniknęła z listy – tylko kliknięty wiersz", () => {
    expect(rangeKeys(order, null, "c")).toEqual(["c"]);
    expect(rangeKeys(order, "x", "c")).toEqual(["c"]);
  });
});
