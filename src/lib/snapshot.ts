import { invoke } from "@tauri-apps/api/core";
import type {
  ChildrenResponse,
  CompareResponse,
  SnapshotMeta,
} from "../types/snapshot";

/** Reads the resident index of `volume`, aggregates it and stores a snapshot. */
export function snapshotTake(volume: string, label?: string): Promise<SnapshotMeta> {
  return invoke<SnapshotMeta>("snapshot_take", {
    volume,
    label: label && label.trim() ? label.trim() : null,
  });
}

/** Snapshots sorted by creation time, newest first; optionally for one volume. */
export function snapshotList(volume?: string | null): Promise<SnapshotMeta[]> {
  return invoke<SnapshotMeta[]>("snapshot_list", { volume: volume ?? null });
}

/** Compares snapshot `a` (before) with snapshot `b` (after). */
export function snapshotCompare(a: string, b: string): Promise<CompareResponse> {
  return invoke<CompareResponse>("snapshot_compare", { a, b });
}

/** Changed direct subdirectories and files of `path` between `a` and `b`. */
export function snapshotChildren(a: string, b: string, path: string): Promise<ChildrenResponse> {
  return invoke<ChildrenResponse>("snapshot_children", { a, b, path });
}

/** Removes both files of a snapshot. */
export function snapshotDelete(id: string): Promise<void> {
  return invoke("snapshot_delete", { id });
}

/** Removes every snapshot of `volume` (all volumes when null); returns the count. */
export function snapshotDeleteAll(volume: string | null): Promise<number> {
  return invoke<number>("snapshot_delete_all", { volume });
}
