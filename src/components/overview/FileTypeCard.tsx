import { useState } from "react";
import { useI18n } from "../../context/I18nContext";
import { formatSize } from "../../lib/format";
import type { FileTypeCategory, FileTypeStatsResponse } from "../../types/overview";
import { CATEGORY_COLOR, categoryLabelKey } from "./shared";

interface Props {
  data: FileTypeStatsResponse | null;
  loading: boolean;
  error: boolean;
  onSelectCategory: (category: FileTypeCategory) => void;
}

const RADIUS = 54;
const CIRCUMFERENCE = 2 * Math.PI * RADIUS;

export default function FileTypeCard({ data, loading, error, onSelectCategory }: Props) {
  const { t } = useI18n();
  const categories = (data?.categories ?? []).filter((category) => category.bytes > 0);
  const sorted = [...categories].sort((a, b) => b.percent - a.percent);
  const total = (data?.categories ?? []).reduce((sum, category) => sum + category.bytes, 0);
  const empty = !loading && (error || !data || total === 0);
  const showSkeleton = loading && !data;
  const [hover, setHover] = useState<string | null>(null);

  let offset = 0;

  return (
    <section
      className={`ov-card filetype-card ov-filetype-band ${loading && data ? "is-loading" : ""}`}
      aria-busy={loading}
    >
      <header className="ov-card-head">
        <h2>{t("overview.file_types.title")}</h2>
      </header>

      {showSkeleton ? (
        <div className="ov-skeleton chart-skeleton" />
      ) : empty ? (
        <div className="ov-empty small">
          <span>{t("overview.file_types.empty")}</span>
        </div>
      ) : (
        <>
          <div className="filetype-body">
            <div className="donut-wrap">
              <svg viewBox="0 0 150 150" className="donut" role="img" aria-label={t("overview.file_types.title")}>
                <circle cx="75" cy="75" r={RADIUS} className="donut-track" />
                {categories.map((category) => {
                  // Derive lengths from bytes (not the rounded percent) so the
                  // segments tile the full circle without seams. The small
                  // overlap hides antialiasing hairlines at each junction.
                  const length = (category.bytes / total) * CIRCUMFERENCE;
                  const draw = Math.min(CIRCUMFERENCE, length + 0.6);
                  const dash = `${draw} ${CIRCUMFERENCE - draw}`;
                  const dashOffset = -offset;
                  offset += length;
                  const label = t(categoryLabelKey(category.category));
                  const dimmed = hover !== null && hover !== category.category;
                  return (
                    <circle
                      key={category.category}
                      cx="75"
                      cy="75"
                      r={RADIUS}
                      className="donut-seg clickable"
                      style={{ stroke: CATEGORY_COLOR[category.category] }}
                      strokeDasharray={dash}
                      strokeDashoffset={dashOffset}
                      opacity={dimmed ? 0.45 : 1}
                      role="button"
                      tabIndex={0}
                      aria-label={label}
                      onMouseEnter={() => setHover(category.category)}
                      onMouseLeave={() => setHover(null)}
                      onClick={() => onSelectCategory(category.category)}
                      onKeyDown={(event) => {
                        if (event.key === "Enter" || event.key === " ") {
                          event.preventDefault();
                          onSelectCategory(category.category);
                        }
                      }}
                    >
                      <title>{label}</title>
                    </circle>
                  );
                })}
              </svg>
              <div className="donut-center">
                <strong>{formatSize(total)}</strong>
                <span>{t("overview.file_types.total")}</span>
              </div>
            </div>

            <ul className="filetype-legend">
              {sorted.map((category) => (
                <li key={category.category}>
                  <button
                    className="legend-row"
                    onClick={() => onSelectCategory(category.category)}
                    title={t(categoryLabelKey(category.category))}
                  >
                    <span className="legend-dot" style={{ background: CATEGORY_COLOR[category.category] }} />
                    <span className="legend-name">{t(categoryLabelKey(category.category))}</span>
                    <span className="legend-size">{formatSize(category.bytes)}</span>
                    <span className="legend-percent">{category.percent.toFixed(1)}%</span>
                  </button>
                </li>
              ))}
            </ul>
          </div>

          <p className="ov-note">{t("overview.file_types.coverage")}</p>

          {data && !data.coverage.complete && (
            <p className="ov-note warn">{t("overview.file_types.truncated")}</p>
          )}
        </>
      )}
    </section>
  );
}
