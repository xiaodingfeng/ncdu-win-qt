// Cross-layer contract with src-tauri/src/overview.rs.
// Rust serializes every struct with #[serde(rename_all = "camelCase")].

export type FileTypeCategory =
  | "video"
  | "image"
  | "audio"
  | "document"
  | "archive"
  | "code"
  | "executable"
  | "data"
  | "other";

export interface StatisticsCoverage {
  complete: boolean;
  truncatedEntries: number;
  skippedDirectoryCount: number | null;
  generatedAt: number;
  sourceIndexBuiltAt: number;
  sourceGeneration: number;
  note: string | null;
}

export type StatsStatus = "ready" | "stale" | "building" | "missing" | "error";

export interface VolumeSummary {
  volume: string;
  label: string;
  totalBytes: number;
  freeBytes: number;
  usedBytes: number;
  usedPercent: number;
  indexed: boolean;
  indexStatus: string;
  engine: string;
  indexedEntries: number;
  truncatedEntries: number;
  lastScanAt: number | null;
  statsStatus: StatsStatus;
  dataFreshness: "fresh" | "stale" | "unknown";
  removable: boolean;
}

export interface OverviewHealth {
  level: "ok" | "warning" | "critical" | "noIndex" | "partial";
  issues: string[];
}

export interface OverviewSummary {
  generatedAt: number;
  selectedVolume: string | null;
  volumes: VolumeSummary[];
  health: OverviewHealth;
  coverage: StatisticsCoverage | null;
}

export interface FileTypeStat {
  category: FileTypeCategory;
  bytes: number;
  fileCount: number;
  percent: number;
}

export interface FileTypeStatsResponse {
  volume: string;
  generatedAt: number;
  categories: FileTypeStat[];
  coverage: StatisticsCoverage;
}

export interface DirectorySummary {
  path: string;
  name: string;
  kind: "file" | "directory";
  sizeBytes: number;
  fileCount: number;
  directoryCount: number;
  skipped: boolean;
  percentOfParent: number;
}

export interface DirectoryTopResponse {
  volume: string;
  parentPath: string;
  totalChildren: number;
  items: DirectorySummary[];
  generatedAt: number;
  coverage: StatisticsCoverage;
}

export interface OverviewTreemapResponse {
  root: DirectorySummary;
  children: DirectorySummary[];
  otherBytes: number;
  generatedAt: number;
  coverage: StatisticsCoverage;
}

export type ScanHistoryStatus = "completed" | "partial" | "cancelled" | "failed";

export interface ScanHistoryItem {
  volume: string;
  path: string;
  scannedAt: number;
  engine: string;
  fileCount: number;
  directoryCount: number;
  elapsedMs: number;
  status: ScanHistoryStatus;
}
