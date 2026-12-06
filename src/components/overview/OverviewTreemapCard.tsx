import { useEffect, useRef, useState } from "react";
import { useI18n } from "../../context/I18nContext";
import { formatSize } from "../../lib/format";
import type { DirectorySummary, OverviewTreemapResponse } from "../../types/overview";
import { percentText } from "./shared";

interface Props {
  volume: string;
  path: string | null;
  data: OverviewTreemapResponse | null;
  loading: boolean;
  error: boolean;
  includeFiles: boolean;
  onToggleFiles: () => void;
  onDrill: (path: string | null) => void;
}

const FALLBACK_WIDTH = 1000;
const FALLBACK_HEIGHT = 380;

// The overview disk distribution blends the advanced accent with the shared
// file-type palette, so both kinds of colour overrides reach this chart.
const PALETTE = [
  "var(--primary)",
  "var(--accent)",
  "var(--type-doc)",
  "var(--type-video)",
  "var(--type-archive)",
  "var(--type-image)",
  "var(--type-code)",
  "var(--type-data)",
  "var(--type-audio)",
  "var(--type-exec)",
  "var(--type-dir)",
  "var(--type-other)",
];

interface Cell {
  x: number;
  y: number;
  w: number;
  h: number;
  index: number;
}

interface Weighted {
  area: number;
  index: number;
}

function worstRatio(row: Weighted[], area: number, shortest: number): number {
  let max = 0;
  let min = Number.POSITIVE_INFINITY;
  for (const item of row) {
    if (item.area > max) max = item.area;
    if (item.area < min) min = item.area;
  }
  if (area <= 0 || min <= 0) return Number.POSITIVE_INFINITY;
  return Math.max((shortest * shortest * max) / (area * area), (area * area) / (shortest * shortest * min));
}

/** Squarified treemap layout, clipped to the given rectangle. */
function squarify(items: Weighted[], width: number, height: number): Cell[] {
  const total = items.reduce((sum, item) => sum + item.area, 0);
  if (total <= 0 || width <= 0 || height <= 0) return [];
  const scale = (width * height) / total;
  const weighted = items
    .map((item) => ({ area: item.area * scale, index: item.index }))
    .filter((item) => item.area > 0);

  const cells: Cell[] = [];
  let x = 0;
  let y = 0;
  let w = width;
  let h = height;
  let cursor = 0;

  while (cursor < weighted.length) {
    const shortest = Math.min(w, h);
    let row = [weighted[cursor]];
    let rowArea = weighted[cursor].area;
    let best = worstRatio(row, rowArea, shortest);
    let next = cursor + 1;
    while (next < weighted.length) {
      const candidate = row.concat(weighted[next]);
      const candidateArea = rowArea + weighted[next].area;
      const ratio = worstRatio(candidate, candidateArea, shortest);
      if (ratio > best) break;
      row = candidate;
      rowArea = candidateArea;
      best = ratio;
      next += 1;
    }

    if (w >= h) {
      const stripWidth = rowArea / h;
      let offset = y;
      for (const item of row) {
        const cellHeight = item.area / stripWidth;
        cells.push({ x, y: offset, w: stripWidth, h: cellHeight, index: item.index });
        offset += cellHeight;
      }
      x += stripWidth;
      w -= stripWidth;
    } else {
      const stripHeight = rowArea / w;
      let offset = x;
      for (const item of row) {
        const cellWidth = item.area / stripHeight;
        cells.push({ x: offset, y, w: cellWidth, h: stripHeight, index: item.index });
        offset += cellWidth;
      }
      y += stripHeight;
      h -= stripHeight;
    }
    cursor = next;
  }

  return cells;
}

function buildCrumbs(volume: string, path: string | null): { label: string; path: string | null }[] {
  const root = `${volume}:\\`;
  const crumbs: { label: string; path: string | null }[] = [{ label: root, path: null }];
  if (!path) return crumbs;
  const normalized = path.replace(/\//g, "\\");
  const rest = normalized.startsWith(root) ? normalized.slice(root.length) : normalized;
  const parts = rest.split("\\").filter(Boolean);
  let acc = root;
  for (const part of parts) {
    acc += `${part}\\`;
    crumbs.push({ label: part, path: acc.replace(/\\$/, "") });
  }
  return crumbs;
}

function truncate(text: string, width: number): string {
  const limit = Math.max(3, Math.floor(width / 8.5));
  return text.length > limit ? `${text.slice(0, limit - 1)}…` : text;
}

export default function OverviewTreemapCard({
  volume,
  path,
  data,
  loading,
  error,
  includeFiles,
  onToggleFiles,
  onDrill,
}: Props) {
  const { t } = useI18n();
  const wrapRef = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ width: FALLBACK_WIDTH, height: FALLBACK_HEIGHT });

  // Size the layout to the actual card so the treemap fills the workbench
  // without scaling text or introducing page scrollbars.
  useEffect(() => {
    const node = wrapRef.current;
    if (!node) return;
    const update = () => {
      const rect = node.getBoundingClientRect();
      const width = Math.max(320, Math.round(rect.width));
      // A low floor keeps the viewBox close to the real card height, so the
      // squarified layout fills the width instead of letterboxing inside it.
      const height = Math.max(80, Math.round(rect.height));
      setSize((previous) =>
        previous.width === width && previous.height === height ? previous : { width, height },
      );
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  const children = data?.children ?? [];
  const otherBytes = data?.otherBytes ?? 0;

  const entries: { child: DirectorySummary | null; index: number; value: number }[] = children.map(
    (child, index) => ({ child, index, value: child.sizeBytes }),
  );
  if (otherBytes > 0) entries.push({ child: null, index: -1, value: otherBytes });
  const visible = entries.filter((entry) => entry.value > 0);
  const cells = squarify(
    visible.map((entry) => ({ area: entry.value, index: entry.index })),
    size.width,
    size.height,
  );

  const crumbs = buildCrumbs(volume, path);
  const empty = !loading && (error || !data || visible.length === 0);

  return (
    <section className={`ov-card treemap-card ${loading && data ? "is-loading" : ""}`} aria-busy={loading}>
      <header className="ov-card-head">
        <div className="ov-card-titles">
          <h2>{t("overview.treemap.title")}</h2>
          <nav className="breadcrumb" aria-label={t("overview.treemap.title")}>
            {crumbs.map((crumb, index) => (
              <span key={`${crumb.label}-${index}`} className="crumb-item">
                {index > 0 && <span className="crumb-sep" aria-hidden>/</span>}
                <button
                  className={index === crumbs.length - 1 ? "crumb current" : "crumb"}
                  onClick={() => onDrill(crumb.path)}
                  disabled={index === crumbs.length - 1}
                >
                  {crumb.label}
                </button>
              </span>
            ))}
          </nav>
        </div>
        <div className="ov-card-actions">
          <button
            className={`ov-toggle ${includeFiles ? "on" : ""}`}
            aria-pressed={includeFiles}
            onClick={onToggleFiles}
          >
            <span className="ov-toggle-track" aria-hidden>
              <span className="ov-toggle-thumb" />
            </span>
            {t("overview.treemap.include_files")}
          </button>
        </div>
      </header>

      <div className="treemap-wrap" ref={wrapRef}>
      {loading && !data ? (
        <div className="ov-skeleton treemap-skeleton" />
      ) : empty ? (
        <div className="ov-empty">
          <span>{t("overview.treemap.empty")}</span>
        </div>
      ) : (
        <svg
          className="treemap"
          viewBox={`0 0 ${size.width} ${size.height}`}
          role="group"
          aria-label={t("overview.treemap.title")}
        >
          {cells.map((cell) => {
            const entry = visible.find((candidate) => candidate.index === cell.index);
            if (!entry) return null;
            const isOther = entry.index === -1;
            const name = isOther ? t("overview.treemap.other") : entry.child?.name ?? "";
            const percent = data && data.root.sizeBytes > 0 ? (entry.value / data.root.sizeBytes) * 100 : 0;
            const fill = isOther ? "var(--type-other)" : PALETTE[Math.abs(entry.index) % PALETTE.length];
            const clickable = !isOther && entry.child?.kind === "directory";
            return (
              <g
                key={`${cell.index}-${cell.x}-${cell.y}`}
                className={`tm-cell ${clickable ? "clickable" : ""}`}
                onClick={() => {
                  if (isOther) return;
                  if (clickable && entry.child) onDrill(entry.child.path);
                }}
                role={clickable ? "button" : undefined}
                tabIndex={clickable ? 0 : undefined}
                onKeyDown={(event) => {
                  if (clickable && entry.child && (event.key === "Enter" || event.key === " ")) {
                    event.preventDefault();
                    onDrill(entry.child.path);
                  }
                }}
              >
                <rect x={cell.x} y={cell.y} width={cell.w} height={cell.h} rx={6} style={{ fill }} fillOpacity={0.9} stroke="var(--surface)" strokeWidth={2} />
                {cell.w > 74 && cell.h > 30 && (
                  <text x={cell.x + 12} y={cell.y + 22} className="tm-name">
                    {truncate(name, cell.w)}
                  </text>
                )}
                {cell.w > 74 && cell.h > 50 && (
                  <text x={cell.x + 12} y={cell.y + 40} className="tm-meta">
                    {formatSize(entry.value)} · {percentText(percent)}
                  </text>
                )}
              </g>
            );
          })}
        </svg>
      )}
      </div>
    </section>
  );
}
