// Cross-layer contract with src-tauri/src/snapshot.rs.
// Rust serializes with #[serde(rename_all = "camelCase")].

export type ChangeKind = "grown" | "new" | "shrunk" | "removed";

export interface SnapshotMeta {
  id: string;
  volume: string;
  label: string;
  /** Unix seconds. */
  createdAt: number;
  /** Unix milliseconds; 0 for snapshots written before this field existed. */
  createdAtMs?: number;
  totalBytes: number;
  fileCount: number;
  dirCount: number;
}

export interface DirChange {
  path: string;
  before: number;
  after: number;
  /** Signed change in bytes. */
  delta: number;
  kind: ChangeKind;
  /** True when at least one direct child directory also changed. */
  drillable: boolean;
}

export interface FileChange {
  path: string;
  before: number;
  after: number;
  /** Signed change in bytes. */
  delta: number;
  kind: ChangeKind;
}

export interface ExtChange {
  /** Lower-case extension without the dot; empty means no extension. */
  ext: string;
  before: number;
  after: number;
  delta: number;
  kind: ChangeKind;
}

export interface CompareResponse {
  a: SnapshotMeta;
  b: SnapshotMeta;
  totalChange: number;
  growthBytes: number;
  newBytes: number;
  shrinkBytes: number;
  removedBytes: number;
  dirChanges: DirChange[];
  /** Changed files located directly under the volume root. */
  files: FileChange[];
  extChanges: ExtChange[];
  /** Nine file-category totals, in the same order as the overview page. */
  categoriesA: number[];
  categoriesB: number[];
}

export interface ChildrenResponse {
  dirs: DirChange[];
  files: FileChange[];
}
