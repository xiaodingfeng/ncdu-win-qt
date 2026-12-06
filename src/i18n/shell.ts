import type { Language } from "../types/settings";

export const LANGUAGE_OPTIONS: Language[] = ["zh", "en", "ja", "ko"];

export const LANGUAGE_LABELS: Record<Language, string> = {
  zh: "简体中文",
  en: "English",
  ja: "日本語",
  ko: "한국어",
};

// Strings that only exist in the new shell. Feature pages reuse the shared
// locales so every user-facing feature string keeps its original key.
export const SHELL_TEXT: Record<
  Language,
  { loading: string; loadError: string; retry: string; keepUpdatesOn: string; resetColors: string }
> = {
  zh: {
    loading: "正在加载设置…",
    loadError: "设置加载失败",
    retry: "重试",
    keepUpdatesOn: "保持更新开启",
    resetColors: "恢复默认",
  },
  en: {
    loading: "Loading settings…",
    loadError: "Failed to load settings",
    retry: "Retry",
    keepUpdatesOn: "Keep updates on",
    resetColors: "Reset",
  },
  ja: {
    loading: "設定を読み込み中…",
    loadError: "設定の読み込みに失敗しました",
    retry: "再試行",
    keepUpdatesOn: "更新を有効に保つ",
    resetColors: "既定に戻す",
  },
  ko: {
    loading: "설정을 불러오는 중…",
    loadError: "설정을 불러오지 못했습니다",
    retry: "다시 시도",
    keepUpdatesOn: "업데이트 유지",
    resetColors: "기본값 복원",
  },
};
