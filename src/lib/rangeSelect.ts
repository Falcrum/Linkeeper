import { useCallback, useRef } from "react";

/**
 * Zaznaczanie zakresu jak w Eksploratorze: kliknięcie z Shiftem ustawia ten sam stan
 * wszystkim wierszom między ostatnio klikniętym a bieżącym (w kolejności widocznej listy).
 */
export function rangeKeys(order: string[], anchor: string | null, key: string): string[] {
  const b = order.indexOf(key);
  const a = anchor ? order.indexOf(anchor) : -1;
  if (a < 0 || b < 0) return [key];
  return order.slice(Math.min(a, b), Math.max(a, b) + 1);
}

export function useRangeSelect(order: string[], setMany: (keys: string[], on: boolean) => void) {
  const anchor = useRef<string | null>(null);
  return useCallback(
    (key: string, on: boolean, shift: boolean) => {
      setMany(shift ? rangeKeys(order, anchor.current, key) : [key], on);
      anchor.current = key;
    },
    [order, setMany],
  );
}
