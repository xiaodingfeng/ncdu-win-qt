import { useEffect, useState } from "react";
import { useI18n } from "../context/I18nContext";
import { useSettings } from "../context/SettingsContext";
import { useAppConfig } from "../context/AppConfigContext";
import { getVersion } from "../lib/misc";
import { openPath } from "../lib/ops";
import { resolveThemeBase } from "../theme";
import { indexVolumes } from "../lib/index";
import { SKINS, type SkinId } from "../skins";
import { paletteFor } from "../skins/palettes";
import { getCustomColors, type CustomColorStore } from "../skins/customColors";
import { aiFetchDefaults, aiFetchModels, aiGetConfig, aiSaveConfig } from "../lib/ai";
import type { IndexPrefs, Language, ThemeMode } from "../types/settings";
import type { VolumeInfo } from "../types/index";
import Fade from "./Fade";
import Modal from "./Modal";
import Select from "./ui/Select";
import ColorField from "./ui/ColorField";
import { LANGUAGE_LABELS, LANGUAGE_OPTIONS } from "../i18n/shell";

type TabId = "appearance" | "index" | "ai" | "help";

interface Props {
  open: boolean;
  onClose: () => void;
  onOpenAdvancedTheme: () => void;
  onCheckUpdate: () => void;
  onOpenAbout: () => void;
  onOpenFeedback: () => void;
  skin: SkinId;
  onSkinChange: (id: SkinId) => void;
  customColors: CustomColorStore;
  onCustomColorsChange: (
    skin: SkinId,
    base: "light" | "dark",
    colors: Record<string, string>,
  ) => void;
}

const ACCENT_PRESETS = ["#14B8A6", "#3B82F6", "#8B5CF6", "#F97316", "#F43F5E", "#10B981"];

function hexToRgb(hex: string): [number, number, number] {
  const value = hex.replace("#", "");
  const full = value.length === 3 ? value.split("").map((c) => c + c).join("") : value;
  const parsed = Number.parseInt(full, 16);
  if (Number.isNaN(parsed)) return [20, 184, 166];
  return [(parsed >> 16) & 255, (parsed >> 8) & 255, parsed & 255];
}

function mixHex(from: string, to: string, ratio: number): string {
  const a = hexToRgb(from);
  const b = hexToRgb(to);
  return `#${a
    .map((channel, index) => Math.round(channel + (b[index] - channel) * ratio).toString(16).padStart(2, "0"))
    .join("")}`;
}

export default function QuickSettingsDialog({
  open,
  onClose,
  onOpenAdvancedTheme,
  onCheckUpdate,
  onOpenAbout,
  onOpenFeedback,
  skin,
  onSkinChange,
  customColors,
  onCustomColorsChange,
}: Props) {
  const { t } = useI18n();
  const { settings, update } = useSettings();
  const config = useAppConfig();
  const [version, setVersion] = useState(config.version);
  const [tab, setTab] = useState<TabId>("appearance");
  const [volumes, setVolumes] = useState<VolumeInfo[]>([]);
  const [baseUrl, setBaseUrl] = useState("");
  const [model, setModel] = useState("auto");
  const [models, setModels] = useState<string[]>([]);
  const [apiKey, setApiKey] = useState("");
  const [hasKey, setHasKey] = useState(false);
  const [aiBusy, setAiBusy] = useState<"save" | "models" | "defaults" | null>(null);
  const [aiMessage, setAiMessage] = useState<string | null>(null);
  const [aiError, setAiError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setTab("appearance");
    setApiKey("");
    setModels([]);
    setAiMessage(null);
    setAiError(null);
    void aiGetConfig()
      .then((config) => {
        setBaseUrl(config.baseUrl);
        setModel(config.model || "auto");
        setHasKey(config.hasApiKey);
      })
      .catch((reason) => setAiError(String(reason)));
    void indexVolumes().then(setVolumes).catch(() => undefined);
    void getVersion().then(setVersion).catch(() => undefined);
  }, [open]);

  if (!settings) return null;

  const activeBase = resolveThemeBase(settings.theme, settings.customTheme);
  const palette = paletteFor(skin, activeBase);
  const activeColors =
    settings.theme === "custom" ? getCustomColors(customColors, skin, activeBase) : {};
  const primary = activeColors.PRIMARY ?? palette.PRIMARY;

  const setMode = (nextMode: ThemeMode) => {
    if (nextMode === "custom") {
      update({ theme: nextMode, customTheme: { base: activeBase, colors: activeColors } });
      return;
    }
    update({ theme: nextMode });
  };

  const applyAccent = (hex: string) => {
    const soft =
      activeBase === "dark" ? mixHex(hex, "#1E2330", 0.72) : mixHex(hex, "#FFFFFF", 0.86);
    const colors = {
      ...getCustomColors(customColors, skin, activeBase),
      PRIMARY: hex,
      PRIMARY_HOVER: mixHex(hex, "#000000", 0.14),
      PRIMARY_SOFT: soft,
      ACCENT: hex,
    };
    onCustomColorsChange(skin, activeBase, colors);
    update({ theme: "custom", customTheme: { base: activeBase, colors } });
  };

  const patchIndex = (patch: Partial<IndexPrefs>) =>
    update({ index: { ...settings.index, ...patch } });

  const toggleVolume = (letter: string) => {
    const selected = settings.index.volumes.includes(letter);
    patchIndex({
      volumes: selected
        ? settings.index.volumes.filter((item) => item !== letter)
        : [...settings.index.volumes, letter],
    });
  };

  const fetchModels = async () => {
    setAiBusy("models");
    setAiError(null);
    setAiMessage(null);
    try {
      const list = await aiFetchModels(baseUrl.trim(), apiKey.trim());
      setModels(list);
      if (list.length === 0) {
        setAiError(t("ai.settings.fetch_models_failed", { error: t("ai.settings.no_models") }));
      } else if (model === "auto" || !model) {
        setModel(list[0]);
      }
    } catch (reason) {
      setAiError(
        t("ai.settings.fetch_models_failed", {
          error:
            baseUrl.trim() && (hasKey || apiKey.trim())
              ? String(reason)
              : t("ai.settings.fill_url_key"),
        }),
      );
    } finally {
      setAiBusy(null);
    }
  };

  const restoreAiDefaults = async () => {
    setAiBusy("defaults");
    setAiError(null);
    setAiMessage(null);
    try {
      const report = await aiFetchDefaults();
      if (report.baseUrl) setBaseUrl(report.baseUrl);
      const config = await aiGetConfig();
      setHasKey(config.hasApiKey);
      if (report.error && !report.apiKeySet) {
        setAiError(t("ai.settings.key_fetch_failed"));
      }
    } catch (reason) {
      setAiError(String(reason));
    } finally {
      setAiBusy(null);
    }
  };

  const saveAi = async () => {
    setAiBusy("save");
    setAiError(null);
    setAiMessage(null);
    try {
      const config = await aiSaveConfig(
        baseUrl.trim(),
        model.trim() || "auto",
        apiKey.trim() ? apiKey.trim() : null,
        false,
      );
      setHasKey(config.hasApiKey);
      setApiKey("");
      update({
        ai: { baseUrl: config.baseUrl, model: config.model, hasApiKey: config.hasApiKey },
      });
      setAiMessage(t("settings.ai.saved"));
    } catch (reason) {
      setAiError(String(reason));
    } finally {
      setAiBusy(null);
    }
  };

  const tabs: { id: TabId; label: string }[] = [
    { id: "appearance", label: t("settings.tab.appearance") },
    { id: "index", label: t("settings.tab.index") },
    { id: "ai", label: t("settings.tab.ai") },
    { id: "help", label: t("settings.tab.help") },
  ];

  return (
    <Fade show={open}>
      <Modal
        title={t("settings.title")}
        width={680}
        onClose={onClose}
        footer={
          <>
            <span className="muted small">{t("settings.auto_saved")}</span>
            <div className="toolbar-spacer" />
            <button className="btn primary" onClick={onClose}>
              {t("button.close")}
            </button>
          </>
        }
      >
        <div className="qs-dialog">
          <div className="qs-tabs" role="tablist">
            {tabs.map((item) => (
              <button
                key={item.id}
                role="tab"
                aria-selected={tab === item.id}
                className={`qs-tab ${tab === item.id ? "active" : ""}`}
                onClick={() => setTab(item.id)}
              >
                {item.label}
              </button>
            ))}
          </div>

          <div className="qs-body">
            {tab === "appearance" && (
              <>
                <div className="qs-row">
                  <span className="qs-label">{t("settings.language")}</span>
                  <Select
                    value={settings.language}
                    ariaLabel={t("settings.language")}
                    options={LANGUAGE_OPTIONS.map((code) => ({
                      value: code,
                      label: LANGUAGE_LABELS[code],
                    }))}
                    onChange={(value) => update({ language: value as Language })}
                  />
                </div>

                <div className="qs-row">
                  <span className="qs-label">{t("settings.theme_mode")}</span>
                  <div className="qs-seg">
                    {(["light", "dark", "system", "custom"] as ThemeMode[]).map((mode) => (
                      <button
                        key={mode}
                        className={`btn small ${settings.theme === mode ? "primary" : ""}`}
                        onClick={() => setMode(mode)}
                      >
                        {t(`theme.${mode}`)}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="qs-block">
                  <span className="qs-label">{t("settings.accent")}</span>
                  <div className="qs-swatches">
                    {ACCENT_PRESETS.map((color) => (
                      <button
                        key={color}
                        className={`qs-swatch ${primary.toLowerCase() === color.toLowerCase() ? "active" : ""}`}
                        style={{ background: color }}
                        title={color}
                        aria-label={color}
                        onClick={() => applyAccent(color)}
                      />
                    ))}
                    <ColorField
                      value={primary}
                      title={t("settings.accent")}
                      onChange={(value) => applyAccent(value)}
                    />
                    <span className="mono qs-color-value">{primary.toUpperCase()}</span>
                  </div>
                </div>

                <div className="qs-block">
                  <span className="qs-label">{t("settings.ui_skin")}</span>
                  <div className="qs-skins">
                    {SKINS.map((item) => (
                      <button
                        key={item.id}
                        className={`qs-skin ${skin === item.id ? "active" : ""}`}
                        onClick={() => onSkinChange(item.id)}
                      >
                        <span
                          className="qs-skin-preview"
                          data-skin-preview={item.id}
                          aria-hidden
                        />
                        <span className="qs-skin-name">{t(item.nameKey)}</span>
                        <span className="qs-skin-desc">{t(item.descKey)}</span>
                      </button>
                    ))}
                  </div>
                  <span className="qs-hint">{t("settings.ui_skin_hint")}</span>
                </div>

                <button className="btn small qs-advanced" onClick={onOpenAdvancedTheme}>
                  {t("settings.advanced_theme")}
                </button>
              </>
            )}

            {tab === "index" && (
              <>
                <div className="qs-check-grid">
                  <label className="check">
                    <input
                      type="checkbox"
                      checked={settings.index.enabled}
                      onChange={(event) => patchIndex({ enabled: event.target.checked })}
                    />
                    {t("search_global.settings_enabled")}
                  </label>
                  <label className="check">
                    <input
                      type="checkbox"
                      checked={settings.index.realtime}
                      onChange={(event) => patchIndex({ realtime: event.target.checked })}
                    />
                    {t("search_global.settings_realtime")}
                  </label>
                </div>

                <div className="qs-block">
                  <span className="qs-label">{t("search_global.settings_volumes")}</span>
                  <div className="qs-volumes">
                    {volumes.map((volume) => {
                      const checked = settings.index.volumes.includes(volume.letter);
                      return (
                        <button
                          key={volume.letter}
                          className={`qs-volume ${checked ? "active" : ""}`}
                          title={volume.label || `${volume.letter}:`}
                          onClick={() => toggleVolume(volume.letter)}
                        >
                          {volume.letter}:
                        </button>
                      );
                    })}
                  </div>
                  <span className="qs-hint">{t("settings.index.volumes_hint")}</span>
                </div>

                <label className="qs-field">
                  <span>{t("search_global.settings_excludes")}</span>
                  <textarea
                    className="input qs-textarea"
                    value={settings.index.excludes.join("\n")}
                    onChange={(event) =>
                      patchIndex({
                        excludes: event.target.value
                          .split("\n")
                          .map((line) => line.trim())
                          .filter(Boolean),
                      })
                    }
                  />
                </label>
                <p className="qs-hint">{t("settings.index.hint")}</p>
              </>
            )}

            {tab === "ai" && (
              <>
                <label className="qs-field">
                  <span>{t("ai.settings.base_url")}</span>
                  <input
                    className="input"
                    value={baseUrl}
                    placeholder="https://api.example.com/v1"
                    onChange={(event) => setBaseUrl(event.target.value)}
                  />
                </label>
                <label className="qs-field">
                  <span>{t("ai.settings.api_key")}</span>
                  <input
                    className="input"
                    type="password"
                    value={apiKey}
                    placeholder={hasKey ? "••••••••" : ""}
                    onChange={(event) => setApiKey(event.target.value)}
                  />
                </label>
                <label className="qs-field">
                  <span>{t("ai.settings.model")}</span>
                  <div className="ai-model-row">
                    <input
                      className="input"
                      value={model}
                      placeholder="auto"
                      onChange={(event) => setModel(event.target.value)}
                    />
                    <Select
                      className="ai-model-select"
                      value={models.includes(model) ? model : ""}
                      disabled={aiBusy !== null || models.length === 0}
                      placeholder={t("ai.settings.pick_model")}
                      options={[
                        { value: "", label: t("ai.settings.pick_model") },
                        ...models.map((id) => ({ value: id, label: id })),
                      ]}
                      onChange={(value) => {
                        if (value) setModel(value);
                      }}
                    />
                    <button
                      className="btn small"
                      disabled={aiBusy !== null}
                      onClick={() => void fetchModels()}
                    >
                      {aiBusy === "models" ? t("ai.settings.fetching") : t("ai.settings.fetch_models")}
                    </button>
                  </div>
                </label>
                <p className="muted small">{t("ai.settings.model_hint")}</p>
                <div className="qs-row">
                  <button
                    className="btn"
                    disabled={aiBusy !== null}
                    onClick={() => void restoreAiDefaults()}
                  >
                    {aiBusy === "defaults"
                      ? t("ai.settings.fetching")
                      : t("ai.settings.restore_defaults")}
                  </button>
                  <div className="toolbar-spacer" />
                  <button className="btn primary" disabled={aiBusy !== null} onClick={() => void saveAi()}>
                    {aiBusy === "save" ? t("ai.settings.fetching") : t("ai.settings.save")}
                  </button>
                </div>
                <p className="qs-hint">{t("settings.ai.hint")}</p>
                {aiMessage && <div className="ai-settings-message">{aiMessage}</div>}
                {aiError && <div className="ai-error">{aiError}</div>}
              </>
            )}

            {tab === "help" && (
              <div className="qs-help">
                <div className="qs-help-head">
                  <span className="qs-help-logo" aria-hidden>
                    <svg viewBox="0 0 24 24" width={22} height={22} fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round">
                      <rect x="3" y="5" width="18" height="14" rx="2.5" />
                      <path d="M3 13h18" />
                      <circle cx="17.5" cy="16.5" r="1" fill="currentColor" stroke="none" />
                    </svg>
                  </span>
                  <div className="qs-help-title">
                    <strong>{config.name}</strong>
                    <span>v{version || config.version || "—"}</span>
                  </div>
                </div>

                <p className="qs-hint">{t("settings.help.desc")}</p>

                <div className="qs-help-actions">
                  <button className="btn primary" onClick={onCheckUpdate}>
                    {t("settings.help.check_update")}
                  </button>
                  <button className="btn" onClick={onOpenAbout}>
                    {t("settings.help.about")}
                  </button>
                  <button className="btn" onClick={onOpenFeedback}>
                    {t("settings.help.feedback")}
                  </button>
                </div>

                <div className="qs-help-rows">
                  <button className="qs-help-row" onClick={() => void openPath(config.homepage)}>
                    <span>{t("settings.help.homepage")}</span>
                    <em>{config.homepage}</em>
                  </button>
                  <button className="qs-help-row" onClick={() => void openPath(config.sourceUrl)}>
                    <span>{t("settings.help.source")}</span>
                    <em>{config.sourceUrl}</em>
                  </button>
                </div>

                <div className="qs-help-author">
                  <span>{t("settings.help.author")}</span>
                  <strong>xiaodingfeng</strong>
                </div>

                {config.copyright && <p className="qs-hint">{config.copyright}</p>}
                {config.versionInfo && <p className="qs-hint">{config.versionInfo}</p>}
              </div>
            )}
          </div>
        </div>
      </Modal>
    </Fade>
  );
}
