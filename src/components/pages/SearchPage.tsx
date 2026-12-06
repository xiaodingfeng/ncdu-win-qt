import { useI18n } from "../../context/I18nContext";
import PageHeader from "../PageHeader";
import GlobalSearch from "../GlobalSearch";

interface Props {
  active: boolean;
}

export default function SearchPage({ active }: Props) {
  const { t } = useI18n();

  return (
    <div className="ws-page ws-page-fill ws-search-page">
      <PageHeader title={t("nav.search")} description={t("page.search.subtitle")} />
      <div className="ws-card ws-card-fill ws-search-card">
        <GlobalSearch embedded active={active} />
      </div>
    </div>
  );
}
