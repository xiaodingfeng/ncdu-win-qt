import type { ReactNode } from "react";

interface Props {
  title: string;
  description?: string;
  actions?: ReactNode;
}

/** Shared page title block used by every feature page. */
export default function PageHeader({ title, description, actions }: Props) {
  return (
    <header className="ws-head">
      <div className="ws-head-titles">
        <h1>{title}</h1>
        {description && <span className="ws-head-desc">{description}</span>}
      </div>
      {actions && <div className="ws-head-actions">{actions}</div>}
    </header>
  );
}
