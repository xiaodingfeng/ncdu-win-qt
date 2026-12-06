import { useI18n } from "../../context/I18nContext";
import PageHeader from "../PageHeader";
import PathSyncDialog from "../PathSyncDialog";

export default function MigratePage() {
  const { t } = useI18n();

  return (
    <div className="ws-page ws-page-fill">
      <PageHeader title={t("nav.migrate")} description={t("nav.migrate.desc")} />
      <div className="ws-card ws-card-fill ws-migrate-card">
        {/* Keep the panel mounted so the selected tab and scan results survive
            page switches; memory pressure is handled by the app shell. */}
        <PathSyncDialog open embedded onClose={() => undefined} />
      </div>
    </div>
  );
}
