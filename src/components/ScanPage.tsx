import { useCallback, useEffect, useMemo, useRef, useState, type MouseEvent } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { useI18n } from "../context/I18nContext";
import { useSettings } from "../context/SettingsContext";
import FileTable, { type SortKey } from "../components/FileTable";
import StatusBar from "./StatusBar";
import Treemap from "../components/Treemap";
import LegendBar from "../components/LegendBar";
import MovePathDialog from "../components/MovePathDialog";
import AiDialog from "../components/AiDialog";
import Breadcrumb from "../components/Breadcrumb";
import PageHeader from "./PageHeader";
import ContextMenu, { type MenuItem } from "../components/ContextMenu";
import LockerDialog from "../components/LockerDialog";
import Modal from "../components/Modal";
import Fade from "../components/Fade";
import PropertiesDialog from "../components/PropertiesDialog";
import { IconDrive, IconSearch } from "../components/icons";
import { indexVolumes } from "../lib/index";
import type { VolumeInfo } from "../types/index";
import {
  cancelScan,
  defaultPath,
  getDirectory,
  getScanRoot,
  getTreemap,
  releaseScan,
  searchTree,
  startScan,
  subscribeScan,
} from "../lib/scan";
import { openPath, revealPath } from "../lib/ops";
import { runDeleteTask } from "../lib/fileTasks";
import { closeLockingProcesses } from "../lib/locker";
import { formatSize, formatCount, pathSegments } from "../lib/format";
import { typeKey } from "../lib/fileType";
import type {
  DirectoryView,
  NodeEntry,
  ScanSummary,
  TreemapNode,
} from "../types/scan";
import type { LockingProcess } from "../types/locker";
import { isDir } from "../types/scan";
import { LANGUAGE_LABELS } from "../i18n/shell";

const PAGE_SIZE = 200;

interface DeleteConfirm {
  permanent: boolean;
  paths: string[];
  names: string[];
}

interface RecycleFallback {
  paths: string[];
  lines: string[];
}

interface LockPrompt {
  paths: string[];
  permanent: boolean;
  procs: LockingProcess[];
}

function compareEntries(a: NodeEntry, b: NodeEntry, key: SortKey, parentSize: number): number {
  switch (key) {
    case "name":
      return a.name.localeCompare(b.name, undefined, { sensitivity: "base" });
    case "items":
      return a.fileCount + a.dirCount - (b.fileCount + b.dirCount);
    case "type":
      return typeKey(a).localeCompare(typeKey(b));
    case "percent":
      return parentSize > 0 ? a.size / parentSize - b.size / parentSize : a.size - b.size;
    case "size":
    default:
      return a.size - b.size;
  }
}

export default function ScanPage() {
  const { t, language } = useI18n();
  const { settings, update } = useSettings();

  const [path, setPath] = useState("");
  const [current, setCurrent] = useState<NodeEntry | null>(null);
  const [entries, setEntries] = useState<NodeEntry[]>([]);
  const [entriesTotal, setEntriesTotal] = useState(0);
  const [treemap, setTreemap] = useState<TreemapNode | null>(null);
  const [scanning, setScanning] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [summary, setSummary] = useState<ScanSummary | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [volumes, setVolumes] = useState<VolumeInfo[]>([]);
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<NodeEntry[] | null>(null);
  const [sortKey, setSortKey] = useState<SortKey>("size");
  const [sortAsc, setSortAsc] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [confirm, setConfirm] = useState<DeleteConfirm | null>(null);
  const [fallback, setFallback] = useState<RecycleFallback | null>(null);
  const [lockPrompt, setLockPrompt] = useState<LockPrompt | null>(null);
  const [menu, setMenu] = useState<{ x: number; y: number; entry: NodeEntry } | null>(null);
  const [treeMenu, setTreeMenu] = useState<{ x: number; y: number; entry: NodeEntry } | null>(null);
  const [hiddenTypes, setHiddenTypes] = useState<Set<string>>(new Set());
  const [properties, setProperties] = useState<NodeEntry | null>(null);
  const [moveTarget, setMoveTarget] = useState<string[] | null>(null);
  const [aiSession, setAiSession] = useState<{
    open: boolean;
    key: number;
    subject: string;
    prompt: string;
  }>({ open: false, key: 0, subject: "", prompt: "" });

  const skipHeavy = settings?.scan.skipHeavyDirs ?? true;
  const showFiles = settings?.scan.showFiles ?? true;
  const filesHidden = useMemo(
    () => !showFiles && entries.some((entry) => !isDir(entry)),
    [entries, showFiles],
  );
  const navigationId = useRef(0);
  const loadingMore = useRef(false);
  const scanningRef = useRef(false);
  scanningRef.current = scanning;
  const searchRef = useRef<HTMLInputElement>(null);
  // Mirrors whether the backend currently holds a scan tree. A rescan drops
  // the old tree immediately, so navigation/search must stay silent until the
  // new tree is installed.
  const hasTreeRef = useRef(false);
  // Root of the tree currently held by the backend, so the overview can reuse
  // it instead of forcing another whole-volume scan.
  const scanRootRef = useRef<string | null>(null);
  // Latest directory shown in the list; async delete completion must not yank
  // the user back if they navigated elsewhere meanwhile.
  const currentPathRef = useRef<string | null>(null);
  currentPathRef.current = current?.path ?? null;
  // Anchor of the last plain/Ctrl selection, used by Shift range selection.
  const selectionAnchor = useRef<string | null>(null);

  const navigate = useCallback(async (target: string) => {
    const requestId = ++navigationId.current;
    try {
      const view: DirectoryView = await getDirectory(target, 0, PAGE_SIZE);
      if (requestId !== navigationId.current) return;
      setCurrent(view.node);
      setEntries(view.children);
      setEntriesTotal(view.total);
      setSelected(new Set());
      selectionAnchor.current = null;
      setQuery("");
      setResults(null);
      setError(null);
    } catch (err) {
      if (requestId === navigationId.current && hasTreeRef.current) setError(String(err));
    }
  }, []);

  const runScan = useCallback(
    async (target: string) => {
      const trimmed = target.trim();
      // Repeated triggers (F5, menu, path Enter) must not stack scans.
      if (!trimmed || scanningRef.current) return;
      const hadTree = hasTreeRef.current;
      hasTreeRef.current = false;
      setError(null);
      setNotice(null);
      setCancelling(false);
      setScanning(true);
      setResults(null);
      setQuery("");
      setSummary(null);
      setSelected(new Set());
      selectionAnchor.current = null;
      try {
        await startScan(trimmed, skipHeavy);
      } catch (err) {
        // An invalid path is rejected before the backend drops the old tree.
        hasTreeRef.current = hadTree;
        setScanning(false);
        setError(String(err));
      }
    },
    [skipHeavy],
  );

  /** Switching volumes mid-scan cancels the old run and waits for it to settle
   * so the new tree can never be mixed with stale progress events. */
  const switchVolume = useCallback(
    async (letter: string) => {
      const root = `${letter}:\\`;
      if (!scanningRef.current) {
        setPath(root);
        void runScan(root);
        return;
      }
      setCancelling(true);
      await cancelScan().catch(() => undefined);
      const deadline = Date.now() + 5000;
      while (scanningRef.current && Date.now() < deadline) {
        await new Promise((resolve) => window.setTimeout(resolve, 60));
      }
      setCancelling(false);
      setPath(root);
      void runScan(root);
    },
    [runScan],
  );

  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | undefined;
    void subscribeScan({
      onProgress: () => undefined,
      onFinished: (payload) => {
        if (disposed) return;
        hasTreeRef.current = true;
        scanRootRef.current = payload.root.path;
        setScanning(false);
        setCancelling(false);
        setSummary({
          path: payload.root.path,
          size: payload.root.size,
          files: payload.root.fileCount,
          folders: payload.root.dirCount,
          elapsedMs: payload.elapsedMs,
          engine: payload.engine,
        });
        setPath(payload.root.path);
        window.dispatchEvent(
          new CustomEvent("ncduwin:scan-finished", { detail: { path: payload.root.path } }),
        );
        void navigate(payload.root.path);
      },
      onFailed: (payload) => {
        if (disposed) return;
        setScanning(false);
        setCancelling(false);
        if (payload.code === "cancelled") {
          setNotice(t("status.cancelled"));
        } else {
          setError(t("status.scan_failed", { msg: payload.message }));
        }
      },
      onLowMemory: () => {
        if (!disposed) setNotice(t("status.low_memory"));
      },
    }).then((stop) => {
      if (disposed) stop();
      else unlisten = stop;
    });
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [navigate, t]);

  useEffect(() => {
    let disposed = false;
    void defaultPath().then((home) => {
      if (disposed || !home) return;
      setPath(home);
    });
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

  useEffect(() => {
    if (!current) return;
    let disposed = false;
    void getTreemap(current.path, 1, showFiles)
      .then((node) => {
        if (!disposed) setTreemap(node);
      })
      .catch(() => {
        if (!disposed) setTreemap(null);
      });
    return () => {
      disposed = true;
    };
  }, [current, showFiles]);

  useEffect(() => {
    const trimmed = query.trim();
    if (!trimmed || !current || !hasTreeRef.current) {
      setResults(null);
      return;
    }
    let disposed = false;
    const timer = window.setTimeout(() => {
      void searchTree(current.path, trimmed)
        .then((found) => {
          if (!disposed) setResults(found);
        })
        .catch(() => {
          if (!disposed) setResults([]);
        });
    }, 220);
    return () => {
      disposed = true;
      window.clearTimeout(timer);
    };
  }, [query, current]);

  const activeEntries = results ?? entries;
  const parentSize = current?.size ?? 0;
  const isDefaultSort = sortKey === "size" && !sortAsc;

  const sortedEntries = useMemo(() => {
    if (isDefaultSort && !results) return activeEntries;
    const list = [...activeEntries];
    list.sort((a, b) => {
      const order = compareEntries(a, b, sortKey, parentSize);
      return sortAsc ? order : -order;
    });
    return list;
  }, [activeEntries, isDefaultSort, results, sortKey, sortAsc, parentSize]);

  // Selection may mix list rows with treemap tiles, so names/sizes are
  // resolved from both sources instead of the currently paged entry list.
  const selectionMeta = useMemo(() => {
    const map = new Map<string, { name: string; size: number }>();
    for (const child of treemap?.children ?? []) {
      map.set(child.path, { name: child.name, size: child.size });
    }
    for (const entry of sortedEntries) {
      map.set(entry.path, { name: entry.name, size: entry.size });
    }
    return map;
  }, [sortedEntries, treemap]);

  const selectedSize = useMemo(() => {
    let total = 0;
    for (const path of selected) total += selectionMeta.get(path)?.size ?? 0;
    return total;
  }, [selected, selectionMeta]);

  const loadMore = useCallback(async () => {
    if (!current || loadingMore.current || entries.length >= entriesTotal) return;
    loadingMore.current = true;
    const requestId = navigationId.current;
    try {
      const view = await getDirectory(current.path, entries.length, PAGE_SIZE);
      if (requestId !== navigationId.current) return;
      setEntries((prev) => [...prev, ...view.children]);
      setEntriesTotal(view.total);
    } catch {
      /* ignore */
    } finally {
      loadingMore.current = false;
    }
  }, [current, entries.length, entriesTotal]);

  useEffect(() => {
    if (results || !current) return;
    if (sortKey === "size" && !sortAsc) return;
    if (entries.length >= entriesTotal) return;
    let disposed = false;
    void getDirectory(current.path)
      .then((view) => {
        if (disposed) return;
        setEntries(view.children);
        setEntriesTotal(view.total);
      })
      .catch(() => undefined);
    return () => {
      disposed = true;
    };
  }, [results, current, sortKey, sortAsc, entries.length, entriesTotal]);

  const onSort = useCallback(
    (key: SortKey) => {
      if (key === sortKey) {
        setSortAsc((value) => !value);
      } else {
        setSortKey(key);
        setSortAsc(key === "name" || key === "type");
      }
    },
    [sortKey],
  );

  const activate = useCallback(
    (entry: NodeEntry) => {
      if (isDir(entry)) {
        void navigate(entry.path);
      } else {
        void openPath(entry.path).catch((err) => setError(String(err)));
      }
    },
    [navigate],
  );

  const select = useCallback(
    (entry: NodeEntry, additive: boolean, range = false) => {
      if (range && selectionAnchor.current) {
        const paths = sortedEntries.map((item) => item.path);
        const from = paths.indexOf(selectionAnchor.current);
        const to = paths.indexOf(entry.path);
        if (from >= 0 && to >= 0) {
          const [start, end] = from < to ? [from, to] : [to, from];
          setSelected((previous) => {
            const next = new Set(additive ? previous : []);
            for (let index = start; index <= end; index += 1) next.add(paths[index]);
            return next;
          });
          return;
        }
      }
      selectionAnchor.current = entry.path;
      setSelected((previous) => {
        const next = additive ? new Set(previous) : new Set<string>();
        if (additive && previous.has(entry.path)) next.delete(entry.path);
        else next.add(entry.path);
        return next;
      });
    },
    [sortedEntries],
  );

  // Ctrl+click toggles a treemap tile, Shift+click replaces the selection with
  // the clicked range computed by the treemap's own visual order.
  const selectPaths = useCallback((paths: string[], additive: boolean) => {
    setSelected((previous) => {
      const next = additive ? new Set(previous) : new Set<string>();
      for (const path of paths) {
        if (additive && previous.has(path)) next.delete(path);
        else next.add(path);
      }
      return next;
    });
  }, []);

  /** Ctrl+A selects everything in the current view, loading the remaining
   * pages first so "all" never silently means "first 200 rows". */
  const selectAll = useCallback(async () => {
    if (!current) return;
    let list = activeEntries;
    if (!results && entries.length < entriesTotal) {
      try {
        const view = await getDirectory(current.path);
        setEntries(view.children);
        setEntriesTotal(view.total);
        list = view.children;
      } catch {
        /* fall back to the rows already loaded */
      }
    }
    selectionAnchor.current = null;
    setSelected(new Set(list.map((entry) => entry.path)));
  }, [activeEntries, current, entries.length, entriesTotal, results]);

  const browse = useCallback(async () => {
    const picked = await open({ directory: true, multiple: false, title: t("button.browse") });
    if (typeof picked === "string") {
      setPath(picked);
      await runScan(picked);
    }
  }, [runScan, t]);

  const buildAiPrompt = useCallback(
    (node: NodeEntry) => {
      const intro = t("ai.prompt.intro", { lang: LANGUAGE_LABELS[language] });
      const kind = isDir(node) ? t("ai.prompt.kind_dir") : t("ai.prompt.kind_file");
      const children = [...entries]
        .sort((a, b) => b.size - a.size)
        .slice(0, 20)
        .map((entry) =>
          t("ai.prompt.children_line", { name: entry.name, size: formatSize(entry.size) }),
        )
        .join("\n");
      return t("ai.prompt.dir", {
        intro,
        path: node.path,
        kind,
        size: formatSize(node.size),
        files: formatCount(node.fileCount),
        folders: formatCount(node.dirCount),
        limit: 20,
        children,
      });
    },
    [entries, language, t],
  );

  useEffect(() => {
    const handler = (event: Event) => {
      const action = (event as CustomEvent<string>).detail;
      if (action === "open") {
        void browse();
      } else if (action === "rescan") {
        void runScan(current?.path ?? path);
      } else if (action === "refresh") {
        if (current) void navigate(current.path);
        else void runScan(path);
      } else if (action === "up") {
        const parent = current ? pathSegments(current.path).slice(0, -1).pop() : null;
        if (parent) void navigate(parent.path);
      } else if (action === "toggle-files" && settings) {
        update({ scan: { ...settings.scan, showFiles: !settings.scan.showFiles } });
      } else if (action === "ai-analyze" && current) {
        const prompt = buildAiPrompt(current);
        setAiSession((previous) => ({
          open: true,
          key: previous.key + 1,
          subject: current.name,
          prompt,
        }));
      }
    };
    window.addEventListener("ncduwin:action", handler);
    return () => window.removeEventListener("ncduwin:action", handler);
  }, [browse, buildAiPrompt, current, navigate, path, runScan, settings, update]);

  // Navigation handed over from the sidebar / overview page. ScanPage stays
  // mounted while hidden, so these listeners are always available.
  useEffect(() => {
    const onOpenScan = (event: Event) => {
      const detail = (event as CustomEvent<{ path?: string; scan?: boolean }>).detail;
      const target = detail?.path?.trim();
      if (!target) return;
      if (detail.scan) {
        // The overview only asks for a scan when the user starts an analysis.
        // If this volume is already scanned, reuse the tree instead of
        // running another whole-volume pass (rescan only on volume change).
        const scannedRoot = scanRootRef.current;
        const sameVolume =
          hasTreeRef.current &&
          Boolean(scannedRoot) &&
          scannedRoot!.slice(0, 2).toLowerCase() === target.slice(0, 2).toLowerCase();
        if (sameVolume && scannedRoot) {
          const normalizedTarget = target.replace(/\//g, "\\").toLowerCase();
          const normalizedRoot = scannedRoot.replace(/\//g, "\\").toLowerCase();
          void navigate(normalizedTarget.startsWith(normalizedRoot) ? target : scannedRoot);
          return;
        }
        void runScan(target);
        return;
      }
      void navigate(target);
    };
    window.addEventListener("ncduwin:open-scan", onOpenScan);
    return () => {
      window.removeEventListener("ncduwin:open-scan", onOpenScan);
    };
  }, [navigate, runScan]);

  useEffect(() => {
    const nameOf = (target: string) =>
      target.split(/[\\/]/).filter(Boolean).pop() ?? target;
    const handleDelete = (event: Event) => {
      const detail = (event as CustomEvent<{ paths?: string[]; permanent?: boolean }>).detail;
      if (!detail?.paths?.length) return;
      setConfirm({
        permanent: Boolean(detail.permanent),
        paths: detail.paths,
        names: detail.paths.map(nameOf),
      });
    };
    const handleAi = (event: Event) => {
      const detail = (
        event as CustomEvent<{ path?: string; name?: string; size?: number; isDir?: boolean }>
      ).detail;
      if (!detail?.path) return;
      const name = detail.name ?? nameOf(detail.path);
      const intro = t("ai.prompt.intro", { lang: LANGUAGE_LABELS[language] });
      const prompt = t("ai.prompt.dir", {
        intro,
        path: detail.path,
        kind: detail.isDir ? t("ai.prompt.kind_dir") : t("ai.prompt.kind_file"),
        size: formatSize(detail.size ?? 0),
        files: formatCount(0),
        folders: formatCount(0),
        limit: 0,
        children: "",
      });
      setAiSession((previous) => ({
        open: true,
        key: previous.key + 1,
        subject: name,
        prompt,
      }));
    };
    const handleMove = (event: Event) => {
      const detail = (event as CustomEvent<{ paths?: string[] }>).detail;
      if (detail?.paths?.length) setMoveTarget(detail.paths);
    };

    const handleLocate = (event: Event) => {
      const detail = (event as CustomEvent<{ path?: string }>).detail;
      const target = detail?.path;
      if (!target) return;
      const parent = pathSegments(target).slice(0, -1).pop();
      if (!parent) return;
      // Locate may target any child, so load the full listing after the
      // first page before selecting it.
      void (async () => {
        await navigate(parent.path);
        const requestId = navigationId.current;
        try {
          const view = await getDirectory(parent.path);
          if (requestId !== navigationId.current) return;
          setEntries(view.children);
          setEntriesTotal(view.total);
        } catch {
          /* keep the first page */
        }
        setSelected(new Set([target]));
        selectionAnchor.current = target;
      })();
    };
    const handleProperties = (event: Event) => {
      const detail = (
        event as CustomEvent<{
          path?: string;
          name?: string;
          size?: number;
          isDir?: boolean;
          hidden?: boolean;
        }>
      ).detail;
      if (!detail?.path) return;
      setProperties({
        path: detail.path,
        name: detail.name ?? nameOf(detail.path),
        kind: detail.isDir ? "directory" : "file",
        size: detail.size ?? 0,
        fileCount: 0,
        dirCount: 0,
        isHidden: Boolean(detail.hidden),
        skipped: false,
        error: null,
      });
    };
    window.addEventListener("ncduwin:delete-paths", handleDelete);
    window.addEventListener("ncduwin:ai-analyze-path", handleAi);
    window.addEventListener("ncduwin:move-paths", handleMove);
    window.addEventListener("ncduwin:locate", handleLocate);
    window.addEventListener("ncduwin:properties-path", handleProperties);
    return () => {
      window.removeEventListener("ncduwin:delete-paths", handleDelete);
      window.removeEventListener("ncduwin:ai-analyze-path", handleAi);
      window.removeEventListener("ncduwin:move-paths", handleMove);
      window.removeEventListener("ncduwin:locate", handleLocate);
      window.removeEventListener("ncduwin:properties-path", handleProperties);
    };
  }, [language, navigate, t]);

  const requestDelete = useCallback(
    (permanent: boolean, target?: NodeEntry) => {
      // A right-clicked row outside the current selection deletes just itself,
      // otherwise every selected path is targeted (including treemap tiles
      // that are not part of the paged list).
      const paths =
        target && !selected.has(target.path) ? [target.path] : Array.from(selected);
      if (!paths.length) return;
      setConfirm({
        permanent,
        paths,
        names: paths.map(
          (path) => selectionMeta.get(path)?.name ?? path.split(/[\\/]/).pop() ?? path,
        ),
      });
    },
    [selected, selectionMeta],
  );

  const performDelete = async (paths: string[], permanent: boolean) => {
    setConfirm(null);
    setError(null);
    const origin = current?.path ?? null;
    try {
      const result = await runDeleteTask(
        paths,
        permanent,
        t(permanent ? "task.delete_title" : "task.recycle_title", { n: paths.length }),
      );
      const locked = result.failed.filter((item) => (item.lockedBy?.length ?? 0) > 0);
      const otherFailures = result.failed.filter((item) => !(item.lockedBy?.length ?? 0));
      if (locked.length > 0) {
        const procs: LockingProcess[] = [];
        for (const item of locked) {
          for (const process of item.lockedBy ?? []) {
            if (!procs.some((existing) => existing.pid === process.pid)) procs.push(process);
          }
        }
        setLockPrompt({ paths: locked.map((item) => item.path), permanent, procs });
      }
      if (!permanent && result.deleted === 0 && otherFailures.length > 0 && locked.length === 0) {
        setFallback({
          paths,
          lines: otherFailures.map((item) => `${item.path}: ${item.message}`),
        });
        return;
      }
      if (result.deleted > 0) {
        window.dispatchEvent(
          new CustomEvent("ncduwin:paths-deleted", {
            detail: { paths: result.deletedPaths },
          }),
        );
        setNotice(
          permanent
            ? t("status.deleted", { n: result.deleted })
            : t("status.moved_recycle", { n: result.deleted }),
        );
      }
      if (otherFailures.length > 0) {
        setError(otherFailures.map((item) => `${item.path}: ${item.message}`).join("\n"));
      }
      if (result.deleted > 0 || locked.length === 0) {
        setFallback(null);
        setSelected(new Set());
        // Only refresh when the user is still looking at the same folder; a
        // background delete must never yank them back after they navigated on.
        if (origin && currentPathRef.current === origin) {
          await navigate(origin);
          const root = await getScanRoot();
          if (root && summary?.path === root.path) {
            setSummary((previous) =>
              previous
                ? {
                    ...previous,
                    size: root.size,
                    files: root.fileCount,
                    folders: root.dirCount,
                  }
                : previous,
            );
          }
        }
      }
    } catch (err) {
      setError(String(err));
    }
  };

  const retryLockedDelete = async () => {
    if (!lockPrompt) return;
    const names = lockPrompt.procs.map((process) => process.name).join("、");
    const closable = lockPrompt.procs.filter((process) => process.safeToClose);
    if (!closable.length) {
      setError(t("op_guard.blocked_noclose", { procs: names }));
      setLockPrompt(null);
      return;
    }
    try {
      const outcomes = await closeLockingProcesses(closable.map((process) => process.pid));
      const closed = outcomes.some(
        (outcome) => outcome.result === "exited" || outcome.result === "killed",
      );
      if (!closed) {
        setError(t("op_guard.blocked_body", { procs: names }));
        setLockPrompt(null);
        return;
      }
      const paths = lockPrompt.paths;
      const permanent = lockPrompt.permanent;
      setLockPrompt(null);
      await performDelete(paths, permanent);
    } catch (err) {
      setError(String(err));
    }
  };

  const openContextMenu = useCallback(
    (entry: NodeEntry, event: MouseEvent) => {
      if (!selected.has(entry.path)) {
        selectionAnchor.current = entry.path;
        setSelected(new Set([entry.path]));
      }
      setMenu({ x: event.clientX, y: event.clientY, entry });
    },
    [selected],
  );

  const treeContextMenu = useCallback(
    (entry: NodeEntry, event: MouseEvent) => {
      if (!selected.has(entry.path)) {
        selectionAnchor.current = entry.path;
        setSelected(new Set([entry.path]));
      }
      setTreeMenu({ x: event.clientX, y: event.clientY, entry });
    },
    [selected],
  );

  const showFilesAll = useCallback(() => {
    update({ scan: { ...settings!.scan, showFiles: true } });
  }, [settings, update]);

  const release = useCallback(async () => {
    try {
      await releaseScan();
      hasTreeRef.current = false;
      scanRootRef.current = null;
      setCurrent(null);
      setEntries([]);
      setEntriesTotal(0);
      setTreemap(null);
      setSummary(null);
      setResults(null);
      setQuery("");
      setSelected(new Set());
      selectionAnchor.current = null;
      setNotice(t("status.released"));
    } catch (err) {
      setError(String(err));
    }
  }, [t]);

  const copyPath = async (entry: NodeEntry) => {
    try {
      await navigator.clipboard.writeText(entry.path);
      setNotice(t("status.copied", { path: entry.path }));
    } catch (err) {
      setError(String(err));
    }
  };

  const menuItems = (entry: NodeEntry): MenuItem[] => {
    const sources =
      selected.has(entry.path) && selected.size > 1 ? Array.from(selected) : [entry.path];
    const analyze = () => {
      const prompt = buildAiPrompt(entry);
      setAiSession((previous) => ({
        open: true,
        key: previous.key + 1,
        subject: entry.name,
        prompt,
      }));
    };
    const items: MenuItem[] = [];
    if (isDir(entry)) {
      items.push({ label: t("ctx.open_folder"), onClick: () => void openPath(entry.path) });
    } else {
      items.push({ label: t("ctx.open_file"), onClick: () => void openPath(entry.path) });
    }
    items.push(
      { label: t("ctx.reveal"), onClick: () => void revealPath(entry.path) },
      { label: t("ctx.copy_path"), onClick: () => void copyPath(entry) },
      { label: t("ctx.move_to"), onClick: () => setMoveTarget(sources) },
      { label: "", separator: true, onClick: () => undefined },
      { label: t("dialog.recycle.title"), onClick: () => requestDelete(false, entry) },
      {
        label: t("dialog.delete.title"),
        danger: true,
        onClick: () => requestDelete(true, entry),
      },
      { label: "", separator: true, onClick: () => undefined },
      { label: t("properties.title"), onClick: () => setProperties(entry) },
      { label: "", separator: true, onClick: () => undefined },
      { label: t("ctx.ai_analyze"), onClick: analyze },
    );
    return items;
  };

  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      const typing =
        !!target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable);

      if (typing) {
        // Global shortcuts must keep working after the search box (or any
        // input) is focused; only text-editing keys are left to the field.
        const mod = event.ctrlKey || event.metaKey;
        const key = event.key.toLowerCase();
        if (event.key === "Escape") {
          setQuery("");
          target?.blur();
        } else if (event.key === "F5") {
          event.preventDefault();
          target?.blur();
          void runScan(current?.path ?? path);
        } else if (mod && !event.shiftKey && key === "f") {
          event.preventDefault();
          searchRef.current?.focus();
        } else if (mod && key === "o") {
          event.preventDefault();
          target?.blur();
          void browse();
        }
        return;
      }

      if (event.key === "F5") {
        event.preventDefault();
        void runScan(current?.path ?? path);
      } else if (event.key === "Backspace") {
        event.preventDefault();
        const parent = current ? pathSegments(current.path).slice(0, -1).pop() : null;
        if (parent) void navigate(parent.path);
      } else if (event.key === "Delete") {
        event.preventDefault();
        requestDelete(event.shiftKey);
      } else if (event.key === "Enter" && selected.size === 1) {
        const only = activeEntries.find((entry) => selected.has(entry.path));
        if (only) activate(only);
      } else if ((event.ctrlKey || event.metaKey) && !event.shiftKey && event.key.toLowerCase() === "f") {
        event.preventDefault();
        searchRef.current?.focus();
      } else if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "o") {
        event.preventDefault();
        void browse();
      } else if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "a") {
        event.preventDefault();
        void selectAll();
      } else if (event.key === "Escape") {
        setQuery("");
        setSelected(new Set());
        selectionAnchor.current = null;
      }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [activeEntries, browse, current, path, requestDelete, runScan, selected, activate, navigate, selectAll]);


  const confirmBody = confirm
    ? t(confirm.permanent ? "dialog.delete.body" : "dialog.recycle.body", {
        n: confirm.paths.length,
        names: confirm.names.slice(0, 5).join("\n"),
        more:
          confirm.names.length > 5
            ? t("dialog.recycle.more", { n: confirm.names.length - 5 })
            : "",
      })
    : "";

  const activeVolume =
    volumes.find((volume) =>
      path.toUpperCase().startsWith(`${volume.letter.toUpperCase()}:`),
    ) ?? null;
  const diskUsed = activeVolume
    ? Math.max(0, activeVolume.totalBytes - activeVolume.freeBytes)
    : 0;

  return (
    <div className="scan-page">
      <PageHeader
        title={t("nav.scan")}
        description={t("page.scan.subtitle")}
        actions={
          <>
            {activeVolume && (
              <span className="ov-last-scan">
                {t("page.scan.disk_summary", {
                  total: formatSize(activeVolume.totalBytes),
                  used: formatSize(diskUsed),
                  percent:
                    activeVolume.totalBytes > 0
                      ? Math.round((diskUsed / activeVolume.totalBytes) * 100)
                      : 0,
                  free: formatSize(activeVolume.freeBytes),
                })}
              </span>
            )}
            {summary && (
              <span className="ov-last-scan">
                {t("page.scan.summary", {
                  files: formatCount(summary.files),
                  folders: formatCount(summary.folders),
                })}
              </span>
            )}
          </>
        }
      />
      <div className="scan-toolbar">
        <div className="scan-drives">
          {volumes.map((volume) => {
            const active = path.toUpperCase().startsWith(`${volume.letter.toUpperCase()}:`);
            return (
              <button
                key={volume.letter}
                className={`drive-chip ${active ? "active" : ""}`}
                title={volume.label || `${volume.letter}:`}
                onClick={() => void switchVolume(volume.letter)}
              >
                <IconDrive size={13} />
                {volume.letter}:
              </button>
            );
          })}
        </div>
        <input
          className="path-input"
          value={path}
          spellCheck={false}
          onChange={(event) => setPath(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") void runScan(path);
          }}
        />
        <button className="btn" onClick={() => void browse()}>
          {t("button.browse")}
        </button>
        {scanning ? (
          <button
            className="btn"
            disabled={cancelling}
            onClick={() => {
              setCancelling(true);
              void cancelScan();
            }}
          >
            {t("button.cancel")}
          </button>
        ) : (
          <button className="btn primary" onClick={() => void runScan(path)}>
            {t("button.scan")}
          </button>
        )}
        <label className="check scan-quick" title={t("tooltip.skip_heavy")}>
          <input
            type="checkbox"
            checked={skipHeavy}
            disabled={scanning}
            onChange={(event) =>
              update({ scan: { ...settings!.scan, skipHeavyDirs: event.target.checked } })
            }
          />
          {t("button.skip_heavy")}
        </label>
        <button className="btn" disabled={!summary} onClick={() => void release()}>
          {t("button.release")}
        </button>
        {summary && summary.engine !== "mft" && (
          <span className="scan-engine" title={t("scan.engine_tip")}>
            {t("scan.engine_walk")}
          </span>
        )}
      </div>

      <Breadcrumb path={current?.path ?? path} onNavigate={(target) => void navigate(target)} />

      <div className="scan-body">
        <div className="table-pane">
          <div className="table-filter">
            <IconSearch size={14} />
            <input
              ref={searchRef}
              className="filter-input"
              value={query}
              placeholder={t("page.scan.filter_placeholder")}
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Escape") setQuery("");
              }}
            />
            {query && (
              <button className="filter-clear" onClick={() => setQuery("")}>
                ×
              </button>
            )}
          </div>
          <FileTable
            key={current?.path ?? "empty"}
            entries={sortedEntries}
            parentSize={parentSize}
            sortKey={sortKey}
            sortAsc={sortAsc}
            showPath={results !== null}
            emptyText={!current && !scanning ? t("scan.empty_hint") : undefined}
            selected={selected}
            onSort={onSort}
            onActivate={activate}
            onSelect={select}
            onContextMenu={openContextMenu}
            total={isDefaultSort && !results ? entriesTotal : undefined}
            onLoadMore={isDefaultSort && !results ? loadMore : undefined}
            resetKey={current?.path ?? ""}
          />
        </div>

        <div className="right-pane">
          <div className="pane-head">
            <span className="pane-title">{t("tab.treemap")}</span>
            <label className="check pane-head-toggle">
              <input
                type="checkbox"
                checked={showFiles}
                onChange={(event) =>
                  update({ scan: { ...settings!.scan, showFiles: event.target.checked } })
                }
              />
              {t("settings.scan.show_files")}
            </label>
          </div>
          <div className="treemap-pane">
            <Treemap
              node={treemap}
              onActivate={activate}
              hiddenTypes={hiddenTypes}
              onContextMenu={treeContextMenu}
              selected={selected}
              onSelectPaths={selectPaths}
              filesHidden={filesHidden}
              onShowFiles={showFilesAll}
            />
            <LegendBar
              hiddenTypes={hiddenTypes}
              onToggle={(key) =>
                setHiddenTypes((previous) => {
                  const next = new Set(previous);
                  if (next.has(key)) next.delete(key);
                  else next.add(key);
                  return next;
                })
              }
            />
          </div>
        </div>
      </div>

      <StatusBar
        scanning={scanning}
        cancelling={cancelling}
        error={error}
        notice={notice}
        selectedCount={selected.size}
        selectedSize={selectedSize}
        elapsedMs={summary?.elapsedMs ?? null}
      />

      <Fade show={Boolean(menu)}>
        {menu && (
          <ContextMenu
            x={menu.x}
            y={menu.y}
            items={menuItems(menu.entry)}
            onClose={() => setMenu(null)}
          />
        )}
      </Fade>

      <Fade show={Boolean(treeMenu)}>
        {treeMenu && (
          <ContextMenu
            x={treeMenu.x}
            y={treeMenu.y}
            items={menuItems(treeMenu.entry)}
            onClose={() => setTreeMenu(null)}
          />
        )}
      </Fade>

      <Fade show={Boolean(properties)}>
        {properties && (
          <PropertiesDialog
            entry={properties}
            parentSize={parentSize}
            onClose={() => setProperties(null)}
          />
        )}
      </Fade>


      <Fade show={Boolean(moveTarget)}>
        {moveTarget && (
          <MovePathDialog
            open
            sources={moveTarget}
            onClose={() => setMoveTarget(null)}
            onDone={() => {
              setMoveTarget(null);
              if (current) void navigate(current.path);
            }}
          />
        )}
      </Fade>

      <AiDialog
        key={aiSession.key}
        open={aiSession.open}
        subject={aiSession.subject}
        initialPrompt={aiSession.prompt}
        onClose={() => setAiSession((previous) => ({ ...previous, open: false }))}
        onConfigure={() => {
          setAiSession((previous) => ({ ...previous, open: false }));
          window.dispatchEvent(new CustomEvent("ncduwin:open-ai-settings"));
        }}
      />

      <Fade show={Boolean(confirm)}>
        {confirm && (
          <Modal
            title={t(confirm.permanent ? "dialog.delete.title" : "dialog.recycle.title")}
            width={520}
            onClose={() => setConfirm(null)}
            footer={
              <>
                <button className="btn" onClick={() => setConfirm(null)}>
                  {t("button.cancel")}
                </button>
                {!confirm.permanent && (
                  <button
                    className="btn danger-outline"
                    onClick={() => void performDelete(confirm.paths, true)}
                  >
                    {t("dialog.delete.title")}
                  </button>
                )}
                <button
                  className={`btn ${confirm.permanent ? "danger" : "primary"}`}
                  onClick={() => void performDelete(confirm.paths, confirm.permanent)}
                >
                  {t(confirm.permanent ? "dialog.delete.title" : "dialog.recycle.title")}
                </button>
              </>
            }
          >
            <p className="dialog-text">{confirmBody}</p>
          </Modal>
        )}
      </Fade>

      <Fade show={Boolean(fallback)}>
        {fallback && (
          <Modal
            title={t("dialog.recycle.fallback_title")}
            width={560}
            onClose={() => setFallback(null)}
            footer={
              <>
                <button className="btn" onClick={() => setFallback(null)}>
                  {t("button.cancel")}
                </button>
                <button
                  className="btn danger"
                  onClick={() => void performDelete(fallback.paths, true)}
                >
                  {t("dialog.delete.title")}
                </button>
              </>
            }
          >
            <p className="dialog-text">
              {t("dialog.recycle.fallback_body", { lines: fallback.lines.join("\n") })}
            </p>
          </Modal>
        )}
      </Fade>
      <Fade show={Boolean(lockPrompt)}>
        {lockPrompt && (
          <LockerDialog
            title={t("op_guard.title")}
            intro={t("op_guard.intro")}
            procs={lockPrompt.procs}
            onCancel={() => setLockPrompt(null)}
            onCloseAndContinue={() => void retryLockedDelete()}
          />
        )}
      </Fade>
    </div>
  );
}
