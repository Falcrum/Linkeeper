/**
 * Dane przykładowe dla fazy 0. W fazie 1 zastąpi je skaner przeglądarek w Rust.
 */
export interface BrowserSummary {
  id: string;
  name: string;
  color: string;
  profiles: number;
  bookmarks: number;
  sync: boolean;
}

export const demoBrowsers: BrowserSummary[] = [
  { id: "chrome", name: "Google Chrome", color: "#4285F4", profiles: 2, bookmarks: 1184, sync: true },
  { id: "edge", name: "Microsoft Edge", color: "#0EA5E9", profiles: 1, bookmarks: 642, sync: true },
  { id: "firefox", name: "Firefox", color: "#FF7139", profiles: 1, bookmarks: 389, sync: false },
  { id: "opera", name: "Opera GX", color: "#FF1B2D", profiles: 1, bookmarks: 95, sync: false },
];

export const demoStats = {
  total: demoBrowsers.reduce((s, b) => s + b.bookmarks, 0),
  unique: 1648,
  duplicates: 186,
  dead: 74,
  folders: 132,
};
