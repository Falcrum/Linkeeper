import { countRedundant } from "./duplicates";
/**
 * Dane przykładowe – używane tylko w podglądzie w zwykłej przeglądarce (npm run dev),
 * gdzie nie ma dostępu do rdzenia w Rust.
 */
import type { BNode, Library, Source } from "./types";

const weather: [string, string][] = [
  ["meteo.pl/meteogramy", "https://www.meteo.pl/"],
  ["JAKOŚĆ POWIETRZA | AirVisual Earth", "https://www.iqair.com/air-quality-map"],
  ["JAKOŚĆ POWIETRZA | Aqicn", "https://aqicn.org/map/"],
  ["JAKOŚĆ POWIETRZA | Powietrze.gios.gov.pl", "https://powietrze.gios.gov.pl/"],
  ["RADAR BURZOWY | Blitzortung", "https://map.blitzortung.org/"],
  ["RADAR BURZOWY | Radar-opadów.pl", "https://radar-opadow.pl/"],
  ["RADAR POGODOWY | Antistorm", "https://antistorm.eu/"],
  ["RADAR POGODOWY | Earth.nullschool.net", "https://earth.nullschool.net/"],
  ["RADAR POGODOWY | ICM Meteo", "https://www.meteo.pl/"],
  ["RADAR POGODOWY | METEO IMGW", "https://meteo.imgw.pl/"],
  ["RADAR POGODOWY | Ventusky", "https://www.ventusky.com/"],
  ["RADAR POGODOWY | Windyty", "https://www.windy.com/"],
  ["RADAR POGODOWY | WXCHARTS", "https://wxcharts.com/"],
];
const bike: [string, string][] = [
  ["Strava", "https://www.strava.com/"],
  ["Komoot – planowanie tras", "https://www.komoot.com/"],
  ["Bikepacking.com", "https://bikepacking.com/"],
  ["Trasy rowerowe Dolny Śląsk", "https://www.dolnyslask.travel/rowerem/"],
];
const shop: [string, string][] = [
  ["Allegro", "https://allegro.pl/"],
  ["Ceneo", "https://www.ceneo.pl/"],
  ["Decathlon", "https://www.decathlon.pl/"],
];
const social: [string, string][] = [
  ["YouTube", "https://www.youtube.com/"],
  ["Reddit", "https://www.reddit.com/"],
  ["LinkedIn", "https://www.linkedin.com/feed/?utm_source=bookmark"],
];
const news: [string, string][] = [
  ["Wiadomości – Onet", "https://wiadomosci.onet.pl/"],
  ["Hacker News", "https://news.ycombinator.com/"],
  ["The Verge", "https://www.theverge.com/"],
];

function key(url: string) {
  try {
    const u = new URL(url);
    return u.hostname.replace(/^www\./, "") + u.pathname.replace(/\/$/, "");
  } catch {
    return null;
  }
}

function build(src: Source, tree: Record<string, [string, string][]>, extra: [string, string][]): BNode[] {
  const out: BNode[] = [];
  const t0 = Date.UTC(2021, 3, 1);
  let n = 0;
  const node = (p: Partial<BNode> & Pick<BNode, "kind" | "title">): BNode => {
    n++;
    return {
      id: `${src.key}/${n}`, source: src.key, parentId: null, url: null, urlKey: null,
      dateAdded: t0 + n * 86_400_000 * 3, position: 0, root: null, ...p,
    };
  };
  const bar = node({ kind: "folder", title: "Pasek zakładek", root: "toolbar" });
  const other = node({ kind: "folder", title: "Inne zakładki", root: "other", position: 1 });
  out.push(bar, other);
  Object.entries(tree).forEach(([folder, items], fi) => {
    const f = node({ kind: "folder", title: folder, parentId: bar.id, position: fi });
    out.push(f);
    items.forEach(([title, url], i) =>
      out.push(node({ kind: "url", title, url, urlKey: key(url), parentId: f.id, position: i })),
    );
  });
  extra.forEach(([title, url], i) =>
    out.push(node({ kind: "url", title, url, urlKey: key(url), parentId: other.id, position: i })),
  );
  return out;
}

const mk = (browser: string, browserName: string, engine: "chromium" | "gecko", profileName: string): Source => ({
  key: `${browser}:Default`, browser, browserName, engine, profileName, profileDir: "Default",
  bookmarksPath: "", scannedAt: Date.now(), error: null,
});

export function demoLibrary(): Library {
  const sources = [
    mk("chrome", "Google Chrome", "chromium", "Osobisty"),
    mk("edge", "Microsoft Edge", "chromium", "Domyślny"),
    mk("firefox", "Firefox", "gecko", "default-release"),
    mk("opera", "Opera", "chromium", "Domyślny"),
  ];
  const nodes = [
    ...build(sources[0], { POGODA: weather, ROWER: bike, SKLEP: shop, "SOCIAL MEDIA": social, "WIADOMOŚCI": news }, [["GitHub", "https://github.com/"], ["Ventusky", "http://ventusky.com"], ["YouTube", "https://www.youtube.com/?utm_source=bookmark"], ["Strava – feed", "https://www.strava.com/dashboard"]]),
    ...build(sources[1], { POGODA: weather.slice(0, 8), Praca: [["Outlook", "https://outlook.office.com/"], ["Teams", "https://teams.microsoft.com/"]] }, []),
    ...build(sources[2], { Rower: bike, Wiadomości: news.slice(0, 2) }, [["MDN", "https://developer.mozilla.org/"]]),
    ...build(sources[3], { POGODA: weather.slice(5) }, social),
  ];
  const urls = nodes.filter((n) => n.kind === "url");
  const unique = new Set(urls.map((n) => n.urlKey)).size;
  return {
    sources,
    nodes,
    ops: [],
    stats: {
      sources: sources.length,
      bookmarks: urls.length,
      folders: nodes.length - urls.length,
      unique,
      duplicates: urls.length - unique,
      redundant: countRedundant(nodes),
    },
  };
}
