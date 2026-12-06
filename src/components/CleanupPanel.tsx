import { useCallback, useEffect, useMemo, useRef, useState, type MouseEvent, type ReactNode } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useI18n } from "../context/I18nContext";
import { useSettings } from "../context/SettingsContext";
import Modal from "./Modal";
import Fade from "./Fade";
import ContextMenu, { type MenuItem } from "./ContextMenu";
import { IconCaret } from "./icons";
import { formatCount, formatSize } from "../lib/format";
import { openPath, revealPath } from "../lib/ops";
import { finishTask, startTask, updateTask } from "../lib/tasks";
import { defaultPath } from "../lib/scan";
import {
  cancelCleanup,
  cleanItems,
  scanCleanup,
  scanDuplicates,
  subscribeCleanup,
  updateCleanupEstimate,
} from "../lib/cleanup";
import type {
  CleanItem,
  CleanItemOutcome,
  CleanupFinished,
  CleanupTarget,
  DangerLevel,
  DuplicateFile,
  DuplicateGroup,
  LargeFile,
  ScanProgress,
} from "../types/cleanup";

interface Props {
  root: string | null;
  /** Bumped by the page header to run a fresh check-up on demand. */
  refreshToken?: number;
  /** True while the main window scan is running; cleanup must not compete. */
  mainScanning: boolean;
  onCleaned: () => void;
  onAiAnalyze: (subject: string, prompt: string) => void;
}

interface ConfirmState {
  items: CleanItem[];
  size: number;
  names: string[];
}

const LEVEL_ORDER: DangerLevel[] = ["S", "A", "B", "C", "D"];
const SAFE_LEVELS: DangerLevel[] = ["S", "A"];

function targetId(target: CleanupTarget): string {
  return `${target.key}\u0000${target.path}`;
}

function levelClass(level: DangerLevel): string {
  return `level level-${level.toLowerCase()}`;
}

function warningKey(level: DangerLevel): string {
  switch (level) {
    case "S":
    case "A":
      return "cleanup.warn_regeneratable";
    case "C":
      return "cleanup.warn_forbidden";
    default:
      return "cleanup.warn_maybe_useful";
  }
}

function hasBlockedFile(files: DuplicateFile[]): boolean {
  return files.some((file) => file.danger === "C" || file.danger === "D");
}

/** Mirrors dupKeepPriority() in CleanupPanel.cpp: highest score is kept. */
function dupKeepPriority(file: DuplicateFile): number {
  let score = 0;
  switch (file.danger) {
    case "D":
      score += 1000;
      break;
    case "C":
      score += 500;
      break;
    case "B":
      score += 100;
      break;
    case "A":
      score += 10;
      break;
    default:
      break;
  }
  const path = file.path.toLowerCase().replace(/\\/g, "/");
  const disposable = [
    "temp", "tmp", ".cache", "cache", "__pycache__", "node_modules", "build", "dist",
    "target", "obj", "bin", "backup", "backups", ".gradle", ".idea", "vendor",
    ".next", ".nuxt", ".turbo", ".parcel-cache", "debug", "release",
  ];
  for (const segment of disposable) {
    if (path.includes(`/${segment}/`) || path.endsWith(`/${segment}`)) score -= 5;
  }
  if (path.includes("/documents/") || path.includes("/desktop/")) score += 10;
  return score;
}

type SortKey = "name" | "path" | "size" | "count";
type SortState = { key: SortKey; asc: boolean };

interface TriCheckboxProps {
  ids: string[];
  selected: Set<string>;
  disabled?: boolean;
  onChange: (on: boolean) => void;
}

function TriCheckbox({ ids, selected, disabled, onChange }: TriCheckboxProps) {
  const ref = useRef<HTMLInputElement>(null);
  const all = ids.length > 0 && ids.every((id) => selected.has(id));
  const some = ids.some((id) => selected.has(id));
  useEffect(() => {
    if (ref.current) ref.current.indeterminate = some && !all;
  }, [some, all]);
  return (
    <input
      ref={ref}
      type="checkbox"
      checked={all}
      disabled={disabled || ids.length === 0}
      onChange={(event) => onChange(event.target.checked)}
    />
  );
}

function Section({
  title,
  note,
  size,
  count,
  children,
}: {
  title: string;
  note?: string;
  size: number;
  count: number;
  children: ReactNode;
}) {
  const { t } = useI18n();
  return (
    <section className="cleanup-section">
      <header className="cleanup-section-head">
        <strong>{title}</strong>
        {note && <span className="cleanup-section-note">{note}</span>}
        <span className="cleanup-section-meta">
          {t("cleanup.section_meta", { count: formatCount(count), size: formatSize(size) })}
        </span>
      </header>
      {children}
    </section>
  );
}

export default function CleanupPanel({
  root,
  refreshToken = 0,
  mainScanning,
  onCleaned,
  onAiAnalyze,
}: Props) {
  const { t } = useI18n();
  const { settings, update } = useSettings();

  const [targets, setTargets] = useState<CleanupTarget[]>([]);
  const [largeFiles, setLargeFiles] = useState<LargeFile[]>([]);
  const [groups, setGroups] = useState<DuplicateGroup[]>([]);
  // Rendering every duplicate group at once freezes the list on large scans.
  const [dupLimit, setDupLimit] = useState(150);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [scanning, setScanning] = useState(false);
  const [progress, setProgress] = useState<ScanProgress | null>(null);
  const [dupScanning, setDupScanning] = useState(false);
  const [dupPhase, setDupPhase] = useState(0);
  const [dupPct, setDupPct] = useState(0);
  const [dupCount, setDupCount] = useState(0);
  const [dupDone, setDupDone] = useState<{ groups: number; files: number } | null>(null);
  const [cleaning, setCleaning] = useState(false);
  const [cleanProgress, setCleanProgress] = useState<{ index: number; total: number; label: string } | null>(null);
  const [failed, setFailed] = useState<string[] | null>(null);
  const [confirm, setConfirm] = useState<ConfirmState | null>(null);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [detailsItems, setDetailsItems] = useState<{ name: string; path: string; size: number; isDir: boolean }[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [lfSort, setLfSort] = useState<SortState>({ key: "size", asc: false });
  const [dupSort, setDupSort] = useState<SortState>({ key: "size", asc: false });
  const [menu, setMenu] = useState<{ x: number; y: number; items: MenuItem[] } | null>(null);
  const [tab, setTab] = useState<"categories" | "large" | "duplicates">("categories");
  const [scanScope, setScanScope] = useState<"all" | "categories" | "large">("all");

  const rootRef = useRef<string | null>(null);
  const cancelRequested = useRef(false);
  const bodyRef = useRef<HTMLDivElement>(null);
  const targetsRef = useRef<CleanupTarget[]>([]);
  targetsRef.current = targets;
  // Live flags for the "cancel the old scan before starting a new one" handshake.
  const scanningRef = useRef(false);
  scanningRef.current = scanning || cleaning;
  const dupScanningRef = useRef(false);
  dupScanningRef.current = dupScanning;

  useEffect(() => {
    // Each section owns its own list; start it from the top when switching.
    bodyRef.current?.scrollTo({ top: 0 });
  }, [tab]);
  const scanWaiters = useRef<((payload: CleanupFinished | null) => void)[]>([]);
  const scanScopeRef = useRef<"all" | "categories" | "large">("all");
  const cleanTaskRef = useRef<string | null>(null);
  const onCleanedRef = useRef(onCleaned);
  onCleanedRef.current = onCleaned;

  const waitForScan = useCallback(
    () =>
      new Promise<CleanupFinished | null>((resolve) => {
        scanWaiters.current.push(resolve);
        window.setTimeout(() => {
          const index = scanWaiters.current.indexOf(resolve);
          if (index >= 0) {
            scanWaiters.current.splice(index, 1);
            resolve(null);
          }
        }, 600000);
      }),
    [],
  );

  const resolveScanWaiters = (payload: CleanupFinished | null) => {
    const waiters = scanWaiters.current.splice(0);
    for (const resolve of waiters) resolve(payload);
  };

  const publishEstimate = (list: CleanupTarget[], sourceRoot: string | null) => {
    const safe = list.filter((target) => target.enabled && SAFE_LEVELS.includes(target.danger));
    updateCleanupEstimate({
      size: safe.reduce((sum, target) => sum + target.size, 0),
      count: safe.reduce((sum, target) => sum + Math.max(1, target.fileCount), 0),
      scannedAt: Date.now(),
      volume: (sourceRoot?.match(/^([A-Za-z]):/)?.[1] ?? "").toUpperCase(),
    });
  };

  const runCategoryScan = useCallback(
    async (targetRoot: string, categories: boolean, large: boolean, largeMinBytes?: number) => {
      const scope = categories && large ? "all" : categories ? "categories" : "large";
      scanScopeRef.current = scope;
      cancelRequested.current = false;
      setScanScope(scope);
      setProgress(null);
      // The overview must not keep showing a stale estimate while rescanning.
      if (categories) updateCleanupEstimate(null);
      setScanning(true);
      setError(null);
      setNotice(null);
      setFailed(null);
      const finished = waitForScan();
      try {
        await scanCleanup(targetRoot, categories, large, largeMinBytes);
        const payload = await finished;
        return payload !== null;
      } catch (err) {
        setError(String(err));
        return false;
      } finally {
        setScanning(false);
      }
    },
    [waitForScan],
  );

  /** Cancel the running scan and wait until the backend has settled so two
   * scans never write into the same lists. */
  const stopActiveScan = useCallback(async () => {
    if (!scanningRef.current && !dupScanningRef.current) return;
    cancelRequested.current = true;
    await cancelCleanup().catch(() => undefined);
    const deadline = Date.now() + 5000;
    while ((scanningRef.current || dupScanningRef.current) && Date.now() < deadline) {
      await new Promise((resolve) => window.setTimeout(resolve, 60));
    }
    cancelRequested.current = false;
  }, []);

  const largeMinMb = settings?.scan.largeFileMinMb ?? 100;
  const largeMinBytes = Math.max(1, largeMinMb) * 1024 * 1024;
  const [thresholdDraft, setThresholdDraft] = useState(String(largeMinMb));
  useEffect(() => {
    setThresholdDraft(String(largeMinMb));
  }, [largeMinMb]);
  const commitThreshold = () => {
    if (!settings) return;
    const parsed = Math.round(Number(thresholdDraft));
    const value = Number.isFinite(parsed)
      ? Math.min(102400, Math.max(10, parsed))
      : largeMinMb;
    setThresholdDraft(String(value));
    if (value !== largeMinMb) {
      update({ scan: { ...settings.scan, largeFileMinMb: value } });
    }
  };

  const requestCancel = useCallback(() => {
    cancelRequested.current = true;
    void cancelCleanup();
  }, []);

  const runDuplicateScan = useCallback(async () => {
    setDupScanning(true);
    setDupDone(null);
    setDupPhase(1);
    setDupPct(0);
    setDupCount(0);
    setGroups([]);
    setError(null);
    try {
      await scanDuplicates();
    } catch (err) {
      setDupScanning(false);
      setError(String(err));
    }
  }, []);

  const resetLists = () => {
    setTargets([]);
    setLargeFiles([]);
    setGroups([]);
    setSelected(new Set());
    setDupDone(null);
    setExpanded(null);
  };

  /** Manual check-up: rescan categories, large files and duplicates. */
  const runAuto = useCallback(async () => {
    if (mainScanning) return;
    // Switching drives mid-scan must finish cancelling the previous run first,
    // otherwise events from two scans would interleave and corrupt the lists.
    await stopActiveScan();
    let target = root ?? rootRef.current;
    if (!target) {
      target = await defaultPath();
      if (!target) return;
      rootRef.current = target;
    }
    resetLists();
    const scanned = await runCategoryScan(target, true, true, largeMinBytes);
    if (scanned) await runDuplicateScan();
  }, [
    root,
    mainScanning,
    runCategoryScan,
    runDuplicateScan,
    stopActiveScan,
    largeMinBytes,
  ]);

  // Track the backend root without starting a scan when the page is opened.
  useEffect(() => {
    if (root) rootRef.current = root;
  }, [root]);

  // Only an explicit request (header recheck / drive switch) starts a scan.
  const lastRefresh = useRef(0);
  useEffect(() => {
    if (mainScanning) return;
    if (refreshToken <= lastRefresh.current) return;
    lastRefresh.current = refreshToken;
    void runAuto();
  }, [refreshToken, mainScanning, runAuto]);

  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | undefined;
    void subscribeCleanup({
      onTarget: (target) => {
        if (disposed || scanScopeRef.current === "large") return;
        setTargets((previous) => [...previous, target]);
        if (target.checked && target.enabled) {
          setSelected((previous) => new Set(previous).add(targetId(target)));
        }
      },
      onLargeFile: (file) => {
        if (disposed || scanScopeRef.current === "categories") return;
        setLargeFiles((previous) => [...previous, file]);
      },
      onProgress: (payload) => {
        if (!disposed) setProgress(payload);
      },
      onFinished: (payload) => {
        if (disposed) return;
        setScanning(false);
        setProgress(null);
        if (scanScopeRef.current !== "large") {
          setTargets(payload.targets);
          setSelected((previous) => {
            const next = new Set(previous);
            for (const target of payload.targets) {
              if (target.checked && target.enabled) next.add(targetId(target));
            }
            return next;
          });
        }
        if (scanScopeRef.current !== "categories") {
          setLargeFiles(payload.largeFiles);
        }
        if (scanScopeRef.current !== "large") publishEstimate(payload.targets, rootRef.current);
        resolveScanWaiters(payload);
      },
      onFailed: (payload) => {
        if (disposed) return;
        cancelRequested.current = false;
        setScanning(false);
        setDupScanning(false);
        setCleaning(false);
        setCleanProgress(null);
        setProgress(null);
        if (payload.code !== "cancelled") setError(payload.message);
        resolveScanWaiters(null);
      },
      onDupProgress: (payload) => {
        if (disposed) return;
        setDupPhase(payload.phase);
        setDupCount(payload.processed);
        setDupPct(payload.total > 0 ? Math.round((payload.processed / payload.total) * 100) : 0);
      },
      onDupGroup: (group) => {
        if (disposed) return;
        setGroups((previous) => [...previous, group]);
      },
      onDupFinished: (payload) => {
        if (disposed) return;
        setDupScanning(false);
        setProgress(null);
        setGroups(payload.groups);
        setDupLimit(150);
        setDupDone({ groups: payload.groups.length, files: payload.totalFiles });
        // Deliberately leave every duplicate unchecked: the user decides which
        // copies to remove, or presses "Smart Select" explicitly.
      },
      onCleanProgress: (payload) => {
        if (disposed) return;
        setCleanProgress(payload);
        if (cleanTaskRef.current) {
          updateTask(cleanTaskRef.current, {
            done: payload.index,
            total: payload.total,
            detail: payload.label,
          });
        }
      },
      onCleanFinished: (payload) => {
        if (disposed) return;
        setCleaning(false);
        setCleanProgress(null);
        setConfirm(null);
        if (cleanTaskRef.current) {
          finishTask(
            cleanTaskRef.current,
            payload.failed.length > 0 ? payload.failed[0] : undefined,
          );
          cleanTaskRef.current = null;
        }
        setFailed(payload.failed.length > 0 ? payload.failed : null);
        setNotice(
          t("cleanup.clean_done", {
            freed: formatSize(payload.totalFreed),
            deleted: payload.totalDeleted,
            skipped: payload.totalSkipped,
          }),
        );
        const gone = new Set(payload.items.filter((item) => !item.failed).map((item) => item.path));
        publishEstimate(targetsRef.current.filter((target) => !gone.has(target.path)), rootRef.current);
        removeCleaned(payload.items);
        onCleanedRef.current();
      },
    }).then((stop) => {
      if (disposed) stop();
      else unlisten = stop;
    });
    return () => {
      disposed = true;
      unlisten?.();
    };
    // Subscription is set up once; callbacks only use setters or refs.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const removeCleaned = (items: CleanItemOutcome[]) => {
    const gone = new Set(items.filter((item) => !item.failed).map((item) => item.path));
    if (!gone.size) return;
    setTargets((previous) => previous.filter((target) => !gone.has(target.path)));
    setLargeFiles((previous) => previous.filter((file) => !gone.has(file.path)));
    setGroups((previous) =>
      previous
        .map((group) => ({ ...group, files: group.files.filter((file) => !gone.has(file.path)) }))
        .filter((group) => group.files.length >= 2),
    );
    setSelected((previous) => {
      const next = new Set(previous);
      for (const item of items) {
        if (!item.failed) next.delete(item.path);
      }
      for (const id of [...next]) {
        const separator = id.indexOf("\u0000");
        if (separator >= 0 && gone.has(id.slice(separator + 1))) next.delete(id);
      }
      return next;
    });
  };

  const visibleTargets = useMemo(() => {
    return [...targets].sort((a, b) => {
      const level = LEVEL_ORDER.indexOf(a.danger) - LEVEL_ORDER.indexOf(b.danger);
      if (level !== 0) return level;
      return b.size - a.size;
    });
  }, [targets]);

  const visibleLargeFiles = useMemo(() => {
    const list = [...largeFiles];
    const order = (a: LargeFile, b: LargeFile) => {
      switch (lfSort.key) {
        case "name":
          return a.name.localeCompare(b.name, undefined, { sensitivity: "base" });
        case "path":
          return a.path.localeCompare(b.path, undefined, { sensitivity: "base" });
        default:
          return a.size - b.size;
      }
    };
    list.sort((a, b) => (lfSort.asc ? order(a, b) : -order(a, b)));
    return list;
  }, [largeFiles, lfSort]);

  const visibleGroups = useMemo(() => {
    const order = (a: DuplicateGroup, b: DuplicateGroup) => {
      switch (dupSort.key) {
        case "name":
          return (a.files[0]?.name ?? "").localeCompare(b.files[0]?.name ?? "", undefined, {
            sensitivity: "base",
          });
        case "path":
          return (a.files[0]?.path ?? "").localeCompare(b.files[0]?.path ?? "", undefined, {
            sensitivity: "base",
          });
        case "count":
          return a.files.length - b.files.length;
        default:
          return a.size - b.size;
      }
    };
    return [...groups].sort((a, b) => (dupSort.asc ? order(a, b) : -order(a, b)));
  }, [groups, dupSort]);

  const toggleSort = (
    setter: (update: (previous: SortState) => SortState) => void,
    key: SortKey,
  ) => {
    setter((previous) =>
      previous.key === key
        ? { key, asc: !previous.asc }
        : { key, asc: key === "name" || key === "path" },
    );
  };

  const sortButton = (current: SortState, key: SortKey, onSort: () => void, label: string) => (
    <button className={`sort-btn ${current.key === key ? "active" : ""}`} onClick={onSort}>
      {label}
      {current.key === key && (
        <span className="sort-mark">
          <IconCaret up={current.asc} />
        </span>
      )}
    </button>
  );

  const selectedSize = useMemo(() => {
    let size = 0;
    let count = 0;
    for (const target of targets) {
      if (selected.has(targetId(target))) {
        size += target.size;
        count += Math.max(1, target.fileCount);
      }
    }
    for (const file of largeFiles) {
      if (selected.has(file.path)) {
        size += file.size;
        count += 1;
      }
    }
    for (const group of groups) {
      for (const file of group.files) {
        if (selected.has(file.path)) {
          size += file.size;
          count += 1;
        }
      }
    }
    return { size, count };
  }, [targets, largeFiles, groups, selected]);

  const toggle = (id: string) => {
    setSelected((previous) => {
      const next = new Set(previous);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleMany = (ids: string[], on: boolean) => {
    setSelected((previous) => {
      const next = new Set(previous);
      for (const id of ids) {
        if (on) next.add(id);
        else next.delete(id);
      }
      return next;
    });
  };

  const recommended = visibleTargets.filter((target) => SAFE_LEVELS.includes(target.danger));
  const optional = visibleTargets.filter((target) => target.danger === "B");
  const blocked = visibleTargets.filter((target) => target.danger === "C" || target.danger === "D");

  const recommendedIds = recommended.filter((target) => target.enabled).map(targetId);
  const optionalIds = optional.filter((target) => target.enabled).map(targetId);
  const silentIds = largeFiles.map((file) => file.path);
  const duplicateIds = groups.flatMap((group) => group.files.map((file) => file.path));

  const recommendedSize = recommended.reduce((sum, target) => sum + target.size, 0);
  const optionalSize = optional.reduce((sum, target) => sum + target.size, 0);
  const duplicateSize = groups.reduce((sum, group) => sum + group.wasted, 0);
  const largeSize = largeFiles.reduce((sum, file) => sum + file.size, 0);

  const selectSmartDuplicates = () => {
    setSelected((previous) => {
      const next = new Set(previous);
      for (const group of groups) {
        if (group.files.length < 2 || hasBlockedFile(group.files)) continue;
        let keep = 0;
        let best = dupKeepPriority(group.files[0]);
        for (let i = 1; i < group.files.length; i += 1) {
          const score = dupKeepPriority(group.files[i]);
          if (score > best) {
            best = score;
            keep = i;
          }
        }
        group.files.forEach((file, index) => {
          if (index === keep) next.delete(file.path);
          else next.add(file.path);
        });
      }
      return next;
    });
  };

  const requestClean = () => {
    const items: CleanItem[] = [];
    const names: string[] = [];
    for (const target of targets) {
      if (target.enabled && selected.has(targetId(target))) {
        items.push({ type: "target", key: target.key, path: target.path });
        names.push(t(target.key));
      }
    }
    for (const file of largeFiles) {
      if (selected.has(file.path)) {
        items.push({ type: "file", key: "", path: file.path });
        names.push(file.name);
      }
    }
    for (const group of groups) {
      for (const file of group.files) {
        if (selected.has(file.path)) {
          items.push({ type: "file", key: "", path: file.path });
          names.push(file.name);
        }
      }
    }
    if (!items.length) {
      setNotice(t("cleanup.none_selected"));
      return;
    }
    setConfirm({ items, size: selectedSize.size, names });
  };

  const runClean = async (permanent: boolean) => {
    if (!confirm) return;
    const count = confirm.items.length;
    setCleaning(true);
    setError(null);
    setFailed(null);
    setNotice(null);
    setCleanProgress({ index: 0, total: count, label: "" });
    // Close the confirmation immediately and report progress in the floating
    // task panel; the rest of the app stays usable while files are removed.
    setConfirm(null);
    cleanTaskRef.current = startTask(t("task.clean_title", { n: count }), "", count);
    try {
      await cleanItems(confirm.items, permanent);
    } catch (err) {
      setCleaning(false);
      setCleanProgress(null);
      setError(String(err));
      if (cleanTaskRef.current) {
        finishTask(cleanTaskRef.current, String(err));
        cleanTaskRef.current = null;
      }
    }
  };

  const toggleDetails = async (target: CleanupTarget) => {
    const id = targetId(target);
    if (expanded === id) {
      setExpanded(null);
      return;
    }
    setExpanded(id);
    setDetailsItems([]);
    if (!target.isDir) return;
    try {
      const items = await invoke<{ name: string; path: string; size: number; isDir: boolean }[]>(
        "list_dir",
        { path: target.path, limit: 50 },
      );
      setDetailsItems(items);
    } catch {
      setDetailsItems([]);
    }
  };

  const aiPrompt = (name: string, path: string, size: number, remark: string) =>
    t("ai.prompt.cleanup", {
      name,
      path,
      size: formatSize(size),
      remark,
    });

  const openMenu = (event: MouseEvent, items: MenuItem[]) => {
    event.preventDefault();
    event.stopPropagation();
    setMenu({ x: event.clientX, y: event.clientY, items });
  };

  const phaseLabel = (phase: number) => {
    if (phase === 1) return t("cleanup.dup_phase_size");
    if (phase === 2) return t("cleanup.dup_phase_partial");
    return t("cleanup.dup_phase_full");
  };

  const restItems = [
    ...(optional.length ? [t("cleanup.section_optional")] : []),
    ...(groups.length ? [t("cleanup.section_duplicates")] : []),
    ...(largeFiles.length ? [t("cleanup.section_large")] : []),
  ];

  const targetRow = (target: CleanupTarget, disabled: boolean) => {
    const id = targetId(target);
    return (
      <div key={id}>
        <div
          className={`cleanup-row target-row ${selected.has(id) ? "selected" : ""} ${disabled ? "disabled" : ""}`}
          onDoubleClick={() => void toggleDetails(target)}
          onContextMenu={(event) =>
            openMenu(event, [
              { label: t("ctx.reveal"), onClick: () => void revealPath(target.path) },
              { label: t("cleanup.view_details"), onClick: () => void toggleDetails(target) },
              { label: "", separator: true, onClick: () => undefined },
              {
                label: t("ctx.ai_analyze"),
                onClick: () =>
                  onAiAnalyze(
                    t(target.key),
                    aiPrompt(t(target.key), target.path, target.size, t(warningKey(target.danger))),
                  ),
              },
            ])
          }
          title={target.path}
        >
          <input
            type="checkbox"
            checked={selected.has(id)}
            disabled={disabled || !target.enabled}
            onChange={() => toggle(id)}
          />
          <span className={levelClass(target.danger)}>{target.danger}</span>
          <div className="cleanup-main">
            <span className="cleanup-name">{t(target.key)}</span>
            <span className="cleanup-path">{target.path}</span>
          </div>
          <span className="cleanup-remark" title={t(warningKey(target.danger))}>
            {t(warningKey(target.danger))}
          </span>
          <span className="cleanup-count mono">{formatCount(target.fileCount)}</span>
          <span className="cleanup-size mono">{formatSize(target.size)}</span>
        </div>
        {expanded === id && (
          <div className="cleanup-inline-details">
            <p className="muted">{target.path}</p>
            {target.key === "cleanup.b_recycle" ? (
              <p className="muted">{t("cleanup.details_recycle_msg")}</p>
            ) : detailsItems.length === 0 ? (
              <p className="muted">{t("cleanup.details_contents")}</p>
            ) : (
              <div className="details-list">
                {detailsItems.map((item) => (
                  <div className="details-row" key={item.path} title={item.path}>
                    <span className="name">{item.name}</span>
                    <span className="mono">{formatSize(item.size)}</span>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
    );
  };

  return (
    <div className="cleanup-panel">
      <div className="cleanup-banner">
        <span>
          {t("cleanup.banner_release", { size: formatSize(selectedSize.size) })}
        </span>
        <span className="muted">{t("cleanup.banner_safe")}</span>
        <span className="muted">
          {t("cleanup.banner_items", { n: formatCount(selectedSize.count) })}
        </span>
        {restItems.length > 0 && (
          <span className="muted">{t("cleanup.banner_more", { n: restItems.length })}</span>
        )}
      </div>

      <div className="cleanup-tabs" role="tablist">
        <button
          role="tab"
          aria-selected={tab === "categories"}
          className={`cleanup-tab ${tab === "categories" ? "active" : ""}`}
          onClick={() => setTab("categories")}
        >
          {t("cleanup.tab_categories")}
          <span className="cleanup-tab-meta">{formatSize(recommendedSize + optionalSize)}</span>
        </button>
        <button
          role="tab"
          aria-selected={tab === "large"}
          className={`cleanup-tab ${tab === "large" ? "active" : ""}`}
          onClick={() => setTab("large")}
        >
          {t("cleanup.tab_large_files")}
          <span className="cleanup-tab-meta">{formatSize(largeSize)}</span>
        </button>
        <button
          role="tab"
          aria-selected={tab === "duplicates"}
          className={`cleanup-tab ${tab === "duplicates" ? "active" : ""}`}
          onClick={() => setTab("duplicates")}
        >
          {t("cleanup.tab_duplicates")}
          <span className="cleanup-tab-meta">{formatSize(duplicateSize)}</span>
        </button>
        <div className="toolbar-spacer" />
        <button
          className="btn small"
          disabled={scanning || dupScanning || cleaning || mainScanning}
          onClick={() => void runAuto()}
        >
          {t("cleanup.start_checkup")}
        </button>
      </div>

      {(error || failed || notice) && (
        <div className={`cleanup-inline-banner ${error || failed ? "error" : "ok"}`}>
          <span>
            {error ??
              (failed
                ? t("cleanup.failed_body", { items: failed.slice(0, 3).join("\n") })
                : notice)}
          </span>
          {failed && failed.length > 3 && (
            <span className="muted">{t("cleanup.failed_more", { n: failed.length - 3 })}</span>
          )}
        </div>
      )}

      {scanning && (
        <div className="cleanup-inline-banner cleanup-scan-banner">
          <div className="cleanup-scan-head">
            <span>
              {progress?.scope === "large" || scanScope === "large"
                ? t("cleanup.progress_large")
                : t("cleanup.progress_categories")}
            </span>
            <span className="muted">
              {progress
                ? progress.phase === "discover"
                  ? t("cleanup.progress_discover")
                  : progress.phase === "reading"
                    ? t("cleanup.progress_reading", { n: formatCount(progress.processed) })
                    : progress.phase === "collecting"
                      ? t("cleanup.progress_collecting", { n: formatCount(progress.processed) })
                      : progress.phase === "sizing"
                        ? t("cleanup.progress_sizing", {
                            done: progress.processed,
                            total: progress.total,
                          })
                        : t("cleanup.progress_done")
                : t("cleanup.progress_prepare")}
            </span>
            <div className="toolbar-spacer" />
            <button className="btn small" onClick={requestCancel}>
              {t("button.cancel")}
            </button>
          </div>
          {progress && progress.total > 0 && (
            <div className="cleanup-scan-track">
              <span
                style={{
                  width: `${Math.min(
                    100,
                    Math.round((progress.processed / progress.total) * 100),
                  )}%`,
                }}
              />
            </div>
          )}
        </div>
      )}

      {!scanning && dupScanning && (
        <div className="cleanup-inline-banner cleanup-scan-banner">
          <div className="cleanup-scan-head">
            <span>{t("cleanup.dup_scanning")}</span>
            <span className="muted">
              {dupPhase === 1
                ? t("cleanup.dup_collecting", { n: formatCount(dupCount) })
                : t("cleanup.dup_progress", {
                    phase: phaseLabel(dupPhase),
                    processed: dupPct,
                    total: 100,
                    pct: dupPct,
                  })}
            </span>
            <div className="toolbar-spacer" />
            <button className="btn small" onClick={requestCancel}>
              {t("button.cancel")}
            </button>
          </div>
          <div className="cleanup-scan-track">
            <span style={{ width: `${dupPct}%` }} />
          </div>
        </div>
      )}

      <div className="cleanup-body" ref={bodyRef}>
        {tab === "categories" && (
          <>
        {!root && !rootRef.current && recommended.length === 0 && !scanning && !dupScanning && (
          <div className="cleanup-cta">
            <p>{t("cleanup.empty_categories")}</p>
            <button className="btn primary" onClick={() => void runAuto()}>
              {t("cleanup.start_checkup")}
            </button>
          </div>
        )}

        {recommended.length > 0 && (
          <Section
            title={t("cleanup.section_recommended")}
            note={t("cleanup.warn_regeneratable")}
            size={recommendedSize}
            count={recommended.reduce((sum, target) => sum + target.fileCount, 0)}
          >
            <div className="cleanup-section-check">
              <TriCheckbox
                ids={recommendedIds}
                selected={selected}
                onChange={(on) => toggleMany(recommendedIds, on)}
              />
              <span>{t("cleanup.select_all")}</span>
            </div>
            {recommended.map((target) => targetRow(target, false))}
          </Section>
        )}

        {optional.length > 0 && (
          <Section
            title={t("cleanup.section_optional")}
            note={t("cleanup.warn_maybe_useful")}
            size={optionalSize}
            count={optional.reduce((sum, target) => sum + target.fileCount, 0)}
          >
            <div className="cleanup-section-check">
              <TriCheckbox
                ids={optionalIds}
                selected={selected}
                onChange={(on) => toggleMany(optionalIds, on)}
              />
              <span>{t("cleanup.select_all")}</span>
            </div>
            {optional.map((target) => targetRow(target, false))}
          </Section>
        )}

        {!scanning && (root || rootRef.current) && visibleTargets.length === 0 && (
          <div className="cleanup-empty">{t("cleanup.empty_categories")}</div>
        )}
          </>
        )}

        {tab === "duplicates" && (
        <section className="cleanup-section">
          <header className="cleanup-section-head">
            <strong>{t("cleanup.section_duplicates")}</strong>
            <span className="cleanup-section-meta">
              {dupDone
                ? t("cleanup.dup_scan_done", { groups: dupDone.groups, files: dupDone.files })
                : ""}
            </span>
          </header>
          {!dupScanning && dupDone && dupDone.groups === 0 && (
            <div className="cleanup-empty">{t("cleanup.dup_scan_empty")}</div>
          )}
          {!dupScanning && !dupDone && groups.length === 0 && (
            <div className="cleanup-empty">{t("cleanup.dup_idle")}</div>
          )}
          {visibleGroups.length > 0 && (
            <div className="cleanup-section-check cleanup-sortbar">
              <TriCheckbox
                ids={duplicateIds}
                selected={selected}
                onChange={(on) => toggleMany(duplicateIds, on)}
              />
              <button className="btn small" onClick={selectSmartDuplicates}>
                {t("cleanup.smart_select")}
              </button>
              {sortButton(dupSort, "size", () => toggleSort(setDupSort, "size"), t("cleanup.col_size"))}
              {sortButton(dupSort, "count", () => toggleSort(setDupSort, "count"), t("cleanup.col_items"))}
              <span className="muted">{formatSize(duplicateSize)}</span>
            </div>
          )}
          {visibleGroups.slice(0, dupLimit).map((group, groupIndex) => (
            <div
              className="dup-group"
              key={`${group.size}-${groupIndex}-${group.files[0]?.path ?? ""}`}
            >
              <div className="dup-group-head">
                <span className="dup-group-title">
                  {t("cleanup.dup_group_label", { count: group.files.length })}
                </span>
                <span className="dup-group-meta">
                  {formatSize(group.size)} × {group.files.length} ·{" "}
                  {t("cleanup.col_dup_wasted")} {formatSize(group.wasted)}
                </span>
                {hasBlockedFile(group.files) && (
                  <span className="cleanup-manual-chip">{t("cleanup.dup_manual")}</span>
                )}
              </div>
              {group.files.map((file) => (
                <div
                  key={file.path}
                  className={`cleanup-row file-row ${selected.has(file.path) ? "selected" : ""}`}
                  title={file.path}
                  onContextMenu={(event) =>
                    openMenu(event, [
                      { label: t("ctx.reveal"), onClick: () => void revealPath(file.path) },
                      { label: t("ctx.open_file"), onClick: () => void openPath(file.path) },
                      { label: "", separator: true, onClick: () => undefined },
                      {
                        label: t("ctx.ai_analyze"),
                        onClick: () =>
                          onAiAnalyze(
                            file.name,
                            aiPrompt(file.name, file.path, file.size, t(warningKey(file.danger))),
                          ),
                      },
                    ])
                  }
                >
                  <input
                    type="checkbox"
                    checked={selected.has(file.path)}
                    onChange={() => toggle(file.path)}
                  />
                  <span className={levelClass(file.danger)}>{file.danger}</span>
                  <div className="cleanup-main" onClick={() => void revealPath(file.path)}>
                    <span className="cleanup-name">{file.name}</span>
                    <span className="cleanup-path">{file.path}</span>
                  </div>
                  <span className="cleanup-size mono">{formatSize(file.size)}</span>
                </div>
              ))}
            </div>
          ))}
          {visibleGroups.length > dupLimit && (
            <div className="table-more">
              <button className="btn small" onClick={() => setDupLimit((value) => value + 150)}>
                {t("table.show_more", { n: formatCount(visibleGroups.length - dupLimit) })}
              </button>
            </div>
          )}
        </section>
        )}

        {tab === "large" && (
          <>
            <div className="cleanup-tab-head">
              <div className="toolbar-spacer" />
              <label className="cleanup-threshold">
                <span>{t("cleanup.large_threshold")}</span>
                <input
                  className="threshold-input"
                  type="text"
                  inputMode="numeric"
                  value={thresholdDraft}
                  disabled={scanning || dupScanning || cleaning || mainScanning}
                  onChange={(event) =>
                    setThresholdDraft(event.target.value.replace(/[^\d]/g, ""))
                  }
                  onBlur={commitThreshold}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") commitThreshold();
                  }}
                />
                <span>MB</span>
              </label>
            </div>
          {largeFiles.length > 0 ? (
          <Section
            title={t("cleanup.section_large")}
            note={t("cleanup.warn_maybe_useful")}
            size={largeSize}
            count={largeFiles.length}
          >
            <div className="cleanup-section-check cleanup-sortbar">
              <TriCheckbox
                ids={silentIds}
                selected={selected}
                onChange={(on) => toggleMany(silentIds, on)}
              />
              {sortButton(lfSort, "name", () => toggleSort(setLfSort, "name"), t("cleanup.col_name"))}
              {sortButton(lfSort, "size", () => toggleSort(setLfSort, "size"), t("cleanup.col_size"))}
            </div>
            {visibleLargeFiles.map((file) => (
              <div
                key={file.path}
                className={`cleanup-row file-row ${selected.has(file.path) ? "selected" : ""}`}
                title={file.path}
                onContextMenu={(event) =>
                  openMenu(event, [
                    { label: t("ctx.reveal"), onClick: () => void revealPath(file.path) },
                    { label: t("ctx.open_file"), onClick: () => void openPath(file.path) },
                    { label: "", separator: true, onClick: () => undefined },
                    {
                      label: t("ctx.ai_analyze"),
                      onClick: () =>
                        onAiAnalyze(
                          file.name,
                          aiPrompt(file.name, file.path, file.size, t(warningKey(file.danger))),
                        ),
                    },
                  ])
                }
              >
                <input
                  type="checkbox"
                  checked={selected.has(file.path)}
                  onChange={() => toggle(file.path)}
                />
                <span className={levelClass(file.danger)}>{file.danger}</span>
                <div className="cleanup-main" onClick={() => void revealPath(file.path)}>
                  <span className="cleanup-name">{file.name}</span>
                  <span className="cleanup-path">{file.path}</span>
                </div>
                <span className="cleanup-size mono">{formatSize(file.size)}</span>
              </div>
            ))}
          </Section>
          ) : (
            !scanning && <div className="cleanup-empty">{t("cleanup.empty_large")}</div>
          )}
          </>
        )}

        {tab === "categories" && blocked.length > 0 && (
          <details className="cleanup-section cleanup-blocked">
            <summary className="cleanup-section-head">
              <strong>{t("cleanup.section_blocked")}</strong>
              <span className="cleanup-section-note">{t("cleanup.warn_forbidden")}</span>
              <span className="cleanup-section-meta">
                {t("cleanup.section_meta", {
                  count: formatCount(blocked.reduce((sum, target) => sum + target.fileCount, 0)),
                  size: formatSize(blocked.reduce((sum, target) => sum + target.size, 0)),
                })}
              </span>
            </summary>
            {blocked.map((target) => targetRow(target, true))}
          </details>
        )}
      </div>

      <div className="cleanup-footer">
        <div className="cleanup-summary">
          <span>
            {t("cleanup.selected", {
              size: formatSize(selectedSize.size),
              count: selectedSize.count,
            })}
          </span>
          {cleanProgress && (
            <span className="muted">
              {t("cleanup.cleaning")} {cleanProgress.index}/{cleanProgress.total}
            </span>
          )}
        </div>
        <div className="toolbar-spacer" />
        <button className="btn primary" disabled={cleaning || selectedSize.count === 0} onClick={requestClean}>
          {cleaning ? t("cleanup.cleaning") : t("cleanup.clean_recycle")}
        </button>
      </div>

      {cleaning && cleanProgress && cleanProgress.total > 0 && (
        <div className="cleanup-progress-bar">
          <span
            style={{
              width: `${Math.round((cleanProgress.index / cleanProgress.total) * 100)}%`,
            }}
          />
        </div>
      )}

      <Fade show={Boolean(menu)}>
        {menu && (
          <ContextMenu
            x={menu.x}
            y={menu.y}
            items={menu.items}
            onClose={() => setMenu(null)}
          />
        )}
      </Fade>

      <Fade show={Boolean(confirm)}>
        {confirm && (
          <Modal
            title={t("cleanup.clean_title")}
            width={560}
            onClose={() => !cleaning && setConfirm(null)}
            footer={
              <>
                <button className="btn" disabled={cleaning} onClick={() => setConfirm(null)}>
                  {t("button.cancel")}
                </button>
                <button
                  className="btn danger-outline"
                  disabled={cleaning}
                  onClick={() => void runClean(true)}
                >
                  {t("cleanup.clean_permanent")}
                </button>
                <button className="btn primary" disabled={cleaning} onClick={() => void runClean(false)}>
                  {t("cleanup.clean_recycle")}
                </button>
              </>
            }
          >
            <p className="dialog-text">
              {t("cleanup.clean_body", {
                size: formatSize(confirm.size),
                names: confirm.names.slice(0, 6).join("\n"),
                more:
                  confirm.names.length > 6
                    ? t("dialog.recycle.more", { n: confirm.names.length - 6 })
                    : "",
              })}
            </p>
            <p className="dialog-text muted">{t("cleanup.clean_hint")}</p>
          </Modal>
        )}
      </Fade>
    </div>
  );
}
