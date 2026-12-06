import { useCallback, useEffect, useState } from "react";
import { useI18n } from "../../context/I18nContext";
import PageHeader from "../PageHeader";
import CleanupPanel from "../CleanupPanel";
import AiDialog from "../AiDialog";
import { indexVolumes } from "../../lib/index";
import { defaultPath, getScanRoot } from "../../lib/scan";
import type { VolumeInfo } from "../../types/index";

export default function CleanupPage() {
  const { t } = useI18n();
  const [root, setRoot] = useState<string | null>(null);
  const [target, setTarget] = useState<string | null>(null);
  const [refreshToken, setRefreshToken] = useState(0);
  const [ai, setAi] = useState({ open: false, key: 0, subject: "", prompt: "" });
  const [volumes, setVolumes] = useState<VolumeInfo[]>([]);

  // Read the scan root once. Later visits keep the selected drive and the
  // existing results instead of resetting the page.
  useEffect(() => {
    let disposed = false;
    (async () => {
      const scanned = await getScanRoot().catch(() => null);
      const base = scanned?.path ?? (await defaultPath().catch(() => ""));
      if (disposed) return;
      setRoot(scanned?.path ?? null);
      setTarget(base || null);
    })();
    return () => {
      disposed = true;
    };
  }, []);

  useEffect(() => {
    let disposed = false;
    void indexVolumes()
      .then((list) => {
        if (!disposed) setVolumes(list);
      })
      .catch(() => undefined);
    return () => {
      disposed = true;
    };
  }, []);

  const chooseVolume = (letter: string) => {
    const next = `${letter}:\\`;
    setRoot(next);
    setTarget(next);
    setRefreshToken((value) => value + 1);
  };

  const activeLetter = target?.match(/^([A-Za-z]):/)?.[1]?.toUpperCase() ?? null;

  const handleCleaned = useCallback(() => undefined, []);

  const handleAi = (subject: string, prompt: string) => {
    setAi((previous) => ({
      open: true,
      key: previous.key + 1,
      subject,
      prompt,
    }));
  };

  return (
    <div className="ws-page ws-page-fill">
      <PageHeader
        title={t("nav.cleanup")}
        description={t("page.cleanup.subtitle")}
        actions={
          <>
            {volumes.length > 0 && (
              <div className="cleanup-drives">
                {volumes.map((volume) => (
                  <button
                    key={volume.letter}
                    className={`drive-chip ${activeLetter === volume.letter.toUpperCase() ? "active" : ""}`}
                    title={volume.label || `${volume.letter}:`}
                    onClick={() => chooseVolume(volume.letter)}
                  >
                    {volume.letter}:
                  </button>
                ))}
              </div>
            )}
            {target && (
              <span className="ws-head-note" title={target}>
                {target}
              </span>
            )}
          </>
        }
      />
      <div className="ws-card ws-card-fill">
        <CleanupPanel
          root={root}
          refreshToken={refreshToken}
          mainScanning={false}
          onCleaned={handleCleaned}
          onAiAnalyze={handleAi}
        />
      </div>
      <AiDialog
        key={ai.key}
        open={ai.open}
        subject={ai.subject}
        initialPrompt={ai.prompt}
        onClose={() => setAi((previous) => ({ ...previous, open: false }))}
        onConfigure={() => {
          setAi((previous) => ({ ...previous, open: false }));
          window.dispatchEvent(new CustomEvent("ncduwin:open-ai-settings"));
        }}
      />
    </div>
  );
}
