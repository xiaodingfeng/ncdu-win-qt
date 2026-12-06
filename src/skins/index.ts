import classicCss from "./classic.css?raw";
import calmCss from "./calm.css?raw";
import paperCss from "./paper.css?raw";
import nightCss from "./night.css?raw";
import pageCss from "./page.css?raw";
import inkCss from "./ink.css?raw";

export type SkinId = "classic" | "calm" | "paper" | "night" | "page" | "ink";

/** Each skin owns one navigation paradigm; none share a layout. */
export type SkinNav = "rail" | "curtain" | "tabs" | "console" | "pager" | "deck";

export interface SkinMeta {
  id: SkinId;
  nameKey: string;
  descKey: string;
  nav: SkinNav;
}

export const SKINS: SkinMeta[] = [
  { id: "classic", nameKey: "skin.classic.name", descKey: "skin.classic.desc", nav: "rail" },
  { id: "calm", nameKey: "skin.calm.name", descKey: "skin.calm.desc", nav: "curtain" },
  { id: "paper", nameKey: "skin.paper.name", descKey: "skin.paper.desc", nav: "tabs" },
  { id: "night", nameKey: "skin.night.name", descKey: "skin.night.desc", nav: "console" },
  { id: "page", nameKey: "skin.page.name", descKey: "skin.page.desc", nav: "pager" },
  { id: "ink", nameKey: "skin.ink.name", descKey: "skin.ink.desc", nav: "deck" },
];

const CSS_BY_SKIN: Record<SkinId, string> = {
  classic: classicCss,
  calm: calmCss,
  paper: paperCss,
  night: nightCss,
  page: pageCss,
  ink: inkCss,
};

const STORAGE_KEY = "ncduwin.ui.skin";
const STYLE_ID = "ncduwin-skin";

export function isSkinId(value: string | null): value is SkinId {
  return SKINS.some((skin) => skin.id === value);
}

export function getStoredSkin(): SkinId {
  try {
    const stored = localStorage.getItem(STORAGE_KEY);
    if (isSkinId(stored)) return stored;
    // Retire values left by styles that no longer ship.
    if (stored) localStorage.removeItem(STORAGE_KEY);
    return "classic";
  } catch {
    return "classic";
  }
}

export function setStoredSkin(id: SkinId): void {
  try {
    localStorage.setItem(STORAGE_KEY, id);
  } catch {
    // Storage may be unavailable; the choice still applies for this session.
  }
}

export function applySkin(id: SkinId): void {
  document.documentElement.dataset.skin = id;
  let style = document.getElementById(STYLE_ID) as HTMLStyleElement | null;
  if (!style) {
    style = document.createElement("style");
    style.id = STYLE_ID;
    document.head.appendChild(style);
  }
  style.textContent = CSS_BY_SKIN[id];
}
