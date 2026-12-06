import { useEffect } from "react";
import { createPortal } from "react-dom";
import { useFadeVisible } from "./Fade";

export interface MenuItem {
  label: string;
  onClick: () => void;
  danger?: boolean;
  disabled?: boolean;
  separator?: boolean;
}

interface ContextMenuProps {
  x: number;
  y: number;
  items: MenuItem[];
  onClose: () => void;
}

export default function ContextMenu({ x, y, items, onClose }: ContextMenuProps) {
  const fadeVisible = useFadeVisible();

  useEffect(() => {
    const close = () => onClose();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("blur", close);
    window.addEventListener("resize", close);
    document.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("blur", close);
      window.removeEventListener("resize", close);
      document.removeEventListener("keydown", onKey);
    };
  }, [onClose]);

  const width = 200;
  const height = items.length * 30 + 8;
  const left = Math.min(x, window.innerWidth - width - 8);
  const top = Math.min(y, window.innerHeight - height - 8);

  // Portalling to <body> keeps clientX/clientY aligned with the viewport even
  // when the page uses enter animations or transformed scroll containers.
  return createPortal(
    <div className={`context-menu-layer ${fadeVisible ? "is-visible" : "is-closing"}`}>
      <div className="menu-overlay" onMouseDown={onClose} onContextMenu={(event) => event.preventDefault()} />
      <div className="context-menu" style={{ left, top, width }}>
        {items.map((item, index) =>
          item.separator ? (
            <div className="menu-sep" key={`sep-${index}`} />
          ) : (
            <button
              key={item.label}
              className={`menu-item ${item.danger ? "danger" : ""}`}
              disabled={item.disabled}
              onClick={() => {
                item.onClick();
                onClose();
              }}
            >
              {item.label}
            </button>
          ),
        )}
      </div>
    </div>,
    document.body,
  );
}
