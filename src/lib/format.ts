/** Wspólne formatowanie liczb i polska odmiana. */
export const num = new Intl.NumberFormat("pl-PL");

/** Polska odmiana: 1 zakładka, 2–4 zakładki (bez 12–14), 5+ zakładek. */
export function plural(n: number, one: string, few: string, many: string): string {
  if (n === 1) return one;
  const d = n % 10, h = n % 100;
  return d >= 2 && d <= 4 && (h < 12 || h > 14) ? few : many;
}
