import type { FileTypeCategory } from "../../types/overview";

export const CATEGORY_COLOR: Record<FileTypeCategory, string> = {
  video: "var(--type-video)",
  image: "var(--type-image)",
  audio: "var(--type-audio)",
  document: "var(--type-doc)",
  archive: "var(--type-archive)",
  code: "var(--type-code)",
  executable: "var(--type-exec)",
  data: "var(--type-data)",
  other: "var(--type-other)",
};

export function categoryLabelKey(category: FileTypeCategory): string {
  return `overview.type.${category}`;
}

export function clamp(value: number, min: number, max: number): number {
  if (Number.isNaN(value)) return min;
  return Math.min(max, Math.max(min, value));
}

export function percentText(value: number): string {
  return `${clamp(value, 0, 100).toFixed(1)}%`;
}

/** Localised, timezone-aware timestamp for the "last scan" line. */
export function formatScanTime(seconds: number | null, fallback: string): string {
  if (!seconds) return fallback;
  const date = new Date(seconds * 1000);
  if (Number.isNaN(date.getTime())) return fallback;
  return date.toLocaleString();
}
