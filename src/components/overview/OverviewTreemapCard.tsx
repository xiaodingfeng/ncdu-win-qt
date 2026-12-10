import { useEffect, useRef, useState } from "react";
import { useI18n } from "../../context/I18nContext";
import { formatSize } from "../../lib/format";
import { BAND_GAP, SWATCH, SWATCH_GAP, bandColumns, layoutTreemap } from "../../lib/treemap";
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

interface Entry {
  child: DirectorySummary | null;
  index: number;
  value: number;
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
      // Use the exact box size so one SVG unit equals one CSS pixel. Any floor
      // here makes the viewBox larger than the card and the chart letterboxes
      // (stretches unevenly) when the window gets small.
      const width = Math.max(1, Math.round(rect.width));
      const height = Math.max(1, Math.round(rect.height));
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

  const entries: Entry[] = children.map((child, index) => ({ child, index, value: child.sizeBytes }));
  if (otherBytes > 0) entries.push({ child: null, index: -1, value: otherBytes });
  const visible = entries.filter((entry) => entry.value > 0);
  const layout = layoutTreemap(
    visible.map((entry) => entry.value),
    size.width,
    size.height,
  );
  const columns = bandColumns(size.width);
  const percentOf = (value: number) =>
    data && data.root.sizeBytes > 0 ? (value / data.root.sizeBytes) * 100 : 0;

  const describe = (entry: Entry) => {
    const isOther = entry.index === -1;
    return {
      isOther,
      name: isOther ? t("overview.treemap.other") : entry.child?.name ?? "",
      percent: percentOf(entry.value),
      fill: isOther ? "var(--type-other)" : PALETTE[Math.abs(entry.index) % PALETTE.length],
      clickable: !isOther && entry.child?.kind === "directory",
    };
  };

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
          {layout.tiles.map((cell) => {
            const entry = visible[cell.index];
            if (!entry) return null;
            const { isOther, name, percent, fill, clickable } = describe(entry);
            return (
              <g
                key={`cell-${cell.index}`}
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
                <title>{`${name}\n${formatSize(entry.value)} · ${percentText(percent)}`}</title>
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

          {layout.small.map((index, slot) => {
            const entry = visible[index];
            if (!entry) return null;
            const { name, percent, fill, clickable } = describe(entry);
            const column = slot % columns;
            const row = Math.floor(slot / columns);
            return (
              <g
                key={`mini-${index}`}
                className={`tm-cell ${clickable ? "clickable" : ""}`}
                onClick={() => {
                  if (!clickable || !entry.child) return;
                  onDrill(entry.child.path);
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
                <title>{`${name}\n${formatSize(entry.value)} · ${percentText(percent)}`}</title>
                <rect
                  x={column * (SWATCH + SWATCH_GAP)}
                  y={layout.mainHeight + BAND_GAP + row * (SWATCH + SWATCH_GAP)}
                  width={SWATCH}
                  height={SWATCH}
                  rx={1.5}
                  style={{ fill }}
                  fillOpacity={0.9}
                  stroke="var(--surface)"
                  strokeWidth={1}
                />
              </g>
            );
          })}

          {layout.overflow > 0 && (
            <text
              x={(layout.small.length % columns) * (SWATCH + SWATCH_GAP)}
              y={
                layout.mainHeight +
                BAND_GAP +
                Math.floor(layout.small.length / columns) * (SWATCH + SWATCH_GAP) +
                SWATCH -
                1
              }
              className="treemap-more"
            >
              +{layout.overflow}
            </text>
          )}
        </svg>
      )}
      </div>
    </section>
  );
}
