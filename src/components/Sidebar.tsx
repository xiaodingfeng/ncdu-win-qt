import {
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactElement,
  type RefObject,
} from "react";
import { useI18n } from "../context/I18nContext";
import type { SkinId } from "../skins";

export type NavId = "overview" | "scan" | "snapshot" | "search" | "cleanup" | "migrate" | "sysopt";

interface Props {
  active: NavId;
  onSelect: (id: NavId) => void;
  collapsible?: boolean;
  skin: SkinId;
}

const base = (size: number) => ({
  width: size,
  height: size,
  viewBox: "0 0 24 24",
  fill: "none",
  stroke: "currentColor",
  strokeWidth: 1.8,
  strokeLinecap: "round" as const,
  strokeLinejoin: "round" as const,
  "aria-hidden": true,
});

function IconDashboard() {
  return (
    <svg {...base(18)}>
      <rect x="3.5" y="3.5" width="7" height="7" rx="2" />
      <rect x="13.5" y="3.5" width="7" height="7" rx="2" />
      <rect x="3.5" y="13.5" width="7" height="7" rx="2" />
      <rect x="13.5" y="13.5" width="7" height="7" rx="2" />
    </svg>
  );
}

function IconDonut() {
  return (
    <svg {...base(18)}>
      <circle cx="12" cy="12" r="7.8" />
      <circle cx="12" cy="12" r="3.2" />
    </svg>
  );
}

function IconHistory() {
  return (
    <svg {...base(18)}>
      <path d="M4 12a8 8 0 1 0 2.4-5.7" />
      <path d="M4 4.5V9h4.5" />
      <path d="M12 8v4l2.6 1.6" />
    </svg>
  );
}

function IconSearch() {
  return (
    <svg {...base(18)}>
      <circle cx="10.5" cy="10.5" r="6.5" />
      <path d="m20 20-4.8-4.8" />
      <path d="M8 10.5h5" />
    </svg>
  );
}

function IconSparkles() {
  return (
    <svg {...base(18)}>
      <path d="M11.5 3.5 13 8l4.5 1.5L13 11l-1.5 4.5L10 11 5.5 9.5 10 8z" />
      <path d="m18 14.5.7 1.8 1.8.7-1.8.7-.7 1.8-.7-1.8-1.8-.7 1.8-.7z" />
    </svg>
  );
}

function IconTransfer() {
  return (
    <svg {...base(18)}>
      <path d="M4 8h13" />
      <path d="m14 5 3 3-3 3" />
      <path d="M20 16H7" />
      <path d="m10 13-3 3 3 3" />
    </svg>
  );
}

function IconSliders() {
  return (
    <svg {...base(18)}>
      <path d="M4 7h9" />
      <circle cx="16.5" cy="7" r="2" />
      <path d="M4 12h3" />
      <circle cx="10.5" cy="12" r="2" />
      <path d="M13 12h7" />
      <path d="M4 17h7" />
      <circle cx="14.5" cy="17" r="2" />
      <path d="M17 17h3" />
    </svg>
  );
}

function IconChevron({ collapsed }: { collapsed: boolean }) {
  return (
    <svg {...base(16)}>
      <path d={collapsed ? "m6 17 5-5-5-5" : "m18 17-5-5 5-5"} />
      <path d={collapsed ? "m13 17 5-5-5-5" : "m11 17-5-5 5-5"} />
    </svg>
  );
}

function IconArrow({ direction }: { direction: "left" | "right" | "down" | "up" }) {
  const paths: Record<typeof direction, string> = {
    left: "m15 5-7 7 7 7",
    right: "m9 5 7 7-7 7",
    down: "m5 9 7 7 7-7",
    up: "m5 15 7-7 7 7",
  };
  return (
    <svg {...base(20)}>
      <path d={paths[direction]} />
    </svg>
  );
}

function IconClose() {
  return (
    <svg {...base(16)}>
      <path d="M5 5l14 14M19 5 5 19" />
    </svg>
  );
}

function BrandGlyph() {
  return (
    <svg {...base(18)}>
      <rect x="3" y="5" width="18" height="14" rx="1" />
      <path d="M3 13h18" />
      <path d="M7 16.5h3" />
    </svg>
  );
}

const NAV_ITEMS: { id: NavId; icon: () => ReactElement; labelKey: string; badge?: string }[] = [
  { id: "overview", icon: IconDashboard, labelKey: "nav.overview" },
  { id: "scan", icon: IconDonut, labelKey: "nav.scan" },
  { id: "snapshot", icon: IconHistory, labelKey: "nav.snapshot", badge: "NEW" },
  { id: "search", icon: IconSearch, labelKey: "nav.search" },
  { id: "cleanup", icon: IconSparkles, labelKey: "nav.cleanup" },
  { id: "migrate", icon: IconTransfer, labelKey: "nav.migrate" },
  { id: "sysopt", icon: IconSliders, labelKey: "nav.sysopt" },
];

function NavBadge({ text }: { text: string }) {
  return <span className="nav-badge">{text}</span>;
}

const STORAGE_KEY = "ncduwin.sidebar.collapsed";

function useOutsideClose(open: boolean, close: () => void, ref: RefObject<HTMLElement | null>) {
  useEffect(() => {
    if (!open) return;
    const onPointer = (event: PointerEvent) => {
      if (!ref.current?.contains(event.target as Node)) close();
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      close();
    };
    document.addEventListener("pointerdown", onPointer);
    window.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onPointer);
      window.removeEventListener("keydown", onKey);
    };
  }, [open, close, ref]);
}

/* --- Classic rail --------------------------------------------------------- */

function RailNav({ active, onSelect, collapsible }: Omit<Props, "skin">) {
  const { t } = useI18n();
  const [collapsed, setCollapsed] = useState(() => {
    try {
      return localStorage.getItem(STORAGE_KEY) === "1";
    } catch {
      return false;
    }
  });

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY, collapsed ? "1" : "0");
    } catch {
      // Storage may be unavailable; collapsing still works for this session.
    }
  }, [collapsed]);

  const toggleLabel = t(collapsed ? "nav.expand" : "nav.collapse");

  return (
    <aside
      className={`sidebar ${collapsible && collapsed ? "collapsed" : ""}`}
      aria-label={t("nav.aria")}
      data-collapsible={collapsible}
    >
      <div className="deck-brand">
        <span className="deck-mark" aria-hidden>
          <BrandGlyph />
        </span>
        <span className="deck-brand-text">
          <strong>NCDU / WIN</strong>
          <em>{t("nav.tagline")}</em>
        </span>
      </div>

      <nav className="sidebar-nav">
        {NAV_ITEMS.map((item) => {
          const Icon = item.icon;
          return (
            <button
              key={item.id}
              className={`sidebar-item ${active === item.id ? "active" : ""}`}
              aria-current={active === item.id ? "page" : undefined}
              title={t(item.labelKey)}
              aria-label={t(item.labelKey)}
              onClick={() => onSelect(item.id)}
            >
              <span className="sidebar-item-icon">
                <Icon />
              </span>
              <span className="sidebar-item-label">{t(item.labelKey)}</span>
              {item.badge && <NavBadge text={item.badge} />}
            </button>
          );
        })}
      </nav>

      <div className="sidebar-spacer" />

      <div className="sidebar-footer">
        <button
          className="sidebar-item subtle"
          onClick={() => setCollapsed((value) => !value)}
          aria-expanded={!collapsed}
          title={toggleLabel}
        >
          <span className="sidebar-item-icon">
            <IconChevron collapsed={collapsed} />
          </span>
          <span className="sidebar-item-label">{toggleLabel}</span>
        </button>
      </div>
    </aside>
  );
}

/* --- Curtain: one small tile drops a full-screen, searchable index -------- */

function CurtainNav({ active, onSelect }: Omit<Props, "skin">) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!open) return;
    setQuery("");
    const timer = window.setTimeout(() => inputRef.current?.focus(), 40);
    return () => window.clearTimeout(timer);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        setOpen(false);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);

  const keyword = query.trim().toLowerCase();
  const items = NAV_ITEMS.filter((item) =>
    keyword ? t(item.labelKey).toLowerCase().includes(keyword) : true,
  );

  const choose = (id: NavId) => {
    onSelect(id);
    setOpen(false);
  };

  return (
    <aside className={`sidebar skin-curtain ${open ? "open" : ""}`} aria-label={t("nav.aria")} data-collapsible="false">
      <button
        className="curtain-trigger"
        onClick={() => setOpen(true)}
        aria-expanded={open}
        aria-label={t("nav.menu")}
        title={t("nav.menu")}
      >
        <span className="curtain-trigger-mark">
          <BrandGlyph />
        </span>
        <span className="curtain-trigger-text">NCDU / WIN</span>
      </button>

      {open && (
        <div
          className="curtain-veil"
          role="dialog"
          aria-modal="true"
          aria-label={t("nav.aria")}
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) setOpen(false);
          }}
        >
          <div className="curtain-panel">
            <div className="curtain-head">
              <span className="curtain-kicker">INDEX</span>
              <button className="curtain-close" onClick={() => setOpen(false)} aria-label={t("nav.collapse")}>
                <IconClose />
              </button>
            </div>

            <input
              ref={inputRef}
              className="curtain-search"
              value={query}
              placeholder={t("nav.prompt")}
              aria-label={t("nav.prompt")}
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter" && items[0]) choose(items[0].id);
              }}
            />

            <nav className="curtain-list">
              {items.map((item) => {
                const Icon = item.icon;
                const index = NAV_ITEMS.findIndex((entry) => entry.id === item.id) + 1;
                return (
                  <button
                    key={item.id}
                    className={`curtain-row ${active === item.id ? "active" : ""}`}
                    onClick={() => choose(item.id)}
                  >
                    <span className="curtain-row-no">{String(index).padStart(2, "0")}</span>
                    <span className="curtain-row-icon">
                      <Icon />
                    </span>
                    <span className="curtain-row-label">
                      {t(item.labelKey)}
                      {item.badge && <NavBadge text={item.badge} />}
                    </span>
                    <span className="curtain-row-mark" aria-hidden />
                  </button>
                );
              })}
              {items.length === 0 && <p className="curtain-empty">{t("nav.no_match")}</p>}
            </nav>
          </div>
        </div>
      )}
    </aside>
  );
}

/* --- Tabs: numbered paper dividers clipped to the sheet edge -------------- */

function TabsNav({ active, onSelect }: Omit<Props, "skin">) {
  const { t } = useI18n();
  return (
    <aside className="sidebar skin-tabs" aria-label={t("nav.aria")} data-collapsible="false">
      <nav className="sidebar-nav">
        {NAV_ITEMS.map((item, index) => {
          const Icon = item.icon;
          return (
            <button
              key={item.id}
              className={`sidebar-item ${active === item.id ? "active" : ""}`}
              data-n={String(index + 1).padStart(2, "0")}
              aria-current={active === item.id ? "page" : undefined}
              title={t(item.labelKey)}
              aria-label={t(item.labelKey)}
              onClick={() => onSelect(item.id)}
            >
              <span className="sidebar-item-icon">
                <Icon />
              </span>
              <span className="sidebar-item-label">{t(item.labelKey)}</span>
              {item.badge && <span className="nav-badge-dot" aria-hidden />}
            </button>
          );
        })}
      </nav>
    </aside>
  );
}

/* --- Console: a floating command deck, typed filter + arrow keys ---------- */

function ConsoleNav({ active, onSelect }: Omit<Props, "skin">) {
  const { t } = useI18n();
  const [expanded, setExpanded] = useState(true);
  const [query, setQuery] = useState("");
  const [cursor, setCursor] = useState(0);

  const keyword = query.trim().toLowerCase();
  const items = NAV_ITEMS.filter((item) =>
    keyword ? t(item.labelKey).toLowerCase().includes(keyword) : true,
  );

  useEffect(() => {
    setCursor(0);
  }, [query]);

  const choose = (id: NavId) => {
    onSelect(id);
    setQuery("");
  };

  return (
    <aside
      className={`sidebar skin-console ${expanded ? "" : "collapsed"}`}
      aria-label={t("nav.aria")}
      data-collapsible="false"
    >
      <button
        className="console-head"
        onClick={() => setExpanded((value) => !value)}
        aria-expanded={expanded}
        title={t(expanded ? "nav.collapse" : "nav.expand")}
      >
        <span className="console-dot" aria-hidden />
        <span className="console-title">NCDU / WIN</span>
        <span className="console-toggle" aria-hidden>
          <IconArrow direction={expanded ? "down" : "up"} />
        </span>
      </button>

      {expanded && (
        <div className="console-body">
          <div className="console-list" role="listbox" aria-label={t("nav.aria")}>
            {items.map((item, position) => {
              const index = NAV_ITEMS.findIndex((entry) => entry.id === item.id);
              return (
                <button
                  key={item.id}
                  role="option"
                  aria-selected={active === item.id}
                  className={`console-row ${active === item.id ? "active" : ""} ${position === cursor ? "cursor" : ""}`}
                  onClick={() => choose(item.id)}
                >
                  <span className="console-row-no">{String(index + 1).padStart(2, "0")}</span>
                  <span className="console-row-label">
                    {t(item.labelKey)}
                    {item.badge && <NavBadge text={item.badge} />}
                  </span>
                </button>
              );
            })}
            {items.length === 0 && <p className="console-empty">{t("nav.no_match")}</p>}
          </div>

          <label className="console-prompt">
            <span className="console-prompt-sign" aria-hidden>
              &gt;
            </span>
            <input
              value={query}
              placeholder={t("nav.prompt")}
              aria-label={t("nav.prompt")}
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "ArrowDown") {
                  event.preventDefault();
                  setCursor((value) => Math.min(items.length - 1, value + 1));
                } else if (event.key === "ArrowUp") {
                  event.preventDefault();
                  setCursor((value) => Math.max(0, value - 1));
                } else if (event.key === "Enter" && items[cursor]) {
                  event.preventDefault();
                  choose(items[cursor].id);
                }
              }}
            />
            <span className="console-caret" aria-hidden />
          </label>
        </div>
      )}
    </aside>
  );
}

/* --- Pager: edge arrows plus a chapter ticket, no navigation bar ---------- */

function PagerNav({ active, onSelect }: Omit<Props, "skin">) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const index = Math.max(0, NAV_ITEMS.findIndex((item) => item.id === active));
  const current = NAV_ITEMS[index];

  useEffect(() => {
    setOpen(false);
  }, [active]);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);

  const step = (delta: number) => {
    const next = NAV_ITEMS[(index + delta + NAV_ITEMS.length) % NAV_ITEMS.length];
    onSelect(next.id);
  };

  return (
    <aside className={`sidebar skin-pager ${open ? "open" : ""}`} aria-label={t("nav.aria")} data-collapsible="false">
      <button className="pager-arrow prev" onClick={() => step(-1)} aria-label={t("nav.previous")} title={t("nav.previous")}>
        <IconArrow direction="left" />
      </button>
      <button className="pager-arrow next" onClick={() => step(1)} aria-label={t("nav.next")} title={t("nav.next")}>
        <IconArrow direction="right" />
      </button>

      <button
        className="pager-ticket"
        onClick={() => setOpen((value) => !value)}
        aria-expanded={open}
        aria-label={t("nav.chapters")}
        title={t("nav.chapters")}
      >
        <span className="pager-ticket-no">{String(index + 1).padStart(2, "0")}</span>
        <span className="pager-ticket-name">{t(current.labelKey)}</span>
        <span className="pager-ticket-total">/ {String(NAV_ITEMS.length).padStart(2, "0")}</span>
      </button>

      {open && (
        <div className="pager-index">
          {NAV_ITEMS.map((item) => (
            <button
              key={item.id}
              className={`pager-index-row ${active === item.id ? "active" : ""}`}
              onClick={() => onSelect(item.id)}
            >
              <span>{String(NAV_ITEMS.findIndex((entry) => entry.id === item.id) + 1).padStart(2, "0")}</span>
              {t(item.labelKey)}
              {item.badge && <NavBadge text={item.badge} />}
            </button>
          ))}
        </div>
      )}
    </aside>
  );
}

/* --- Deck: a stacked card trigger fans into six index cards --------------- */

function DeckNav({ active, onSelect }: Omit<Props, "skin">) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLElement | null>(null);
  useOutsideClose(open, () => setOpen(false), ref);

  return (
    <aside
      ref={ref}
      className={`sidebar skin-deck ${open ? "open" : ""}`}
      aria-label={t("nav.aria")}
      data-collapsible="false"
    >
      <button
        className="deck-trigger"
        onClick={() => setOpen((value) => !value)}
        aria-expanded={open}
        aria-label={t("nav.menu")}
        title={t("nav.menu")}
      >
        <span className="deck-trigger-stack" aria-hidden>
          <i />
          <i />
          <i />
        </span>
        <span className="deck-trigger-label">NCDU / WIN</span>
      </button>

      <nav className="deck-fan">
        {NAV_ITEMS.map((item, index) => {
          const Icon = item.icon;
          return (
            <button
              key={item.id}
              className={`deck-card ${active === item.id ? "active" : ""}`}
              style={{ "--i": index } as CSSProperties}
              aria-current={active === item.id ? "page" : undefined}
              onClick={() => {
                onSelect(item.id);
                setOpen(false);
              }}
            >
              <span className="deck-card-no">{String(index + 1).padStart(2, "0")}</span>
              <span className="deck-card-icon">
                <Icon />
              </span>
              <span className="deck-card-label">
                <span className="deck-card-text">{t(item.labelKey)}</span>
                {item.badge && <NavBadge text={item.badge} />}
              </span>
            </button>
          );
        })}
      </nav>
    </aside>
  );
}

export default function Sidebar({ active, onSelect, collapsible = true, skin }: Props) {
  switch (skin) {
    case "calm":
      return <CurtainNav active={active} onSelect={onSelect} />;
    case "paper":
      return <TabsNav active={active} onSelect={onSelect} />;
    case "night":
      return <ConsoleNav active={active} onSelect={onSelect} />;
    case "page":
      return <PagerNav active={active} onSelect={onSelect} />;
    case "ink":
      return <DeckNav active={active} onSelect={onSelect} />;
    default:
      return <RailNav active={active} onSelect={onSelect} collapsible={collapsible} />;
  }
}
