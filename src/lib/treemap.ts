/**
 * Shared treemap layout used by the overview chart and the space scan chart.
 *
 * A plain proportional treemap is unreadable when one entry dominates: every
 * other entry collapses into a sub-pixel sliver. This layout keeps the
 * proportional map for entries that can actually be seen and moves the rest
 * into a compact strip of uniform swatches at the bottom, so small files stay
 * visible, hoverable and clickable.
 */

export interface TreemapTile {
  /** Position in the values array passed to `layoutTreemap`. */
  index: number;
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface TreemapLayout {
  tiles: TreemapTile[];
  /** Indices (into the values array) shown as swatches under the map. */
  small: number[];
  /** Entries that did not fit the strip; render them as a "+N" marker. */
  overflow: number;
  bandHeight: number;
  mainHeight: number;
}

/** Below this the tile is a speck, so the entry moves to the strip. */
const MIN_TILE_AREA = 48;
const MAX_TILES = 300;
export const SWATCH = 7;
export const SWATCH_GAP = 2;
export const BAND_GAP = 6;
const BAND_ROWS = 2;
const OVERFLOW_SLOTS = 3;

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
  return Math.max(
    (shortest * shortest * max) / (area * area),
    (area * area) / (shortest * shortest * min),
  );
}

/** Squarified treemap (Bruls, Houtman, van Wijk), items sorted by area. */
function squarify(items: Weighted[], width: number, height: number): TreemapTile[] {
  const total = items.reduce((sum, item) => sum + item.area, 0);
  if (total <= 0 || width <= 0 || height <= 0) return [];
  const scale = (width * height) / total;
  const weighted = items
    .map((item) => ({ area: item.area * scale, index: item.index }))
    .filter((item) => item.area > 0);

  const tiles: TreemapTile[] = [];
  let x = 0;
  let y = 0;
  let w = width;
  let h = height;
  let cursor = 0;

  while (cursor < weighted.length && w > 0 && h > 0) {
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
        tiles.push({ x, y: offset, w: stripWidth, h: cellHeight, index: item.index });
        offset += cellHeight;
      }
      x += stripWidth;
      w -= stripWidth;
    } else {
      const stripHeight = rowArea / w;
      let offset = x;
      for (const item of row) {
        const cellWidth = item.area / stripHeight;
        tiles.push({ x: offset, y, w: cellWidth, h: stripHeight, index: item.index });
        offset += cellWidth;
      }
      y += stripHeight;
      h -= stripHeight;
    }
    cursor = next;
  }

  return tiles;
}

/** How many swatches fit on one row of the small-items strip. */
export function bandColumns(width: number): number {
  return Math.max(1, Math.floor((width + SWATCH_GAP) / (SWATCH + SWATCH_GAP)));
}

export function layoutTreemap(values: number[], width: number, height: number): TreemapLayout {
  const empty: TreemapLayout = {
    tiles: [],
    small: [],
    overflow: 0,
    bandHeight: 0,
    mainHeight: Math.max(0, height),
  };
  if (width <= 0 || height <= 0 || values.length === 0) return empty;

  const order = values
    .map((value, index) => ({ value: Math.max(value, 0), index }))
    .filter((item) => item.value > 0)
    .sort((a, b) => b.value - a.value);
  const total = order.reduce((sum, item) => sum + item.value, 0);
  if (total <= 0) return empty;

  const areaOf = (value: number) => (value / total) * width * height;
  const canBand = width >= 240 && height >= 160;

  // Keep every entry that still gets a perceivable tile; the sorted order
  // means the unreadable ones are always a suffix.
  let headCount = 0;
  while (
    headCount < order.length &&
    headCount < MAX_TILES &&
    areaOf(order[headCount].value) >= MIN_TILE_AREA
  ) {
    headCount += 1;
  }
  if (headCount === 0) headCount = Math.min(order.length, MAX_TILES);
  if (!canBand) headCount = Math.min(order.length, MAX_TILES);

  const rest = order.slice(headCount);
  let small = rest.map((item) => item.index);
  let overflow = 0;
  let bandHeight = 0;

  if (canBand && small.length > 0) {
    const columns = bandColumns(width);
    const rows = small.length > columns ? Math.min(BAND_ROWS, Math.ceil(small.length / columns)) : 1;
    const capacity = columns * rows;
    if (small.length > capacity) {
      const shown = Math.max(0, capacity - OVERFLOW_SLOTS);
      overflow = small.length - shown;
      small = small.slice(0, shown);
    }
    bandHeight = rows * SWATCH + (rows - 1) * SWATCH_GAP + BAND_GAP;
  }

  const mainHeight = Math.max(0, height - bandHeight);
  const head = order
    .slice(0, headCount)
    .map((item) => ({ area: item.value, index: item.index }));

  return {
    tiles: squarify(head, width, mainHeight),
    small,
    overflow,
    bandHeight,
    mainHeight,
  };
}
