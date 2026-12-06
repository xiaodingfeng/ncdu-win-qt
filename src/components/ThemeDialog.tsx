import { useEffect, useState } from "react";
import { useI18n } from "../context/I18nContext";
import { useSettings } from "../context/SettingsContext";
import { SHELL_TEXT } from "../i18n/shell";
import Modal from "./Modal";
import Fade from "./Fade";
import ColorField from "./ui/ColorField";
import { resolveThemeBase } from "../theme";
import type { SkinId } from "../skins";
import { paletteFor, type ThemeBase } from "../skins/palettes";
import { getCustomColors, type CustomColorStore } from "../skins/customColors";

interface Props {
  open: boolean;
  onClose: () => void;
  skin?: SkinId;
  customColors: CustomColorStore;
  onCustomColorsChange: (
    skin: SkinId,
    base: ThemeBase,
    colors: Record<string, string>,
  ) => void;
}

const GROUPS: { key: string; tokens: string[] }[] = [
  { key: "surface", tokens: ["BG", "SURFACE", "SURFACE_ALT", "SURFACE_DEEP"] },
  { key: "text", tokens: ["TEXT", "TEXT_SEC", "TEXT_MUTED"] },
  { key: "accent", tokens: ["PRIMARY", "PRIMARY_HOVER", "PRIMARY_SOFT", "ACCENT"] },
  { key: "status", tokens: ["DANGER", "WARNING", "SUCCESS"] },
  { key: "border", tokens: ["BORDER", "BORDER_LIGHT", "SCROLLBAR_THUMB", "SCROLLBAR_THUMB_HOVER"] },
  {
    key: "types",
    tokens: [
      "TYPE_DIR", "TYPE_DOC", "TYPE_IMAGE", "TYPE_VIDEO", "TYPE_AUDIO", "TYPE_ARCHIVE",
      "TYPE_CODE", "TYPE_EXEC", "TYPE_DATA", "TYPE_OTHER", "TYPE_HIDDEN",
    ],
  },
];

type Drafts = Record<ThemeBase, Record<string, string>>;

export default function ThemeDialog({
  open,
  onClose,
  skin,
  customColors,
  onCustomColorsChange,
}: Props) {
  const { t, language } = useI18n();
  const { settings, update } = useSettings();
  const shell = SHELL_TEXT[language];
  const activeSkin: SkinId = skin ?? "classic";
  const [base, setBase] = useState<ThemeBase>("light");
  const [drafts, setDrafts] = useState<Drafts>({ light: {}, dark: {} });

  // Seed the editor from the active skin's own palette each time it opens.
  useEffect(() => {
    if (!open || !settings) return;
    setBase(resolveThemeBase(settings.theme, settings.customTheme));
    setDrafts({
      light: { ...getCustomColors(customColors, activeSkin, "light") },
      dark: { ...getCustomColors(customColors, activeSkin, "dark") },
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, activeSkin]);

  const palette = paletteFor(activeSkin, base);
  const colors = drafts[base];

  const chooseBase = (next: ThemeBase) => {
    setBase(next);
    // While custom colours are active, preview the other base right away.
    if (settings?.theme === "custom") {
      update({ theme: "custom", customTheme: { base: next, colors: drafts[next] } });
    }
  };

  const setToken = (token: string, value: string) => {
    setDrafts((previous) => ({
      ...previous,
      [base]: { ...previous[base], [token]: value },
    }));
  };

  const resetToken = (token: string) => {
    const next = { ...drafts[base] };
    delete next[token];
    setDrafts((previous) => ({ ...previous, [base]: next }));
    onCustomColorsChange(activeSkin, base, next);
  };

  const resetAll = () => {
    setDrafts((previous) => ({ ...previous, [base]: {} }));
    // Commit immediately so "restore defaults" visibly takes effect.
    onCustomColorsChange(activeSkin, base, {});
    if (settings?.theme === "custom") {
      update({ theme: "custom", customTheme: { base, colors: {} } });
    }
  };

  const apply = () => {
    for (const themeBase of ["light", "dark"] as ThemeBase[]) {
      onCustomColorsChange(activeSkin, themeBase, drafts[themeBase]);
    }
    update({ theme: "custom", customTheme: { base, colors: drafts[base] } });
    onClose();
  };

  if (!settings) return null;

  return (
    <Fade show={open}>
      <Modal
        title={t("menu.theme.customize")}
        width={720}
        onClose={onClose}
        footer={
          <>
            <button className="btn" onClick={resetAll}>
              {shell.resetColors}
            </button>
            <div className="toolbar-spacer" />
            <button className="btn" onClick={onClose}>
              {t("button.cancel")}
            </button>
            <button className="btn primary" onClick={apply}>
              {t("button.ok")}
            </button>
          </>
        }
      >
        <div className="theme-dialog">
          <div className="theme-base">
            <span>{t("menu.theme")}</span>
            <button
              className={`btn small ${base === "light" ? "primary" : ""}`}
              onClick={() => chooseBase("light")}
            >
              {t("theme.light")}
            </button>
            <button
              className={`btn small ${base === "dark" ? "primary" : ""}`}
              onClick={() => chooseBase("dark")}
            >
              {t("theme.dark")}
            </button>
          </div>
          <div className="theme-preview" style={{ background: colors.BG ?? palette.BG }}>
            {["SURFACE", "PRIMARY", "ACCENT", "SUCCESS", "WARNING", "DANGER", "TEXT"].map((token) => (
              <span
                key={token}
                title={token}
                style={{ background: colors[token] ?? palette[token] }}
              />
            ))}
          </div>
          <div className="theme-groups">
            {GROUPS.map((group) => (
              <div className="theme-group" key={group.key}>
                <div className="theme-group-title">{t(`theme.group.${group.key}`)}</div>
                {group.tokens.map((token) => {
                  const value = colors[token] ?? palette[token];
                  const changed = token in colors;
                  return (
                    <div className="theme-token" key={token}>
                      <span className="theme-token-name" title={token}>
                        {t(`theme.token.${token}`)}
                      </span>
                      <ColorField
                        value={value}
                        title={token}
                        onChange={(next) => setToken(token, next)}
                      />
                      <span className="theme-token-value mono">{value}</span>
                      <button
                        className="btn tiny"
                        disabled={!changed}
                        onClick={() => resetToken(token)}
                      >
                        {shell.resetColors}
                      </button>
                    </div>
                  );
                })}
              </div>
            ))}
          </div>
        </div>
      </Modal>
    </Fade>
  );
}
