import { Fragment, useCallback, useEffect, useMemo, useState } from "react";
import { useI18n } from "../../context/I18nContext";
import PageHeader from "../PageHeader";
import Modal from "../Modal";
import Fade from "../Fade";
import { formatCount, formatSize } from "../../lib/format";
import {
  ensureIndexLoaded,
  indexBuild,
  indexStatus,
  indexVolumes,
  subscribeIndex,
} from "../../lib/index";
import {
  snapshotChildren,
  snapshotCompare,
  snapshotDelete,
  snapshotDeleteAll,
  snapshotList,
  snapshotTake,
} from "../../lib/snapshot";
import { openDirectory, revealPath } from "../../lib/ops";
import type { IndexStatus, VolumeInfo } from "../../types/index";
import type {
  ChangeKind,
  ChildrenResponse,
  CompareResponse,
  DirChange,
  ExtChange,
  FileChange,
  SnapshotMeta,
} from "../../types/snapshot";
import "../../snapshot.css";

const DIR_PREVIEW = 14;
const EXT_PREVIEW = 10;
const FILTERS: Array<"all" | ChangeKind> = ["all", "grown", "new", "shrunk", "removed"];
const EMPTY_DIRS: DirChange[] = [];
const EMPTY_FILES: FileChange[] = [];
const EMPTY_CHILDREN: ChildrenResponse = { dirs: EMPTY_DIRS, files: EMPTY_FILES };

type IndexState = "unknown" | "ready" | "busy" | "missing";

function formatStamp(seconds: number): string {
  const date = new Date(seconds * 1000);
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** Auto name used when the user leaves the note empty: drive + timestamp. */
function defaultName(volume: string, seconds: number, millis: number): string {
  const date = new Date(millis > 0 ? millis : seconds * 1000);
  const pad = (value: number, width = 2) => String(value).padStart(width, "0");
  const day = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  const time = `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}.${pad(date.getMilliseconds(), 3)}`;
  return `${volume}: ${day} ${time}`;
}

function formatSigned(bytes: number): string {
  if (bytes === 0) return formatSize(0);
  return `${bytes > 0 ? "+" : "-"}${formatSize(Math.abs(bytes))}`;
}

function signClass(value: number): "up" | "down" | "flat" {
  if (value > 0) return "up";
  if (value < 0) return "down";
  return "flat";
}

function splitPath(path: string): [string, string] {
  const index = path.lastIndexOf("\\");
  if (index < 0) return ["", path];
  return [path.slice(0, index + 1), path.slice(index + 1)];
}

/** Keeps A/B valid after a deletion and fills in the two newest snapshots. */
function resolveSelection(
  list: SnapshotMeta[],
  currentA: string | null,
  currentB: string | null,
): { a: string | null; b: string | null } {
  const ids = new Set(list.map((item) => item.id));
  let a = currentA && ids.has(currentA) ? currentA : null;
  let b = currentB && ids.has(currentB) ? currentB : null;
  if (a && b && a === b) a = null;
  if (list.length < 2) return { a, b };
  if (!a && !b) return { a: list[1].id, b: list[0].id };
  if (!b) {
    const candidate = list.find((item) => item.id !== a);
    if (candidate) b = candidate.id;
  }
  if (!a) {
    const candidate = list.find((item) => item.id !== b);
    if (candidate) a = candidate.id;
  }
  return { a, b };
}

function meterWidth(delta: number, maxDelta: number): number {
  if (maxDelta <= 0) return 0;
  return Math.min(100, (Math.abs(delta) / maxDelta) * 50);
}

function ChevronIcon({ size = 12 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      <path d="m9 6 6 6-6 6" />
    </svg>
  );
}

function FolderIcon() {
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      <path d="M3.5 7.2A1.7 1.7 0 0 1 5.2 5.5h4.1l1.9 2.1h7.6a1.7 1.7 0 0 1 1.7 1.7v7.5a1.7 1.7 0 0 1-1.7 1.7H5.2a1.7 1.7 0 0 1-1.7-1.7z" />
    </svg>
  );
}

function FileIcon() {
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      <path d="M6.5 3.5h7l4 4v11a1.5 1.5 0 0 1-1.5 1.5h-9.5A1.5 1.5 0 0 1 5 18.5V5a1.5 1.5 0 0 1 1.5-1.5z" />
      <path d="M13.5 3.5v4h4" />
    </svg>
  );
}

/** Shared right-hand cells: before → after, bidirectional bar, delta, kind. */
function ChangeCells({
  before,
  after,
  delta,
  kind,
  maxDelta,
}: {
  before: number;
  after: number;
  delta: number;
  kind: ChangeKind;
  maxDelta: number;
}) {
  const { t } = useI18n();
  const width = meterWidth(delta, maxDelta);
  const up = delta >= 0;
  return (
    <>
      <span className="snap-ba">
        {formatSize(before)} → {formatSize(after)}
      </span>
      <span className="snap-meter" aria-hidden>
        {width > 0 && (
          <i
            className={`snap-meter-fill ${up ? "up" : "down"}`}
            style={up ? { left: "50%", width: `${width}%` } : { right: "50%", width: `${width}%` }}
          />
        )}
      </span>
      <span className={`snap-delta ${up ? "up" : "down"}`}>{formatSigned(delta)}</span>
      <span className={`snap-kind ${up ? "up" : "down"}`}>{t(`snap.kind.${kind}`)}</span>
    </>
  );
}

function DirRow({
  item,
  maxDelta,
  leafOnly,
  onDrill,
  onReveal,
}: {
  item: DirChange;
  maxDelta: number;
  leafOnly?: boolean;
  onDrill: (item: DirChange) => void;
  onReveal: (item: DirChange) => void;
}) {
  const { t } = useI18n();
  const [parent, leaf] = splitPath(item.path);
  return (
    <div
      className="snap-row snap-row-dbl"
      title={t("snap.dblclick_hint")}
      onDoubleClick={() => onReveal(item)}
    >
      <span className="snap-name" title={item.path}>
        {item.drillable ? (
          <button
            type="button"
            className="snap-drill-btn"
            title={t("snap.open_dir")}
            aria-label={t("snap.open_dir")}
            onClick={(event) => {
              event.stopPropagation();
              onDrill(item);
            }}
            onDoubleClick={(event) => event.stopPropagation()}
          >
            <ChevronIcon size={12} />
          </button>
        ) : (
          <span className="snap-entry-icon" aria-hidden>
            <FolderIcon />
          </span>
        )}
        <span className="snap-path-text">
          {!leafOnly && parent && <span className="snap-path-parent">{parent}</span>}
          <span className="snap-path-leaf">{leaf || item.path}</span>
        </span>
      </span>
      <ChangeCells
        before={item.before}
        after={item.after}
        delta={item.delta}
        kind={item.kind}
        maxDelta={maxDelta}
      />
    </div>
  );
}

function FileRow({
  item,
  maxDelta,
  leafOnly,
  onReveal,
}: {
  item: FileChange;
  maxDelta: number;
  leafOnly?: boolean;
  onReveal: (item: FileChange) => void;
}) {
  const { t } = useI18n();
  const [parent, leaf] = splitPath(item.path);
  return (
    <div
      className="snap-row snap-row-dbl"
      title={t("snap.dblclick_hint")}
      onDoubleClick={() => onReveal(item)}
    >
      <span className="snap-name" title={item.path}>
        <span className="snap-entry-icon file" aria-hidden>
          <FileIcon />
        </span>
        <span className="snap-path-text">
          {!leafOnly && parent && <span className="snap-path-parent">{parent}</span>}
          <span className="snap-path-leaf snap-file-leaf">{leaf || item.path}</span>
        </span>
      </span>
      <ChangeCells
        before={item.before}
        after={item.after}
        delta={item.delta}
        kind={item.kind}
        maxDelta={maxDelta}
      />
    </div>
  );
}

function ExtRow({ item, maxDelta }: { item: ExtChange; maxDelta: number }) {
  const { t } = useI18n();
  const label = item.ext ? `.${item.ext}` : t("snap.no_ext");
  const width = meterWidth(item.delta, maxDelta);
  const up = item.delta >= 0;
  return (
    <div className="snap-row">
      <span className="snap-name snap-ext-name" title={label}>
        {label}
      </span>
      <span className="snap-ba">
        {formatSize(item.before)} → {formatSize(item.after)}
      </span>
      <span className="snap-meter" aria-hidden>
        {width > 0 && (
          <i
            className={`snap-meter-fill ${up ? "up" : "down"}`}
            style={up ? { left: "50%", width: `${width}%` } : { right: "50%", width: `${width}%` }}
          />
        )}
      </span>
      <span className={`snap-delta ${up ? "up" : "down"}`}>{formatSigned(item.delta)}</span>
    </div>
  );
}

export default function SnapshotPage() {
  const { t } = useI18n();
  const [volumes, setVolumes] = useState<VolumeInfo[]>([]);
  const [volume, setVolume] = useState<string | null>(null);
  const [rawStatus, setRawStatus] = useState<IndexStatus | null>(null);
  const [progress, setProgress] = useState<{ volume: string; count: number } | null>(null);
  const [snapshots, setSnapshots] = useState<SnapshotMeta[]>([]);
  const [listLoading, setListLoading] = useState(false);
  const [note, setNote] = useState("");
  const [saving, setSaving] = useState(false);
  const [building, setBuilding] = useState(false);
  const [selectedA, setSelectedA] = useState<string | null>(null);
  const [selectedB, setSelectedB] = useState<string | null>(null);
  const [comparison, setComparison] = useState<CompareResponse | null>(null);
  const [comparing, setComparing] = useState(false);
  const [filter, setFilter] = useState<"all" | ChangeKind>("all");
  const [showAllDirs, setShowAllDirs] = useState(false);
  const [showAllExts, setShowAllExts] = useState(false);
  const [trail, setTrail] = useState<DirChange[]>([]);
  const [drillData, setDrillData] = useState<ChildrenResponse | null>(null);
  const [drillLoading, setDrillLoading] = useState(false);
  const [drillCache, setDrillCache] = useState<Record<string, ChildrenResponse>>({});
  const [indexMissing, setIndexMissing] = useState(false);
  const [pendingDelete, setPendingDelete] = useState<SnapshotMeta | null>(null);
  const [pendingDeleteAll, setPendingDeleteAll] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let disposed = false;
    void indexVolumes()
      .then((list) => {
        if (disposed) return;
        setVolumes(list);
        const first = list.find((item) => item.fixed) ?? list[0];
        if (first) setVolume(first.letter);
      })
      .catch(() => undefined);
    return () => {
      disposed = true;
    };
  }, []);

  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | null = null;
    void subscribeIndex({
      onStatus: (status) => {
        if (!disposed) setRawStatus(status);
      },
      onProgress: (item) => {
        if (!disposed) setProgress({ volume: item.volume, count: item.count });
      },
    })
      .then((stop) => {
        if (disposed) stop();
        else unlisten = stop;
      })
      .catch(() => undefined);
    void indexStatus()
      .then((status) => {
        if (!disposed) setRawStatus(status);
      })
      .catch(() => undefined);
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);

  const indexInfo = useMemo<{ state: IndexState; message: string }>(() => {
    if (!volume || !rawStatus) return { state: "unknown", message: "" };
    if (rawStatus.status === "disabled") {
      return { state: "missing", message: rawStatus.message };
    }
    const target = volume.toUpperCase();
    const slot = rawStatus.volumes.find((item) => item.volume.toUpperCase() === target);
    if (!slot) {
      const busy = ["building", "loading", "syncing"].includes(rawStatus.status);
      return { state: busy ? "busy" : "missing", message: rawStatus.message };
    }
    if (slot.status === "ready") return { state: "ready", message: slot.message };
    if (["building", "loading", "syncing"].includes(slot.status)) {
      return { state: "busy", message: slot.message };
    }
    return { state: "missing", message: slot.message };
  }, [rawStatus, volume]);

  useEffect(() => {
    if (indexInfo.state === "ready") setIndexMissing(false);
  }, [indexInfo.state]);

  useEffect(() => {
    if (!volume) return;
    let cancelled = false;
    setSnapshots([]);
    setSelectedA(null);
    setSelectedB(null);
    setComparison(null);
    setComparing(false);
    setFilter("all");
    setShowAllDirs(false);
    setShowAllExts(false);
    setTrail([]);
    setDrillData(null);
    setDrillLoading(false);
    setDrillCache({});
    setPendingDeleteAll(false);
    setError(null);
    setIndexMissing(false);
    setListLoading(true);
    void snapshotList(volume)
      .then((list) => {
        if (cancelled) return;
        setSnapshots(list);
        setListLoading(false);
        if (list.length >= 2) {
          setSelectedA(list[1].id);
          setSelectedB(list[0].id);
        }
      })
      .catch((err) => {
        if (cancelled) return;
        setListLoading(false);
        setError(`${t("snap.list_failed")}: ${String(err)}`);
      });
    return () => {
      cancelled = true;
    };
  }, [volume, t]);

  useEffect(() => {
    setTrail([]);
    setDrillData(null);
    setDrillLoading(false);
    setDrillCache({});
    if (!selectedA || !selectedB || selectedA === selectedB) {
      setComparison(null);
      setComparing(false);
      return;
    }
    let cancelled = false;
    setComparing(true);
    setComparison(null);
    void snapshotCompare(selectedA, selectedB)
      .then((response) => {
        if (cancelled) return;
        setComparison(response);
        setComparing(false);
        setError(null);
        setFilter("all");
        setShowAllDirs(false);
        setShowAllExts(false);
      })
      .catch((err) => {
        if (cancelled) return;
        setComparison(null);
        setComparing(false);
        setError(`${t("snap.compare_failed")}: ${String(err)}`);
      });
    return () => {
      cancelled = true;
    };
  }, [selectedA, selectedB, t]);

  const currentDir = trail.length > 0 ? trail[trail.length - 1] : null;
  const currentPath = currentDir?.path ?? null;

  // Direct child directories and files of the drilled directory, fetched on
  // demand and cached per comparison so navigating back is instant.
  useEffect(() => {
    if (!currentPath || !selectedA || !selectedB) {
      setDrillData(null);
      setDrillLoading(false);
      return;
    }
    const key = currentPath.toLowerCase();
    const cached = drillCache[key];
    if (cached) {
      setDrillData(cached);
      setDrillLoading(false);
      return;
    }
    let cancelled = false;
    setDrillData(null);
    setDrillLoading(true);
    void snapshotChildren(selectedA, selectedB, currentPath)
      .then((result) => {
        if (cancelled) return;
        setDrillCache((previous) => ({ ...previous, [key]: result }));
        setDrillData(result);
        setDrillLoading(false);
      })
      .catch((err) => {
        if (cancelled) return;
        setDrillData(EMPTY_CHILDREN);
        setDrillLoading(false);
        setError(`${t("snap.compare_failed")}: ${String(err)}`);
      });
    return () => {
      cancelled = true;
    };
    // drillCache is intentionally left out: a cache write must not re-fetch.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentPath, selectedA, selectedB, t]);

  const drillInto = (item: DirChange) => {
    if (!item.drillable) return;
    setFilter("all");
    setShowAllDirs(false);
    setTrail((previous) => {
      const top = previous[previous.length - 1];
      if (top && top.path.toLowerCase() === item.path.toLowerCase()) return previous;
      return [...previous, item];
    });
  };

  const goToLevel = (index: number) => {
    setFilter("all");
    setShowAllDirs(false);
    setTrail((previous) => (index < 0 ? [] : previous.slice(0, index + 1)));
  };

  const nameOf = useCallback(
    (meta: SnapshotMeta) => meta.label.trim() || defaultName(meta.volume, meta.createdAt, meta.createdAtMs ?? 0),
    [],
  );

  const revealDir = useCallback(
    (item: DirChange) => {
      void openDirectory(item.path).catch((err: unknown) => {
        setError(`${t("snap.reveal_failed")}: ${String(err)}`);
      });
    },
    [t],
  );

  const revealFile = useCallback(
    (item: FileChange) => {
      void revealPath(item.path).catch((err: unknown) => {
        setError(`${t("snap.reveal_failed")}: ${String(err)}`);
      });
    },
    [t],
  );

  const chooseA = (id: string) => {
    if (selectedB === id) setSelectedB(selectedA && selectedA !== id ? selectedA : null);
    setSelectedA(id);
  };

  const chooseB = (id: string) => {
    if (selectedA === id) setSelectedA(selectedB && selectedB !== id ? selectedB : null);
    setSelectedB(id);
  };

  const buildIndex = async () => {
    if (!volume || building) return;
    setBuilding(true);
    setError(null);
    try {
      await ensureIndexLoaded();
      const status = await indexStatus();
      const target = volume.toUpperCase();
      const slot = status.volumes.find((item) => item.volume.toUpperCase() === target);
      const active = slot && ["ready", "building", "loading", "syncing"].includes(slot.status);
      if (!active) {
        await indexBuild([volume]);
      }
      const next = await indexStatus();
      setRawStatus(next);
      const nextSlot = next.volumes.find((item) => item.volume.toUpperCase() === target);
      if (nextSlot && nextSlot.status === "ready") setIndexMissing(false);
    } catch (err) {
      setError(String(err));
    } finally {
      setBuilding(false);
    }
  };

  const saveSnapshot = async () => {
    if (!volume || saving) return;
    setSaving(true);
    setError(null);
    try {
      const previousNewest = selectedB ?? snapshots[0]?.id ?? null;
      const meta = await snapshotTake(volume, note);
      setNote("");
      setIndexMissing(false);
      const list = await snapshotList(volume);
      setSnapshots(list);
      if (
        previousNewest &&
        previousNewest !== meta.id &&
        list.some((item) => item.id === previousNewest)
      ) {
        setSelectedA(previousNewest);
        setSelectedB(meta.id);
      } else {
        setSelectedA(null);
        setSelectedB(meta.id);
      }
    } catch (err) {
      const message = String(err);
      if (message.includes("index_missing")) {
        setIndexMissing(true);
        void indexStatus()
          .then(setRawStatus)
          .catch(() => undefined);
      } else {
        setError(`${t("snap.save_failed")}: ${message}`);
      }
    } finally {
      setSaving(false);
    }
  };

  const removeSnapshot = async (id: string) => {
    if (!volume) return;
    try {
      setError(null);
      await snapshotDelete(id);
      const list = await snapshotList(volume);
      setSnapshots(list);
      const next = resolveSelection(
        list,
        selectedA === id ? null : selectedA,
        selectedB === id ? null : selectedB,
      );
      setSelectedA(next.a);
      setSelectedB(next.b);
      if (list.length < 2) setComparison(null);
    } catch (err) {
      setError(`${t("snap.delete_failed")}: ${String(err)}`);
    }
  };

  const removeAllSnapshots = async () => {
    if (!volume) return;
    try {
      setError(null);
      await snapshotDeleteAll(volume);
      const list = await snapshotList(volume);
      setSnapshots(list);
      setSelectedA(null);
      setSelectedB(null);
      setComparison(null);
      setTrail([]);
      setDrillData(null);
      setDrillCache({});
    } catch (err) {
      setError(`${t("snap.delete_all_failed")}: ${String(err)}`);
    }
  };

  const indexBusy = indexInfo.state === "busy" || building;
  const showIndexWarning = indexMissing || indexInfo.state === "missing";
  const progressText =
    progress && volume && progress.volume.toUpperCase() === volume.toUpperCase()
      ? t("snap.index_progress", { n: formatCount(progress.count) })
      : "";

  const dirChanges = comparison?.dirChanges ?? EMPTY_DIRS;
  const rootFiles = comparison?.files ?? EMPTY_FILES;
  const extChanges = comparison?.extChanges ?? [];
  const levelDirs = currentDir ? (drillData?.dirs ?? EMPTY_DIRS) : dirChanges;
  const levelFiles = currentDir ? (drillData?.files ?? EMPTY_FILES) : rootFiles;
  const drillPending = Boolean(currentDir) && (drillLoading || drillData === null);

  const counts = useMemo(() => {
    const result: Record<"all" | ChangeKind, number> = {
      all: levelDirs.length + levelFiles.length,
      grown: 0,
      new: 0,
      shrunk: 0,
      removed: 0,
    };
    for (const item of levelDirs) result[item.kind] += 1;
    for (const item of levelFiles) result[item.kind] += 1;
    return result;
  }, [levelDirs, levelFiles]);

  const maxDirDelta = useMemo(() => {
    let max = 0;
    for (const item of levelDirs) max = Math.max(max, Math.abs(item.delta));
    for (const item of levelFiles) max = Math.max(max, Math.abs(item.delta));
    return max;
  }, [levelDirs, levelFiles]);
  const maxExtDelta = useMemo(
    () => extChanges.reduce((max, item) => Math.max(max, Math.abs(item.delta)), 0),
    [extChanges],
  );

  const filteredDirs = filter === "all" ? levelDirs : levelDirs.filter((item) => item.kind === filter);
  const filteredFiles = filter === "all" ? levelFiles : levelFiles.filter((item) => item.kind === filter);
  const totalFiltered = filteredDirs.length + filteredFiles.length;
  const visibleDirs = showAllDirs ? filteredDirs : filteredDirs.slice(0, DIR_PREVIEW);
  const fileSlots = Math.max(0, DIR_PREVIEW - visibleDirs.length);
  const visibleFiles = showAllDirs ? filteredFiles : filteredFiles.slice(0, fileSlots);
  const visibleExts = showAllExts ? extChanges : extChanges.slice(0, EXT_PREVIEW);

  const ratioUp = (comparison?.growthBytes ?? 0) + (comparison?.newBytes ?? 0);
  const ratioDown = (comparison?.shrinkBytes ?? 0) + (comparison?.removedBytes ?? 0);
  const ratioTotal = ratioUp + ratioDown;
  const ratioUpPercent = ratioTotal > 0 ? (ratioUp / ratioTotal) * 100 : 0;
  const ratioLabel =
    ratioTotal > 0
      ? `${t("snap.ratio_up")} ${formatSize(ratioUp)} · ${t("snap.ratio_down")} ${formatSize(ratioDown)}`
      : "";

  return (
    <div className="ws-page snap-page">
      <PageHeader
        title={t("nav.snapshot")}
        description={t("page.snapshot.subtitle")}
        actions={
          volumes.length > 0 ? (
            <div className="cleanup-drives">
              {volumes.map((item) => (
                <button
                  key={item.letter}
                  className={`drive-chip ${volume === item.letter ? "active" : ""}`}
                  title={item.label || `${item.letter}:`}
                  onClick={() => {
                    if (item.letter !== volume) setVolume(item.letter);
                  }}
                >
                  {item.letter}:
                </button>
              ))}
            </div>
          ) : undefined
        }
      />

      <div className="snap-toolbar">
        <span className="snap-toolbar-title">{t("snap.record", { volume: volume ?? "?" })}</span>
        <input
          className="snap-note"
          value={note}
          maxLength={60}
          placeholder={t("snap.note_placeholder")}
          aria-label={t("snap.note_placeholder")}
          disabled={!volume || saving}
          onChange={(event) => setNote(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              void saveSnapshot();
            }
          }}
        />
        <button
          className="btn primary snap-save"
          disabled={!volume || saving || indexBusy}
          onClick={() => void saveSnapshot()}
        >
          {saving ? t("snap.saving") : t("snap.save", { volume: volume ?? "" })}
        </button>
        {snapshots.length > 0 && (
          <button
            className="btn snap-clear"
            disabled={saving}
            onClick={() => setPendingDeleteAll(true)}
          >
            {t("snap.delete_all")}
          </button>
        )}
      </div>

      {(showIndexWarning || indexBusy) && (
        <div className={`snap-banner ${indexBusy ? "busy" : ""}`}>
          <span className="snap-banner-text">
            {indexBusy ? t("snap.index_running") : t("snap.index_missing")}
          </span>
          {indexBusy ? (
            progressText && <span className="snap-banner-meta">{progressText}</span>
          ) : (
            <button className="btn" onClick={() => void buildIndex()}>
              {t("snap.build_index")}
            </button>
          )}
        </div>
      )}

      {error && (
        <div className="snap-error" role="alert">
          <span>{error}</span>
          <button className="snap-error-close" onClick={() => setError(null)} aria-label={t("button.close")}>
            ×
          </button>
        </div>
      )}

      {listLoading && snapshots.length === 0 ? (
        <div className="snap-empty">{t("snap.list_loading")}</div>
      ) : snapshots.length === 0 ? (
        <div className="snap-empty">{t("snap.empty_snapshots")}</div>
      ) : (
        <div className="snap-strip">
          {snapshots.map((meta) => {
            const isA = meta.id === selectedA;
            const isB = meta.id === selectedB;
            return (
              <article
                key={meta.id}
                className={`snap-card ${isA ? "is-a" : ""} ${isB ? "is-b" : ""}`.trim()}
              >
                <button
                  className="snap-card-del"
                  title={t("snap.delete")}
                  aria-label={t("snap.delete")}
                  onClick={() => setPendingDelete(meta)}
                >
                  ×
                </button>
                <div className="snap-card-label" title={nameOf(meta)}>
                  {nameOf(meta)}
                </div>
                <div className="snap-card-meta">
                  <span className="snap-card-time">{formatStamp(meta.createdAt)}</span>
                  <span className="snap-card-size">{formatSize(meta.totalBytes)}</span>
                </div>
                <div className="snap-card-pick">
                  <button
                    className={`snap-pick ${isA ? "active" : ""}`}
                    aria-pressed={isA}
                    onClick={() => chooseA(meta.id)}
                  >
                    {t("snap.set_a")}
                  </button>
                  <button
                    className={`snap-pick ${isB ? "active" : ""}`}
                    aria-pressed={isB}
                    onClick={() => chooseB(meta.id)}
                  >
                    {t("snap.set_b")}
                  </button>
                </div>
              </article>
            );
          })}
        </div>
      )}

      {comparison ? (
        <section className="snap-overview">
          <div className="snap-overview-top">
            <div className="snap-net">
              <span className="snap-net-label">{t("snap.total_change")}</span>
              <span className={`snap-net-value ${signClass(comparison.totalChange)}`}>
                {formatSigned(comparison.totalChange)}
              </span>
            </div>
            <div className="snap-metrics">
              <div className="snap-metric up">
                <span>{t("snap.metric_grown")}</span>
                <strong>{formatSize(comparison.growthBytes)}</strong>
              </div>
              <div className="snap-metric up">
                <span>{t("snap.metric_new")}</span>
                <strong>{formatSize(comparison.newBytes)}</strong>
              </div>
              <div className="snap-metric down">
                <span>{t("snap.metric_shrunk")}</span>
                <strong>{formatSize(comparison.shrinkBytes)}</strong>
              </div>
              <div className="snap-metric down">
                <span>{t("snap.metric_removed")}</span>
                <strong>{formatSize(comparison.removedBytes)}</strong>
              </div>
            </div>
          </div>
          <div className="snap-overview-bottom">
            <div className="snap-ab">
              <span className="snap-ab-tag a">A</span>
              <span className="snap-ab-name" title={formatStamp(comparison.a.createdAt)}>
                {nameOf(comparison.a)}
              </span>
              <span className="snap-ab-arrow">→</span>
              <span className="snap-ab-tag b">B</span>
              <span className="snap-ab-name" title={formatStamp(comparison.b.createdAt)}>
                {nameOf(comparison.b)}
              </span>
            </div>
            <div className="snap-ratio" role="img" aria-label={ratioLabel} title={ratioLabel}>
              {ratioTotal > 0 ? (
                <>
                  <span className="snap-ratio-up" style={{ width: `${ratioUpPercent}%` }} />
                  <span className="snap-ratio-down" style={{ width: `${100 - ratioUpPercent}%` }} />
                </>
              ) : (
                <span className="snap-ratio-flat" />
              )}
            </div>
          </div>
        </section>
      ) : (
        <section className="snap-overview snap-overview-placeholder">
          <span>{comparing ? t("snap.compare_loading") : t("snap.need_two")}</span>
        </section>
      )}

      {comparison && (
        <section className="snap-columns">
          <div className="snap-panel snap-dirs">
            <div className="snap-panel-head">
              <h2>{t("snap.dirs_title")}</h2>
              <div className="snap-filters" role="group" aria-label={t("snap.dirs_title")}>
                {FILTERS.map((key) => (
                  <button
                    key={key}
                    className={`snap-chip ${filter === key ? "active" : ""}`}
                    onClick={() => {
                      setFilter(key);
                      setShowAllDirs(false);
                    }}
                  >
                    <span>{key === "all" ? t("snap.filter.all") : t(`snap.kind.${key}`)}</span>
                    <em>{counts[key]}</em>
                  </button>
                ))}
              </div>
            </div>
            <div className="snap-drill">
              <nav className="snap-crumbs" aria-label={t("snap.dirs_title")}>
                <button
                  type="button"
                  className={`snap-crumb ${trail.length === 0 ? "current" : ""}`}
                  title={t("snap.root_title")}
                  disabled={trail.length === 0}
                  onClick={() => goToLevel(-1)}
                >
                  {volume ? `${volume}:\\` : "\\"}
                </button>
                {trail.map((node, index) => (
                  <Fragment key={node.path}>
                    <span className="snap-crumb-sep" aria-hidden>
                      <ChevronIcon size={10} />
                    </span>
                    <button
                      type="button"
                      className={`snap-crumb ${index === trail.length - 1 ? "current" : ""}`}
                      title={node.path}
                      disabled={index === trail.length - 1}
                      onClick={() => goToLevel(index)}
                    >
                      {splitPath(node.path)[1] || node.path}
                    </button>
                  </Fragment>
                ))}
              </nav>
              {currentDir && (
                <span className="snap-drill-meta">
                  <span className="snap-ba">
                    {formatSize(currentDir.before)} → {formatSize(currentDir.after)}
                  </span>
                  <span className={`snap-delta ${currentDir.delta >= 0 ? "up" : "down"}`}>
                    {formatSigned(currentDir.delta)}
                  </span>
                </span>
              )}
            </div>
            {drillPending ? (
              <div className="snap-empty-line">{t("snap.children_loading")}</div>
            ) : totalFiltered === 0 ? (
              <div className="snap-empty-line">{t("snap.no_dirs")}</div>
            ) : (
              <>
                <div className="snap-table-head snap-row">
                  <span>{t("snap.col.path")}</span>
                  <span className="snap-col-ba">{t("snap.col.before_after")}</span>
                  <span className="snap-col-meter" />
                  <span className="snap-right snap-col-delta">{t("snap.col.delta")}</span>
                  <span className="snap-right snap-col-kind">{t("snap.col.kind")}</span>
                </div>
                <div className="snap-rows">
                  {visibleDirs.map((item) => (
                    <DirRow
                      key={`dir:${item.path}`}
                      item={item}
                      maxDelta={maxDirDelta}
                      leafOnly={Boolean(currentDir)}
                      onDrill={drillInto}
                      onReveal={revealDir}
                    />
                  ))}
                  {visibleFiles.map((item) => (
                    <FileRow
                      key={`file:${item.path}`}
                      item={item}
                      maxDelta={maxDirDelta}
                      leafOnly={Boolean(currentDir)}
                      onReveal={revealFile}
                    />
                  ))}
                </div>
                {totalFiltered > DIR_PREVIEW && (
                  <button className="snap-more" onClick={() => setShowAllDirs((value) => !value)}>
                    {showAllDirs ? t("snap.collapse") : t("snap.show_more", { n: totalFiltered })}
                  </button>
                )}
              </>
            )}
          </div>

          <div className="snap-panel snap-exts">
            <div className="snap-panel-head">
              <h2>{t("snap.exts_title")}</h2>
            </div>
            {extChanges.length === 0 ? (
              <div className="snap-empty-line">{t("snap.no_exts")}</div>
            ) : (
              <>
                <div className="snap-table-head snap-row">
                  <span>{t("snap.col.type")}</span>
                  <span className="snap-col-ba">{t("snap.col.before_after")}</span>
                  <span className="snap-col-meter" />
                  <span className="snap-right snap-col-delta">{t("snap.col.delta")}</span>
                </div>
                <div className="snap-rows">
                  {visibleExts.map((item) => (
                    <ExtRow key={item.ext || "__none__"} item={item} maxDelta={maxExtDelta} />
                  ))}
                </div>
                {extChanges.length > EXT_PREVIEW && (
                  <button className="snap-more" onClick={() => setShowAllExts((value) => !value)}>
                    {showAllExts ? t("snap.collapse") : t("snap.show_more", { n: extChanges.length })}
                  </button>
                )}
              </>
            )}
          </div>
        </section>
      )}

      <Fade show={Boolean(pendingDelete)}>
        {pendingDelete && (
          <Modal
            title={t("snap.delete")}
            width={420}
            onClose={() => setPendingDelete(null)}
            footer={
              <>
                <button className="btn" onClick={() => setPendingDelete(null)}>
                  {t("button.cancel")}
                </button>
                <button
                  className="btn danger-outline"
                  onClick={() => {
                    const target = pendingDelete;
                    setPendingDelete(null);
                    void removeSnapshot(target.id);
                  }}
                >
                  {t("snap.delete_ok")}
                </button>
              </>
            }
          >
            <p className="dialog-text">{t("snap.delete_confirm")}</p>
          </Modal>
        )}
      </Fade>

      <Fade show={pendingDeleteAll}>
        {pendingDeleteAll && (
          <Modal
            title={t("snap.delete_all")}
            width={420}
            onClose={() => setPendingDeleteAll(false)}
            footer={
              <>
                <button className="btn" onClick={() => setPendingDeleteAll(false)}>
                  {t("button.cancel")}
                </button>
                <button
                  className="btn danger-outline"
                  onClick={() => {
                    setPendingDeleteAll(false);
                    void removeAllSnapshots();
                  }}
                >
                  {t("snap.delete_all")}
                </button>
              </>
            }
          >
            <p className="dialog-text">
              {t("snap.delete_all_confirm", {
                volume: volume ?? "",
                n: snapshots.length,
              })}
            </p>
          </Modal>
        )}
      </Fade>
    </div>
  );
}
