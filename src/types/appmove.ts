// Cross-layer contract with src-tauri/src/appmove.rs.

export interface AppDir {
  path: string;
  name: string;
  size: number;
  linked: boolean;
  linkTarget: string;
  moved: boolean;
  installed: boolean;
  residue: boolean;
  backup: string;
  state: "normal" | "moved" | "residue" | string;
  error: string | null;
}

export interface MoveProgress {
  index: number;
  total: number;
  path: string;
  phase: string;
  percent: number;
}

/** Progress emitted while the app-directory scan sizes folders. */
export interface ScanProgress {
  done: number;
  total: number;
  path: string;
}

export interface MoveItemResult {
  path: string;
  ok: boolean;
  message: string;
}

export interface MoveFinished {
  moved: number;
  failed: number;
  items: MoveItemResult[];
}
