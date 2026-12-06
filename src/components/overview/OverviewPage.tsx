import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useI18n } from "../../context/I18nContext";
import { subscribeIndex } from "../../lib/index";
import { categoryExtensions, knownExtensions } from "../../lib/fileType";
import { getCleanupEstimate, subscribeCleanupEstimate } from "../../lib/cleanup";
import { formatCount, formatSize } from "../../lib/format";
import {
  getDirectoryTop,
  getFileTypeStats,
  getOverviewSummary,
  getOverviewTreemap,
  refreshOverviewStats,
} from "../../lib/overview";
import type {
  DirectoryTopResponse,
  FileTypeCategory,
  FileTypeStatsResponse,
  OverviewSummary,
  OverviewTreemapResponse,
} from "../../types/overview";
import DirectoryRankingCard from "./DirectoryRankingCard";
import FileTypeCard from "./FileTypeCard";
import OverviewTreemapCard from "./OverviewTreemapCard";
import { formatScanTime } from "./shared";

interface Props {
  onOpenScan: (path: string, scan: boolean) => void;
  onOpenCleanup: () => void;
}

const HEALTH_STATE: Record<string, string> = {
  ok: "ok",
  warning: "warn",
  critical: "danger",
  partial: "warn",
  noIndex: "idle",
};

function volumeRoot(volume: string | null | undefined): string {
  return volume ? `${volume}:\\` : "C:\\";
}

function driveState(percent: number): "ok" | "warn" | "danger" {
  if (percent >= 90) return "danger";
  if (percent >= 75) return "warn";
  return "ok";
}

export default function OverviewPage({ onOpenScan, onOpenCleanup }: Props) {
  const { t } = useI18n();
  const [summary, setSummary] = useState<OverviewSummary | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [fileTypes, setFileTypes] = useState<FileTypeStatsResponse | null>(null);
  const [top, setTop] = useState<DirectoryTopResponse | null>(null);
  const [treemap, setTreemap] = useState<OverviewTreemapResponse | null>(null);
  const [treemapPath, setTreemapPath] = useState<string | null>(null);
  const [includeFiles, setIncludeFiles] = useState(false);
  const [tick, setTick] = useState(0);
  const [busy, setBusy] = useState(true);
  const [detailBusy, setDetailBusy] = useState(false);
  const [treemapBusy, setTreemapBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const bootstrapped = useRef(false);
  const detailSeq = useRef(0);
  const treeSeq = useRef(0);
  const reload = useCallback(() => setTick((value) => value + 1), []);

  const storedEstimate = useSyncExternalStore(subscribeCleanupEstimate, getCleanupEstimate);

  // Summary + volume list. Re-runs when the selected volume changes or the
  // index reports a new generation.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        if (!bootstrapped.current) {
          bootstrapped.current = true;
          await refreshOverviewStats().catch(() => undefined);
        }
        const data = await getOverviewSummary(selected);
        if (cancelled) return;
        setSummary(data);
        setError(null);
        setSelected((prev) => prev ?? data.selectedVolume);
      } catch (reason) {
        if (!cancelled) setError(String(reason));
      } finally {
        if (!cancelled) setBusy(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [selected, tick]);

  // File types + folder ranking. These do not depend on the treemap drill
  // path, so drilling into a folder does not recompute them.
  useEffect(() => {
    if (!selected) {
      setFileTypes(null);
      setTop(null);
      return;
    }
    const seq = ++detailSeq.current;
    setDetailBusy(true);
    (async () => {
      const [types, ranking] = await Promise.all([
        getFileTypeStats(selected).catch(() => null),
        getDirectoryTop(selected, null, 5, "size").catch(() => null),
      ]);
      if (seq !== detailSeq.current) return;
      setFileTypes(types);
      setTop(ranking);
      setDetailBusy(false);
    })();
  }, [selected, tick]);

  // Treemap for the current drill-down path.
  useEffect(() => {
    if (!selected) {
      setTreemap(null);
      return;
    }
    const seq = ++treeSeq.current;
    setTreemapBusy(true);
    (async () => {
      const layout = await getOverviewTreemap(selected, treemapPath, 100, includeFiles).catch(() => null);
      if (seq !== treeSeq.current) return;
      setTreemap(layout);
      setTreemapBusy(false);
    })();
  }, [selected, treemapPath, includeFiles, tick]);

  // Refresh after an index build finishes.
  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | undefined;
    let timer: number | undefined;
    subscribeIndex({
      onStatus: (status) => {
        if (disposed) return;
        if (status.status === "ready") {
          if (timer) window.clearTimeout(timer);
          timer = window.setTimeout(() => reload(), 600);
        }
      },
      onProgress: () => undefined,
    })
      .then((fn) => {
        if (disposed) fn();
        else unlisten = fn;
      })
      .catch(() => undefined);
    return () => {
      disposed = true;
      if (timer) window.clearTimeout(timer);
      unlisten?.();
    };
  }, [reload]);

  const selectedVolume = summary?.volumes.find((volume) => volume.volume === selected) ?? null;
  const volumeList = summary?.volumes ?? [];
  const lastScan = selectedVolume?.lastScanAt ?? null;
  const estimate =
    storedEstimate && storedEstimate.volume === (selected ?? "").toUpperCase()
      ? storedEstimate
      : null;

  const selectVolume = (volume: string) => {
    if (volume === selected) return;
    setSelected(volume);
    // Keep the previous cards on screen while the new volume loads; replacing
    // them with skeletons made the whole page flash on every click.
    setTreemapPath(null);
  };

  // File-type slices always continue in the global search page. Categories
  // map to an `ext:` OR filter; "other" becomes "everything except known
  // extensions" so the same page can still narrow it down.
  const openCategory = (category: FileTypeCategory) => {
    const extensions = categoryExtensions(category);
    const query =
      category === "other"
        ? knownExtensions()
            .map((extension) => `!ext:${extension}`)
            .join(" ")
        : extensions.map((extension) => `ext:${extension}`).join(" | ");
    if (!query) return;
    window.dispatchEvent(new CustomEvent("ncduwin:global-search-query", { detail: query }));
  };

  const volumeState = selectedVolume ? driveState(selectedVolume.usedPercent) : "ok";
  const availablePercent = selectedVolume ? Math.max(0, 100 - selectedVolume.usedPercent) : 0;
  const volumeLabel =
    selectedVolume?.label.trim() || t("overview.local_disk");
  const indexState = !selectedVolume
    ? ""
    : selectedVolume.statsStatus === "ready"
      ? `${formatCount(selectedVolume.indexedEntries)} ${t("overview.items")}`
      : selectedVolume.statsStatus === "building"
        ? t("overview.index_building")
        : selectedVolume.indexed
          ? t("overview.index_stored")
          : t("overview.not_indexed");

  return (
    <div className="overview-page">
      <header className="ov-page-head">
        <div className="ov-page-titles">
          <h1>{t("overview.title")}</h1>
        </div>
      </header>

      {error && <div className="ov-error">{t("overview.error", { msg: error })}</div>}

      {busy && !summary ? (
        <div className="ov-loading">
          <span className="spinner" aria-hidden />
          {t("overview.loading")}
        </div>
      ) : volumeList.length === 0 ? (
        <div className="ov-empty-page">
          <div className="ov-empty-art" aria-hidden>
            <svg viewBox="0 0 120 120" fill="none" stroke="currentColor" strokeWidth={2.4} strokeLinecap="round" strokeLinejoin="round">
              <rect x="18" y="30" width="84" height="56" rx="10" />
              <path d="M18 58h84" />
              <circle cx="86" cy="72" r="4" fill="currentColor" stroke="none" />
              <path d="M40 20v-6M60 20v-6M80 20v-6" />
            </svg>
          </div>
          <h2>{t("overview.empty.title")}</h2>
          <p>{t("overview.empty.body")}</p>
          <button className="ov-primary" onClick={() => onOpenScan(volumeRoot(selected ?? "C"), true)}>
            {t("overview.empty.action")}
          </button>
        </div>
      ) : (
        <>
          <section className="ov-hero">
            <div className="ov-hero-disks" role="tablist" aria-label={t("overview.title")}>
              {volumeList.map((volume) => {
                const state = driveState(volume.usedPercent);
                return (
                  <button
                    key={volume.volume}
                    role="tab"
                    aria-selected={volume.volume === selected}
                    className={`ov-disk ${volume.volume === selected ? "active" : ""}`}
                    onClick={() => selectVolume(volume.volume)}
                    title={`${volume.volume}: ${volume.label.trim() || t("overview.local_disk")}`}
                  >
                    <span className={`ov-disk-icon ${state}`}>{volume.volume}:</span>
                    <span className="ov-disk-name">{volume.label.trim() || t("overview.local_disk")}</span>
                    <span className={`ov-disk-pct ${state}`}>{Math.round(volume.usedPercent)}%</span>
                  </button>
                );
              })}
            </div>

            {selectedVolume && (
              <div className="ov-hero-body">
                <div className="ov-hero-main">
                  <div className="ov-hero-head">
                    <div className="ov-hero-identity">
                      <strong>
                        {selectedVolume.volume}: {volumeLabel}
                      </strong>
                      <span>
                        {selectedVolume.dataFreshness === "stale"
                          ? t("overview.data_stale", {
                              time: formatScanTime(lastScan, t("overview.never_scanned")),
                            })
                          : t("overview.last_scan", {
                              time: formatScanTime(lastScan, t("overview.never_scanned")),
                            })}
                        {indexState ? ` · ${indexState}` : ""}
                      </span>
                    </div>
                    {summary?.health && (
                      <span className={`vol-health ${HEALTH_STATE[summary.health.level] ?? "idle"}`}>
                        {t(`overview.health.${summary.health.level}`)}
                      </span>
                    )}
                  </div>

                  <div className="ov-hero-numbers">
                    <strong>{formatSize(selectedVolume.usedBytes)}</strong>
                    <span>/ {formatSize(selectedVolume.totalBytes)}</span>
                    <span className={`vol-percent ${volumeState}`}>
                      {Math.round(selectedVolume.usedPercent)}% {t("overview.hero.used")}
                    </span>
                  </div>

                  <div className="vol-track big">
                    <span
                      className={volumeState}
                      style={{ width: `${Math.min(100, Math.max(0, selectedVolume.usedPercent))}%` }}
                    />
                  </div>

                  <div className="ov-hero-foot">
                    <span>{t("overview.hero.free", { size: formatSize(selectedVolume.freeBytes) })}</span>
                    <span>{t("overview.hero.available", { pct: Math.round(availablePercent) })}</span>
                    {selectedVolume.engine && (
                      <span>
                        {selectedVolume.engine === "mft"
                          ? t("overview.history.engine_mft")
                          : t("overview.history.engine_walk")}
                      </span>
                    )}
                  </div>
                </div>

                <div className="ov-hero-side">
                  <div className="ov-cleanup-insight">
                    <span className="cleanup-estimate-label">{t("overview.cleanup.estimate_label")}</span>
                    <strong className="cleanup-estimate-value">
                      {estimate
                        ? estimate.size > 0
                          ? formatSize(estimate.size)
                          : t("overview.cleanup.none")
                        : t("overview.cleanup.pending")}
                    </strong>
                    <span className="ov-cleanup-hint">
                      {estimate && estimate.size > 0
                        ? t("overview.cleanup.estimate_hint", { count: estimate.count })
                        : t("overview.cleanup.note_short")}
                    </span>
                  </div>
                  <div className="ov-hero-buttons">
                    <button
                      className="ov-primary"
                      onClick={() => onOpenScan(volumeRoot(selected), true)}
                      disabled={!selected}
                    >
                      {t("overview.analyze")}
                    </button>
                    <button
                      className="ov-btn"
                      onClick={onOpenCleanup}
                      disabled={!selectedVolume.indexed}
                    >
                      {t("overview.cleanup.open")}
                    </button>
                  </div>
                </div>
              </div>
            )}
          </section>

          {!selectedVolume?.indexed && (
            <div className="ov-banner subtle">{t("overview.no_index_hint")}</div>
          )}

          <section className="ov-workbench">
            <OverviewTreemapCard
              volume={selected ?? "C"}
              path={treemapPath}
              data={treemap}
              loading={treemapBusy}
              error={!treemapBusy && !treemap}
              includeFiles={includeFiles}
              onToggleFiles={() => setIncludeFiles((value) => !value)}
              onDrill={(path) => setTreemapPath(path)}
            />
            <DirectoryRankingCard
              data={top}
              loading={detailBusy}
              error={!detailBusy && !top}
              onDrill={(path) => setTreemapPath(path)}
            />
          </section>

          <FileTypeCard
            data={fileTypes}
            loading={detailBusy}
            error={!detailBusy && !fileTypes}
            onSelectCategory={openCategory}
          />
        </>
      )}
    </div>
  );
}
