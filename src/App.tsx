import { useCallback, useEffect, useRef, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { useI18n } from "./context/I18nContext";
import { useSettings } from "./context/SettingsContext";
import { useAppConfig } from "./context/AppConfigContext";
import ScanPage from "./components/ScanPage";
import MenuBar from "./components/MenuBar";
import Sidebar, { type NavId } from "./components/Sidebar";
import OverviewPage from "./components/overview/OverviewPage";
import SearchPage from "./components/pages/SearchPage";
import SnapshotPage from "./components/pages/SnapshotPage";
import CleanupPage from "./components/pages/CleanupPage";
import MigratePage from "./components/pages/MigratePage";
import SysoptPage from "./components/pages/SysoptPage";
import AboutDialog from "./components/AboutDialog";
import UpdateDialog from "./components/UpdateDialog";
import UpdateToast from "./components/UpdateToast";
import TaskCenter from "./components/TaskCenter";
import FeedbackDialog from "./components/FeedbackDialog";
import AiSettingsDialog from "./components/AiSettingsDialog";
import AiDialog from "./components/AiDialog";
import QuickSettingsDialog from "./components/QuickSettingsDialog";
import ThemeDialog from "./components/ThemeDialog";
import { applyTheme, watchSystemTheme } from "./theme";
import { applySkin, getStoredSkin, setStoredSkin, type SkinId } from "./skins";
import {
  isEmptyCustomColors,
  loadCustomColors,
  saveCustomColors,
  withCustomColors,
  type CustomColorStore,
} from "./skins/customColors";
import type { ThemeBase } from "./skins/palettes";
import { SHELL_TEXT } from "./i18n/shell";
import "./overview.css";

type DialogId =
  | "settings"
  | "theme"
  | "about"
  | "update"
  | "feedback"
  | "aiSettings"
  | null;

interface AiDialogState {
  open: boolean;
  triggerKey: number;
  subject?: string;
  initialPrompt?: string;
}

export default function App() {
  const { settings, error, reload } = useSettings();
  const { t, language } = useI18n();
  const config = useAppConfig();
  const shell = SHELL_TEXT[language];
  const [dialog, setDialog] = useState<DialogId>(null);
  const [aiDialog, setAiDialog] = useState<AiDialogState>({ open: false, triggerKey: 0 });
  const [helpOverlay, setHelpOverlay] = useState<"update" | "about" | "feedback" | null>(null);
  const [themeOverlay, setThemeOverlay] = useState(false);
  const [page, setPage] = useState<NavId>("overview");
  const [activeNav, setActiveNav] = useState<NavId>("overview");
  const [skin, setSkin] = useState<SkinId>(() => getStoredSkin());
  // Custom colours are keyed by skin + light/dark so styles never interfere.
  const [customColors, setCustomColors] = useState<CustomColorStore>(loadCustomColors);
  const migratedCustomColors = useRef(false);
  // Pages stay mounted so tab selection, scan results and search queries
  // survive navigation. Inactive pages are only reclaimed under memory
  // pressure (see the monitor below).
  const [mountedPages, setMountedPages] = useState<Set<NavId>>(
    () => new Set<NavId>(["overview", "scan", "snapshot", "search", "cleanup", "migrate", "sysopt"]),
  );

  const openPage = (id: NavId) => {
    setPage(id);
    setActiveNav(id);
    setMountedPages((previous) =>
      previous.has(id) ? previous : new Set(previous).add(id),
    );
  };

  const openScan = (target: string, scan: boolean) => {
    openPage("scan");
    window.dispatchEvent(new CustomEvent("ncduwin:open-scan", { detail: { path: target, scan } }));
  };

  const openCleanup = () => {
    openPage("cleanup");
  };

  const handleNavigate = (id: NavId) => {
    openPage(id);
  };

  useEffect(() => {
    // Chromium exposes a rough heap estimate. Only when it is close to the
    // limit do we drop background pages; normal navigation keeps everything.
    const checkMemory = () => {
      const memory = (
        performance as Performance & {
          memory?: { usedJSHeapSize: number; jsHeapSizeLimit: number };
        }
      ).memory;
      if (!memory || memory.jsHeapSizeLimit <= 0) return;
      if (memory.usedJSHeapSize / memory.jsHeapSizeLimit < 0.85) return;
      setMountedPages((previous) =>
        previous.size <= 1 ? previous : new Set<NavId>([page]),
      );
    };
    const timer = window.setInterval(checkMemory, 30_000);
    return () => window.clearInterval(timer);
  }, [page]);

  useEffect(() => {
    // Keep the native window title in sync with the selected language.
    void getCurrentWindow()
      .setTitle(t("app.title", { name: config.name }))
      .catch(() => undefined);
  }, [t, config.name]);

  const commitCustomColors = useCallback(
    (targetSkin: SkinId, base: ThemeBase, colors: Record<string, string>) => {
      setCustomColors((previous) => {
        const next = withCustomColors(previous, targetSkin, base, colors);
        saveCustomColors(next);
        return next;
      });
    },
    [],
  );

  useEffect(() => {
    // Older builds kept a single global custom palette. Attribute it to the
    // default skin once so existing choices survive the per-skin upgrade.
    if (!settings || migratedCustomColors.current) return;
    migratedCustomColors.current = true;
    const migrationKey = "ncduwin.ui.custom-colors.migrated";
    try {
      if (localStorage.getItem(migrationKey) === "1") return;
      localStorage.setItem(migrationKey, "1");
    } catch {
      // Without storage the rest of this effect is best-effort anyway.
    }
    const legacy = settings.customTheme;
    if (isEmptyCustomColors(customColors) && legacy && Object.keys(legacy.colors).length > 0) {
      commitCustomColors("classic", legacy.base, legacy.colors);
    }
  }, [settings, customColors, commitCustomColors]);

  useEffect(() => {
    if (!settings) return;
    const apply = () =>
      applyTheme(settings.theme, skin, settings.customTheme, customColors);
    apply();
    return settings.theme === "system" ? watchSystemTheme(apply) : undefined;
  }, [settings, skin, customColors]);

  useEffect(() => {
    applySkin(skin);
  }, [skin]);

  const changeSkin = (id: SkinId) => {
    setStoredSkin(id);
    setSkin(id);
  };

  useEffect(() => {
    const openAiSettings = () => setDialog("aiSettings");
    window.addEventListener("ncduwin:open-ai-settings", openAiSettings);
    return () => window.removeEventListener("ncduwin:open-ai-settings", openAiSettings);
  }, []);

  useEffect(() => {
    // One shared AI dialog for every entry point (menu Q&A, right-click
    // analysis, cleanup analysis). A fresh triggerKey resets the view even
    // when the dialog is already open.
    const openAnalysis = (event: Event) => {
      const detail = (event as CustomEvent<{ subject?: string; prompt?: string }>).detail;
      setDialog(null);
      setAiDialog((previous) => ({
        open: true,
        triggerKey: previous.triggerKey + 1,
        subject: detail?.subject,
        initialPrompt: detail?.prompt,
      }));
    };
    window.addEventListener("ncduwin:open-ai-analysis", openAnalysis);
    return () => window.removeEventListener("ncduwin:open-ai-analysis", openAnalysis);
  }, []);

  const openAiQa = () => {
    setDialog(null);
    setAiDialog((previous) => ({
      open: true,
      triggerKey: previous.triggerKey + 1,
      subject: undefined,
      initialPrompt: undefined,
    }));
  };

  useEffect(() => {
    // Search lives on its own page now; menu actions and the overview's
    // category links both route here instead of opening an overlay.
    const openSearch = () => openPage("search");
    const onAction = (event: Event) => {
      const action = (event as CustomEvent<string>).detail;
      if (action === "global-search") openSearch();
      else if (action === "app-sync") openPage("migrate");
      else if (action === "open" || action === "ai-analyze") openPage("scan");
    };
    // Only "locate" needs the analysis page in front of the user. Other file
    // actions open their (portalled) dialogs in place, so search / cleanup
    // menus never yank the user to another page.
    const goScan = () => openPage("scan");
    const scanActions = ["ncduwin:locate"];
    window.addEventListener("ncduwin:action", onAction);
    window.addEventListener("ncduwin:global-search-query", openSearch);
    for (const name of scanActions) window.addEventListener(name, goScan);
    return () => {
      window.removeEventListener("ncduwin:action", onAction);
      window.removeEventListener("ncduwin:global-search-query", openSearch);
      for (const name of scanActions) window.removeEventListener(name, goScan);
    };
  }, []);

  useEffect(() => {
    // Search is a page now, so the global shortcut has to route here as well.
    const onKey = (event: KeyboardEvent) => {
      const mod = event.ctrlKey || event.metaKey;
      if (!mod) return;
      const key = event.key.toLowerCase();
      if ((key === "f" && event.shiftKey) || (key === "k" && !event.shiftKey)) {
        event.preventDefault();
        event.stopPropagation();
        openPage("search");
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);

  useEffect(() => {
    // The WebView's default context menu has nothing useful; every actionable
    // menu is rendered by the component that owns the row or cell.
    const suppress = (event: Event) => event.preventDefault();
    document.addEventListener("contextmenu", suppress, true);
    return () => document.removeEventListener("contextmenu", suppress, true);
  }, []);

  if (!settings) {
    return (
      <div className="loading-screen">
        <span>{error ? `${shell.loadError}: ${error}` : shell.loading}</span>
        {error && (
          <button className="btn" onClick={() => void reload()}>
            {shell.retry}
          </button>
        )}
      </div>
    );
  }

  return (
    <div className="app">
      <MenuBar
        onAbout={() => setDialog("about")}
        onUpdate={() => setDialog("update")}
        onFeedback={() => setDialog("feedback")}
        onAiSettings={() => setDialog("aiSettings")}
        onAiQa={openAiQa}
        onOpenSettings={() => setDialog("settings")}
      />
      <div className="app-body">
        <Sidebar
          active={activeNav}
          onSelect={handleNavigate}
          collapsible={skin === "classic"}
          skin={skin}
        />
        <main className="app-content">
          {mountedPages.has("overview") && (
            <div className={`page-slot ${page === "overview" ? "active" : ""}`}>
              <OverviewPage onOpenScan={openScan} onOpenCleanup={openCleanup} />
            </div>
          )}
          {mountedPages.has("scan") && (
            <div className={`page-slot ${page === "scan" ? "active" : ""}`}>
              <ScanPage />
            </div>
          )}
          {mountedPages.has("snapshot") && (
            <div className={`page-slot ${page === "snapshot" ? "active" : ""}`}>
              <SnapshotPage />
            </div>
          )}
          {mountedPages.has("search") && (
            <div className={`page-slot ${page === "search" ? "active" : ""}`}>
              <SearchPage active={page === "search"} />
            </div>
          )}
          {mountedPages.has("cleanup") && (
            <div className={`page-slot ${page === "cleanup" ? "active" : ""}`}>
              <CleanupPage />
            </div>
          )}
          {mountedPages.has("migrate") && (
            <div className={`page-slot ${page === "migrate" ? "active" : ""}`}>
              <MigratePage />
            </div>
          )}
          {mountedPages.has("sysopt") && (
            <div className={`page-slot ${page === "sysopt" ? "active" : ""}`}>
              <SysoptPage />
            </div>
          )}
        </main>
      </div>
      <UpdateToast />
      <TaskCenter />

      <QuickSettingsDialog
        open={dialog === "settings"}
        onClose={() => setDialog(null)}
        onOpenAdvancedTheme={() => setThemeOverlay(true)}
        onCheckUpdate={() => setHelpOverlay("update")}
        onOpenAbout={() => setHelpOverlay("about")}
        onOpenFeedback={() => setHelpOverlay("feedback")}
        skin={skin}
        onSkinChange={changeSkin}
        customColors={customColors}
        onCustomColorsChange={commitCustomColors}
      />
      <ThemeDialog
        open={dialog === "theme"}
        onClose={() => setDialog(null)}
        skin={skin}
        customColors={customColors}
        onCustomColorsChange={commitCustomColors}
      />
      <AboutDialog open={dialog === "about"} onClose={() => setDialog(null)} />
      <UpdateDialog open={dialog === "update"} onClose={() => setDialog(null)} />
      <FeedbackDialog open={dialog === "feedback"} onClose={() => setDialog(null)} />
      <ThemeDialog
        open={themeOverlay}
        onClose={() => setThemeOverlay(false)}
        skin={skin}
        customColors={customColors}
        onCustomColorsChange={commitCustomColors}
      />
      <AboutDialog open={helpOverlay === "about"} onClose={() => setHelpOverlay(null)} />
      <UpdateDialog open={helpOverlay === "update"} onClose={() => setHelpOverlay(null)} />
      <FeedbackDialog open={helpOverlay === "feedback"} onClose={() => setHelpOverlay(null)} />
      <AiSettingsDialog open={dialog === "aiSettings"} onClose={() => setDialog(null)} />
      <AiDialog
        open={aiDialog.open}
        triggerKey={aiDialog.triggerKey}
        subject={aiDialog.subject}
        systemPrompt={aiDialog.initialPrompt ? undefined : t("ai.qa.system")}
        initialPrompt={aiDialog.initialPrompt}
        onClose={() => setAiDialog((previous) => ({ ...previous, open: false }))}
        onConfigure={() => {
          setAiDialog((previous) => ({ ...previous, open: false }));
          setDialog("aiSettings");
        }}
      />

      {error && <div className="global-error">{error}</div>}
    </div>
  );
}
