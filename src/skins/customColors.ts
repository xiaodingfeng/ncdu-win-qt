import type { SkinId } from "./index";
import type { ThemeBase } from "./palettes";

/**
 * Custom colours are stored per skin *and* per light/dark base, so each style
 * keeps its own palette and switching styles never leaks overrides.
 */
export type CustomColorStore = Partial<
  Record<SkinId, Partial<Record<ThemeBase, Record<string, string>>>>
>;

const STORAGE_KEY = "ncduwin.ui.custom-colors.v1";

// Kept in sync with SKINS; used to drop colours from retired styles on load.
const KNOWN_SKINS: SkinId[] = ["classic", "calm", "paper", "night", "page", "ink"];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function loadCustomColors(): CustomColorStore {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed)) return {};
    const store: CustomColorStore = {};
    for (const [skin, bases] of Object.entries(parsed)) {
      if (!KNOWN_SKINS.includes(skin as SkinId) || !isRecord(bases)) continue;
      const bucket: Partial<Record<ThemeBase, Record<string, string>>> = {};
      for (const base of ["light", "dark"] as ThemeBase[]) {
        const colors = bases[base];
        if (!isRecord(colors)) continue;
        const clean: Record<string, string> = {};
        for (const [token, value] of Object.entries(colors)) {
          if (typeof value === "string" && value) clean[token] = value;
        }
        if (Object.keys(clean).length > 0) bucket[base] = clean;
      }
      if (Object.keys(bucket).length > 0) store[skin as SkinId] = bucket;
    }
    return store;
  } catch {
    return {};
  }
}

export function saveCustomColors(store: CustomColorStore): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(store));
  } catch {
    // Storage may be unavailable; the current session still keeps the colours.
  }
}

export function getCustomColors(
  store: CustomColorStore,
  skin: SkinId,
  base: ThemeBase,
): Record<string, string> {
  return store[skin]?.[base] ?? {};
}

/** Returns a new store with the given skin/base bucket replaced (or removed). */
export function withCustomColors(
  store: CustomColorStore,
  skin: SkinId,
  base: ThemeBase,
  colors: Record<string, string>,
): CustomColorStore {
  const next: CustomColorStore = { ...store };
  const bucket = { ...(next[skin] ?? {}) };
  if (Object.keys(colors).length === 0) delete bucket[base];
  else bucket[base] = { ...colors };
  if (Object.keys(bucket).length === 0) delete next[skin];
  else next[skin] = bucket;
  return next;
}

export function isEmptyCustomColors(store: CustomColorStore): boolean {
  return Object.keys(store).length === 0;
}
