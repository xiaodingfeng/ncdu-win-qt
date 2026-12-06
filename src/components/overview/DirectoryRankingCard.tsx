import { useI18n } from "../../context/I18nContext";
import { formatSize } from "../../lib/format";
import type { DirectoryTopResponse } from "../../types/overview";
import { percentText } from "./shared";

interface Props {
  data: DirectoryTopResponse | null;
  loading: boolean;
  error: boolean;
  onDrill: (path: string) => void;
}

export default function DirectoryRankingCard({ data, loading, error, onDrill }: Props) {
  const { t } = useI18n();
  const items = data?.items ?? [];
  const empty = !loading && (error || !data || items.length === 0);

  return (
    <section className={`ov-card ranking-card ${loading && data ? "is-loading" : ""}`} aria-busy={loading}>
      <header className="ov-card-head">
        <h2>{t("overview.ranking.title")}</h2>
      </header>

      {loading && !data ? (
        <div className="ranking-skeleton">
          {Array.from({ length: 5 }).map((_, index) => (
            <div key={index} className="ov-skeleton row-skeleton" />
          ))}
        </div>
      ) : empty ? (
        <div className="ov-empty small">
          <span>{t("overview.ranking.empty")}</span>
        </div>
      ) : (
        <ol className="ranking-list">
          {items.map((item, index) => (
            <li key={item.path}>
              <button
                className="ranking-row"
                onClick={() => onDrill(item.path)}
                title={item.path}
              >
                <span className={`rank-index ${index < 3 ? "top" : ""}`}>{index + 1}</span>
                <span className="rank-main">
                  <span className="rank-name">{item.name}</span>
                  <span className="rank-bar">
                    <span style={{ width: percentText(item.percentOfParent) }} />
                  </span>
                </span>
                <span className="rank-size">{formatSize(item.sizeBytes)}</span>
                <span className="rank-percent">{percentText(item.percentOfParent)}</span>
              </button>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
