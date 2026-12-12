import { memo, useEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent } from "react";
import { useI18n } from "../context/I18nContext";
import { formatSize } from "../lib/format";
import { typeKey, typeVar } from "../lib/fileType";
import { BAND_GAP, SWATCH, SWATCH_GAP, bandColumns, layoutTreemap } from "../lib/treemap";
import type { NodeEntry, TreemapNode } from "../types/scan";

const asEntry = (node: TreemapNode): NodeEntry => ({
  path: node.path,
  name: node.name,
  kind: node.kind,
  size: node.size,
  fileCount: 0,
  dirCount: 0,
  isHidden: false,
  skipped: false,
  error: null,
});

interface TreemapProps {
  node: TreemapNode | null;
  onActivate: (entry: NodeEntry) => void;
  onContextMenu?: (entry: NodeEntry, event: ReactMouseEvent) => void;
  hiddenTypes?: Set<string>;
  /** Paths currently selected, so tiles can be highlighted. */
  selected?: Set<string>;
  /** Ctrl+click toggles a tile, Shift+click selects the visible range. */
  onSelectPaths?: (paths: string[], additive: boolean) => void;
  /** True when the current folder holds files but the treemap is hiding them. */
  filesHidden?: boolean;
  onShowFiles?: () => void;
}

function Treemap({
  node,
  onActivate,
  onContextMenu,
  hiddenTypes,
  selected,
  onSelectPaths,
  filesHidden = false,
  onShowFiles,
}: TreemapProps) {
  const { t } = useI18n();
  const containerRef = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ width: 480, height: 360 });
  // Last tile involved in a selection, used as the anchor for Shift ranges.
  const anchorRef = useRef<string | null>(null);

  useEffect(() => {
    const element = containerRef.current;
    if (!element) return;
    const observer = new ResizeObserver((entries) => {
      const box = entries[0]?.contentRect;
      if (box) setSize({ width: box.width, height: box.height });
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const chart = useMemo(() => {
    if (!node) return null;
    const visible = node.children
      .filter((child) => {
        const key = typeKey(asEntry(child));
        return !hiddenTypes || !hiddenTypes.has(key);
      })
      .sort((a, b) => b.size - a.size);
    return {
      visible,
      layout: layoutTreemap(
        visible.map((child) => Math.max(child.size, 1)),
        size.width,
        size.height,
      ),
    };
  }, [node, size, hiddenTypes]);

  const visible = chart?.visible ?? [];
  const tiles = chart?.layout.tiles ?? [];
  const small = chart?.layout.small ?? [];
  const overflow = chart?.layout.overflow ?? 0;
  const mainHeight = chart?.layout.mainHeight ?? size.height;
  const columns = bandColumns(size.width);

  const activate = (child: TreemapNode) => {
    if (child.path) onActivate(asEntry(child));
  };

  const click = (child: TreemapNode, event: ReactMouseEvent) => {
    if (!child.path) return;
    if (event.ctrlKey || event.metaKey) {
      anchorRef.current = child.path;
      onSelectPaths?.([child.path], true);
      return;
    }
    if (event.shiftKey && anchorRef.current && onSelectPaths) {
      const order = visible.filter((item) => item.path).map((item) => item.path);
      const from = order.indexOf(anchorRef.current);
      const to = order.indexOf(child.path);
      if (from >= 0 && to >= 0) {
        const [start, end] = from < to ? [from, to] : [to, from];
        onSelectPaths(order.slice(start, end + 1), false);
        return;
      }
    }
    anchorRef.current = child.path;
    activate(child);
  };

  return (
    <div className="treemap" ref={containerRef}>
      {tiles.length === 0 && small.length === 0 && !filesHidden ? (
        <div className="treemap-empty">{t("treemap.empty")}</div>
      ) : (
        <>
          {(tiles.length > 0 || small.length > 0) && (
            <svg width={size.width} height={size.height}>
              {tiles.map((tile) => {
                const child = visible[tile.index];
                if (!child) return null;
                const entry = asEntry(child);
                const color = `var(${typeVar(entry)})`;
                const label = tile.w > 56 && tile.h > 24;
                const subLabel = tile.w > 70 && tile.h > 40;
                return (
                  <g
                    key={`cell-${tile.index}`}
                    className={`treemap-cell ${selected?.has(entry.path) ? "selected" : ""}`}
                    onClick={(event) => click(child, event)}
                    onContextMenu={(event) => {
                      if (!child.path || !onContextMenu) return;
                      event.preventDefault();
                      onContextMenu(entry, event);
                    }}
                  >
                    <title>{`${child.name}\n${formatSize(child.size)}`}</title>
                    <rect
                      x={tile.x + 0.5}
                      y={tile.y + 0.5}
                      width={Math.max(0, tile.w - 1)}
                      height={Math.max(0, tile.h - 1)}
                      rx={3}
                      style={{ fill: color }}
                      fillOpacity={0.88}
                    />
                    {label && (
                      <text x={tile.x + 6} y={tile.y + 16} className="treemap-label">
                        {child.name.length > Math.floor(tile.w / 7)
                          ? `${child.name.slice(0, Math.max(1, Math.floor(tile.w / 7) - 1))}…`
                          : child.name}
                      </text>
                    )}
                    {subLabel && (
                      <text x={tile.x + 6} y={tile.y + 30} className="treemap-size">
                        {formatSize(child.size)}
                      </text>
                    )}
                  </g>
                );
              })}

              {small.map((index, slot) => {
                const child = visible[index];
                if (!child) return null;
                const entry = asEntry(child);
                const column = slot % columns;
                const row = Math.floor(slot / columns);
                return (
                  <g
                    key={`mini-${index}`}
                    className={`treemap-cell ${selected?.has(entry.path) ? "selected" : ""}`}
                    onClick={(event) => click(child, event)}
                    onContextMenu={(event) => {
                      if (!child.path || !onContextMenu) return;
                      event.preventDefault();
                      onContextMenu(entry, event);
                    }}
                  >
                    <title>{`${child.name}\n${formatSize(child.size)}`}</title>
                    <rect
                      x={column * (SWATCH + SWATCH_GAP)}
                      y={mainHeight + BAND_GAP + row * (SWATCH + SWATCH_GAP)}
                      width={SWATCH}
                      height={SWATCH}
                      rx={1.5}
                      style={{ fill: `var(${typeVar(entry)})` }}
                      fillOpacity={0.88}
                    />
                  </g>
                );
              })}

              {overflow > 0 && (
                <text
                  x={(small.length % columns) * (SWATCH + SWATCH_GAP)}
                  y={
                    mainHeight +
                    BAND_GAP +
                    Math.floor(small.length / columns) * (SWATCH + SWATCH_GAP) +
                    SWATCH -
                    1
                  }
                  className="treemap-more"
                >
                  +{overflow}
                </text>
              )}
            </svg>
          )}
          {tiles.length === 0 && small.length === 0 && filesHidden && (
            <div className="treemap-hint">
              <span>{t("treemap.files_hidden_hint")}</span>
              {onShowFiles && (
                <button className="btn small" onClick={onShowFiles}>
                  {t("menu.view.show_files")}
                </button>
              )}
            </div>
          )}
        </>
      )}
    </div>
  );
}

export default memo(Treemap);
