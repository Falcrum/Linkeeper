/** Kolory i skróty przeglądarek do kafelków w UI. */
const META: Record<string, { color: string; short: string }> = {
  chrome: { color: "#4285F4", short: "C" },
  "chrome-beta": { color: "#4285F4", short: "β" },
  "chrome-canary": { color: "#F9AB00", short: "C" },
  edge: { color: "#0EA5E9", short: "E" },
  firefox: { color: "#FF7139", short: "F" },
  opera: { color: "#FF1B2D", short: "O" },
  operagx: { color: "#FA1E4E", short: "GX" },
  brave: { color: "#FB542B", short: "B" },
  vivaldi: { color: "#EF3939", short: "V" },
  yandex: { color: "#FC3F1D", short: "Y" },
  chromium: { color: "#5F6368", short: "C" },
  zen: { color: "#8B5CF6", short: "Z" },
  librewolf: { color: "#00ACFF", short: "L" },
  waterfox: { color: "#2E7AD1", short: "W" },
  floorp: { color: "#2563EB", short: "F" },
};

export function browserMeta(id: string) {
  return META[id] ?? { color: "#6B7280", short: id.slice(0, 1).toUpperCase() };
}

export function domainOf(url: string | null): string {
  if (!url) return "";
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
}

/** Deterministyczny kolor kafelka dla domeny. */
export function domainHue(domain: string): number {
  let h = 0;
  for (let i = 0; i < domain.length; i++) h = (h * 31 + domain.charCodeAt(i)) >>> 0;
  return h % 360;
}
