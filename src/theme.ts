import type { CustomTheme, ThemeMode } from "./types/settings";
import type { SkinId } from "./skins";
import { paletteFor, type ThemeBase } from "./skins/palettes";
import { getCustomColors, type CustomColorStore } from "./skins/customColors";

function varName(token: string): string {
  return `--${token.toLowerCase().replace(/_/g, "-")}`;
}

/** Base mode a theme resolves to, including the OS preference for `system`. */
export function resolveThemeBase(mode: ThemeMode, custom: CustomTheme | null): ThemeBase {
  if (mode === "custom") return custom?.base ?? "light";
  if (mode === "light" || mode === "dark") return mode;
  return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}

// Names written on the previous run, so removed tokens never linger.
const appliedVars = new Set<string>();

/**
 * Applies the palette for the active skin and base. The full palette is
 * written inline on both <html> and <body>: skin stylesheets also declare
 * palette variables on <body>, and inline declarations are the only reliable
 * way to make a user override win regardless of stylesheet order.
 */
export function applyTheme(
  mode: ThemeMode,
  skin: SkinId,
  custom: CustomTheme | null,
  customStore: CustomColorStore,
): void {
  const base = resolveThemeBase(mode, custom);
  const palette: Record<string, string> = { ...paletteFor(skin, base) };
  if (mode === "custom") Object.assign(palette, getCustomColors(customStore, skin, base));

  const root = document.documentElement;
  const body = document.body;
  root.dataset.theme = base;
  root.style.colorScheme = base;

  const names = new Set(Object.keys(palette).map(varName));
  for (const name of appliedVars) {
    if (names.has(name)) continue;
    root.style.removeProperty(name);
    body?.style.removeProperty(name);
  }
  appliedVars.clear();

  for (const [token, value] of Object.entries(palette)) {
    const name = varName(token);
    root.style.setProperty(name, value);
    body?.style.setProperty(name, value);
    appliedVars.add(name);
  }
}

/** Subscribes to OS light/dark changes while `system` is active. */
export function watchSystemTheme(onChange: () => void): () => void {
  const media = window.matchMedia("(prefers-color-scheme: dark)");
  media.addEventListener("change", onChange);
  return () => media.removeEventListener("change", onChange);
}
