/** Typy odpowiadające modelowi w Rust (src-tauri/src/model.rs). */
export type Engine = "chromium" | "gecko";
export type NodeKind = "folder" | "url";

export interface Source {
  key: string;
  browser: string;
  browserName: string;
  engine: Engine;
  profileName: string;
  profileDir: string;
  bookmarksPath: string;
  scannedAt: number;
  error: string | null;
}

export interface BNode {
  id: string;
  source: string;
  parentId: string | null;
  kind: NodeKind;
  title: string;
  url: string | null;
  urlKey: string | null;
  dateAdded: number | null;
  position: number;
  root: string | null;
}

export interface Stats {
  sources: number;
  bookmarks: number;
  folders: number;
  unique: number;
  duplicates: number;
}

export interface Library {
  sources: Source[];
  nodes: BNode[];
  stats: Stats;
}

export interface ScanProgress {
  key: string;
  browser: string;
  browserName: string;
  profileName: string;
  index: number;
  total: number;
  status: "reading" | "done" | "error";
  bookmarks: number;
  error: string | null;
}
