import { useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { useI18n } from "../context/I18nContext";
import { useSettings } from "../context/SettingsContext";
import { useAppConfig } from "../context/AppConfigContext";
import Fade from "./Fade";
import Select from "./ui/Select";
import { openPath } from "../lib/ops";
import { LANGUAGE_LABELS, LANGUAGE_OPTIONS } from "../i18n/shell";

interface Item {
  label?: string;
  action?: () => void;
  separator?: boolean;
}

interface Props {
  onAbout: () => void;
  onUpdate: () => void;
  onFeedback: () => void;
  onAiSettings: () => void;
  onAiQa: () => void;
  onOpenSettings: () => void;
}

function emit(action: string) {
  window.dispatchEvent(new CustomEvent("ncduwin:action", { detail: action }));
}

export default function MenuBar({
  onAbout,
  onUpdate,
  onFeedback,
  onAiSettings,
  onAiQa,
  onOpenSettings,
}: Props) {
  const { t } = useI18n();
  const { settings, update } = useSettings();
  const config = useAppConfig();
  const [active, setActive] = useState<string | null>(null);

  const menus: { id: string; label: string; items: Item[] }[] = [
    {
      id: "file",
      label: t("menu.file"),
      items: [
        { label: t("menu.file.open_folder"), action: () => emit("open") },
        { separator: true },
        {
          label: t("menu.file.quit"),
          action: () => {
            void getCurrentWindow().close();
          },
        },
      ],
    },
    {
      id: "ai",
      label: t("menu.ai"),
      items: [
        { label: t("menu.ai.qa"), action: onAiQa },
        { separator: true },
        { label: t("menu.ai.settings"), action: onAiSettings },
      ],
    },
    {
      id: "help",
      label: t("menu.help"),
      items: [
        { label: t("menu.help.about", { name: config.name }), action: onAbout },
        { label: t("menu.help.documentation"), action: () => void openPath(config.homepage) },
        { label: t("menu.help.check_update"), action: onUpdate },
        { label: t("menu.help.publish_log"), action: () => void openPath(`${config.homepage}#publishlog`) },
        { separator: true },
        { label: t("menu.help.feedback"), action: onFeedback },
      ],
    },
  ];

  return (
    <nav className="menubar">
      {menus.map((menu) => (
        <div className="menubar-item" key={menu.id}>
          <button
            className={`menubar-button ${active === menu.id ? "active" : ""}`}
            onClick={() => setActive(active === menu.id ? null : menu.id)}
            onMouseEnter={() => active && setActive(menu.id)}
          >
            {menu.label}
          </button>
          <Fade show={active === menu.id}>
            {active === menu.id && (
              <>
                <div className="menubar-overlay" onMouseDown={() => setActive(null)} />
                <div className="menu-dropdown">
                  {menu.items.map((item, index) =>
                    item.separator ? (
                      <div className="menu-separator" key={`sep-${index}`} />
                    ) : (
                      <button
                        key={item.label}
                        className="menu-entry"
                        onClick={() => {
                          setActive(null);
                          item.action?.();
                        }}
                      >
                        {item.label}
                      </button>
                    ),
                  )}
                </div>
              </>
            )}
          </Fade>
        </div>
      ))}
      {settings && (
        <div className="menubar-controls">
          <button
            className="menubar-theme"
            title={t("settings.open")}
            aria-label={t("settings.open")}
            onClick={onOpenSettings}
          >
            <span className="menubar-theme-dot" aria-hidden />
            <svg viewBox="0 0 24 24" width={15} height={15} fill="none" stroke="currentColor" strokeWidth={1.7} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
              <circle cx="12" cy="12" r="2.7" />
              <circle cx="12" cy="12" r="6.1" />
              <path d="M12 3.9v2M12 18.1v2M3.9 12h2M18.1 12h2M6.3 6.3l1.4 1.4M16.3 16.3l1.4 1.4M17.7 6.3l-1.4 1.4M7.7 16.3l-1.4 1.4" />
            </svg>
          </button>
          <Select
            value={settings.language}
            ariaLabel={t("menu.language")}
            options={LANGUAGE_OPTIONS.map((code) => ({
              value: code,
              label: LANGUAGE_LABELS[code],
            }))}
            onChange={(value) => update({ language: value as (typeof LANGUAGE_OPTIONS)[number] })}
          />
        </div>
      )}
    </nav>
  );
}
