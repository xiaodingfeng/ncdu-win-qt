import { useI18n } from "../../context/I18nContext";
import PageHeader from "../PageHeader";
import SystemOptPanel from "../SystemOptPanel";

export default function SysoptPage() {
  const { t } = useI18n();

  return (
    <div className="ws-page">
      <PageHeader title={t("nav.sysopt")} description={t("page.sysopt.subtitle")} />
      <div className="ws-card ws-panel-card">
        <SystemOptPanel embedded />
      </div>
    </div>
  );
}
