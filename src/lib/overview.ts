import { invoke } from "@tauri-apps/api/core";
import type {
  DirectoryTopResponse,
  FileTypeStatsResponse,
  OverviewSummary,
  OverviewTreemapResponse,
  ScanHistoryItem,
  VolumeSummary,
} from "../types/overview";

export function getOverviewSummary(preferredVolume?: string | null): Promise<OverviewSummary> {
  return invoke<OverviewSummary>("overview_get_summary", {
    preferredVolume: preferredVolume ?? null,
  });
}

export function getOverviewVolumes(): Promise<VolumeSummary[]> {
  return invoke<VolumeSummary[]>("overview_get_volumes");
}

export function getFileTypeStats(volume: string): Promise<FileTypeStatsResponse> {
  return invoke<FileTypeStatsResponse>("overview_get_file_types", { volume });
}

export function getDirectoryTop(
  volume: string,
  parentPath?: string | null,
  limit?: number,
  sortBy?: "size" | "fileCount",
): Promise<DirectoryTopResponse> {
  return invoke<DirectoryTopResponse>("overview_get_directory_top", {
    volume,
    parentPath: parentPath ?? null,
    limit: limit ?? null,
    sortBy: sortBy ?? null,
  });
}

export function getOverviewTreemap(
  volume: string,
  path?: string | null,
  limit?: number,
  includeFiles?: boolean,
): Promise<OverviewTreemapResponse> {
  return invoke<OverviewTreemapResponse>("overview_get_treemap", {
    volume,
    path: path ?? null,
    limit: limit ?? null,
    includeFiles: includeFiles ?? null,
  });
}

export function getScanHistory(): Promise<ScanHistoryItem[]> {
  return invoke<ScanHistoryItem[]>("overview_get_history");
}

/** Refreshes the statistics cache. Never forces a rebuild on mount. */
export function refreshOverviewStats(volume?: string | null, force?: boolean): Promise<void> {
  return invoke("overview_refresh_stats", {
    volume: volume ?? null,
    force: force ?? false,
  });
}
