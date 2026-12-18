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
  redundant: number;
}

export interface Library {
  sources: Source[];
  nodes: BNode[];
  stats: Stats;
  ops: OpRecord[];
  /** Zakładki usunięte w samej przeglądarce (nie przez Linkeepera). */
  removals: Removal[];
}

export interface Removal {
  sourceKey: string;
  urlKey: string;
  title: string;
  url: string;
  removedAt: number;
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

export type BackupReason = "manual" | "auto" | "before-write" | "before-restore";

export interface BackupEntry {
  sourceKey: string;
  browser: string;
  browserName: string;
  profileName: string;
  engine: Engine;
  originalPath: string;
  file: string;
  bytes: number;
  bookmarks: number;
}

export interface Backup {
  id: string;
  createdAt: number;
  reason: BackupReason;
  entries: BackupEntry[];
  totalBytes: number;
  failed: [string, string][];
}

export interface RestoreResult {
  restored: string[];
  safetyBackupId: string | null;
}

export type Op =
  | { type: "remove"; ids: string[] }
  | { type: "setUrl"; changes: { id: string; url: string }[] }
  | { type: "rename"; changes: { id: string; title: string }[] }
  | { type: "organize"; root: "toolbar" | "other"; moves: { id: string; path: string[] }[]; pruneEmpty: boolean; base?: string | null }
  | { type: "add"; items: AddItem[] };

/** Zakładka do dodania w profilu, w którym jej brakuje. */
export interface AddItem {
  source: string;
  /** Rodzaj folderu głównego; gdy profil go nie ma – pasek zakładek albo „Inne zakładki”. */
  root: string;
  path: string[];
  title: string;
  url: string;
}

export interface OpRecord {
  seq: number;
  label: string;
  op: Op;
  createdAt: number;
  undone: boolean;
  synced?: boolean;
}

export type LinkStatus = "ok" | "redirect" | "dead" | "unsure" | "blocked" | "skipped";

export interface CheckResult {
  urlKey: string;
  url: string;
  status: LinkStatus;
  code: number | null;
  finalUrl: string | null;
  reason: string;
  checkedAt: number;
}

export interface LinkProgress {
  done: number;
  total: number;
  result: CheckResult;
}

export interface PlanItem {
  key: string;
  browser: string;
  browserName: string;
  profileName: string;
  removedUrls: number;
  removedFolders: number;
  updatedUrls: number;
  renamed: number;
  moved: number;
  newFolders: number;
  added: number;
  running: boolean;
  found: boolean;
  /** W tym profilu działa Linkeeper Connector. */
  extension: boolean;
  /** Zmiany czekają już na rozszerzenie. */
  queued: boolean;
  /** Synchronizacja zakładek z kontem – zapis prosto do pliku zostanie cofnięty. */
  accountSync: boolean;
}

export interface SyncPlan {
  items: PlanItem[];
  pendingOps: number;
}

export interface WriteResult {
  key: string;
  browserName: string;
  profileName: string;
  ok: boolean;
  error: string | null;
  removed: number;
  updated: number;
  renamed: number;
  moved: number;
  foldersCreated: number;
  added: number;
  skippedUrls: number;
  /** Zmiany, których ponowny odczyt profilu nie potwierdził. */
  unconfirmed: number;
  /** Przekazane rozszerzeniu – zostanie zastosowane w ciągu ok. 30 s. */
  queued: boolean;
}

export interface ExtJob {
  id: number;
  sourceKey: string;
  actions: number;
  status: "pending" | "done" | "failed" | "superseded";
  createdAt: number;
  finishedAt: number | null;
  applied: number | null;
  errors: string[];
  /** Zmiany, których przeglądarka nie pozwala rozszerzeniu zrobić (np. Szybkie wybieranie Opery). */
  skipped: number;
}

export interface ExtensionInfo {
  extensionId: string;
  folder: string;
  profiles: { sourceKey: string; lastSeen: number }[];
  jobs: ExtJob[];
}

export interface WriteReport {
  results: WriteResult[];
  backupId: string;
  synced: boolean;
  library: Library;
}
