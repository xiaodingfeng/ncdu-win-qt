import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import type {
  CleanFinished,
  CleanItem,
  CleanProgress,
  CleanupFailure,
  CleanupFinished,
  CleanupTarget,
  DuplicateGroup,
  DupFinished,
  DupProgress,
  LargeFile,
  ScanProgress,
} from "../types/cleanup";

export function scanCleanup(
  root: string,
  scanCategories: boolean,
  scanLargeFiles: boolean,
  largeMinSize?: number,
): Promise<void> {
  return invoke("scan_cleanup", {
    root,
    scanCategories,
    scanLargeFiles,
    largeMinSize: largeMinSize ?? null,
  });
}

export function scanDuplicates(): Promise<void> {
  return invoke("scan_duplicates");
}

export function cancelCleanup(): Promise<void> {
  return invoke("cancel_cleanup");
}

export function cleanItems(items: CleanItem[], permanent: boolean): Promise<void> {
  return invoke("clean_items", { items, permanent });
}

/** Safe-cleanup estimate published after a categories scan finishes. */
export interface CleanupEstimate {
  size: number;
  count: number;
  scannedAt: number;
  /** Drive letter the scan covered, e.g. "C". */
  volume: string;
}

let cleanupEstimate: CleanupEstimate | null = null;
const cleanupEstimateListeners = new Set<() => void>();

export function getCleanupEstimate(): CleanupEstimate | null {
  return cleanupEstimate;
}

export function subscribeCleanupEstimate(listener: () => void): () => void {
  cleanupEstimateListeners.add(listener);
  return () => cleanupEstimateListeners.delete(listener);
}

/** Null means "no completed scan yet"; the overview keeps showing a placeholder. */
export function updateCleanupEstimate(next: CleanupEstimate | null): void {
  cleanupEstimate = next;
  for (const listener of cleanupEstimateListeners) listener();
}

export interface CleanupEvents {
  onTarget: (target: CleanupTarget) => void;
  onLargeFile: (file: LargeFile) => void;
  onProgress: (progress: ScanProgress) => void;
  onFinished: (payload: CleanupFinished) => void;
  onFailed: (payload: CleanupFailure) => void;
  onDupProgress: (payload: DupProgress) => void;
  onDupGroup: (group: DuplicateGroup) => void;
  onDupFinished: (payload: DupFinished) => void;
  onCleanProgress: (payload: CleanProgress) => void;
  onCleanFinished: (payload: CleanFinished) => void;
}

export async function subscribeCleanup(events: Partial<CleanupEvents>): Promise<UnlistenFn> {
  const unlisteners = await Promise.all([
    listen<CleanupTarget>("cleanup://target", (event) => events.onTarget?.(event.payload)),
    listen<LargeFile>("cleanup://large", (event) => events.onLargeFile?.(event.payload)),
    listen<ScanProgress>("cleanup://progress", (event) => events.onProgress?.(event.payload)),
    listen<CleanupFinished>("cleanup://finished", (event) => events.onFinished?.(event.payload)),
    listen<CleanupFailure>("cleanup://failed", (event) => events.onFailed?.(event.payload)),
    listen<DupProgress>("cleanup://dup-progress", (event) => events.onDupProgress?.(event.payload)),
    listen<DuplicateGroup>("cleanup://dup-group", (event) => events.onDupGroup?.(event.payload)),
    listen<DupFinished>("cleanup://dup-finished", (event) => events.onDupFinished?.(event.payload)),
    listen<CleanProgress>("cleanup://clean-progress", (event) =>
      events.onCleanProgress?.(event.payload),
    ),
    listen<CleanFinished>("cleanup://clean-finished", (event) =>
      events.onCleanFinished?.(event.payload),
    ),
  ]);
  return () => unlisteners.forEach((unlisten) => unlisten());
}
