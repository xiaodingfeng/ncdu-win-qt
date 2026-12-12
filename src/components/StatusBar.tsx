import { useEffect, useState } from "react";
import { useI18n } from "../context/I18nContext";
import { subscribeScanProgress } from "../lib/scan";
import { formatCount, formatDuration, formatSize } from "../lib/format";
import type { ScanProgress } from "../types/scan";

interface StatusBarProps {
  scanning: boolean;
  cancelling: boolean;
  error: string | null;
  notice: string | null;
  selectedCount: number;
  /** Combined size of the selected entries, shown next to the count. */
  selectedSize?: number;
  /** Elapsed time of the last finished scan, kept visible while idle. */
  elapsedMs?: number | null;
}

export default function StatusBar({
  scanning,
  cancelling,
  error,
  notice,
  selectedCount,
  selectedSize = 0,
  elapsedMs = null,
}: StatusBarProps) {
  const { t } = useI18n();
  const [progress, setProgress] = useState<ScanProgress | null>(null);

  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | undefined;
    void subscribeScanProgress((payload) => {
      if (!disposed) setProgress(payload);
    }).then((stop) => {
      if (disposed) stop();
      else unlisten = stop;
    });
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);

  useEffect(() => {
    if (!scanning) setProgress(null);
  }, [scanning]);

  const statusText = (() => {
    if (error) return error;
    if (scanning) {
      const phase =
        progress?.engine === "mft"
          ? progress.phase === "enumerating"
            ? t("scan.phase.enumerating")
            : progress.phase === "readingMft"
              ? t("scan.phase.reading_mft")
              : progress.phase === "buildingTree"
                ? t("scan.phase.building_tree")
                : t("scan.engine_mft")
          : cancelling
            ? t("status.cancelling")
            : t("status.scanning", { path: progress?.path ?? "" });
      const count = progress?.count ? ` (${formatCount(progress.count)})` : "";
      const time =
        progress?.elapsedMs != null ? ` · ${formatDuration(progress.elapsedMs, t)}` : "";
      return `${phase}${count}${time}`;
    }
    if (notice) return notice;
    if (elapsedMs != null && elapsedMs > 0) {
      return t("status.ready_elapsed", { time: formatDuration(elapsedMs, t) });
    }
    return t("status.ready");
  })();

  return (
    <footer className="status-bar">
      <span className="status-text" title={statusText}>
        {statusText}
      </span>
      {selectedCount > 0 && (
        <span className="status-selected">
          {t("page.scan.selected", { n: formatCount(selectedCount) })}
          {selectedSize > 0 ? ` · ${formatSize(selectedSize)}` : ""}
        </span>
      )}
    </footer>
  );
}
