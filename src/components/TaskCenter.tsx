import {
  useRef,
  useState,
  useSyncExternalStore,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { useI18n } from "../context/I18nContext";
import {
  clearFinishedTasks,
  dismissTask,
  getTasks,
  subscribeTasks,
  type BackgroundTask,
} from "../lib/tasks";

function percentOf(task: BackgroundTask): number {
  if (task.status !== "running") return 100;
  if (task.total <= 0) return 0;
  return Math.max(0, Math.min(100, Math.round((task.done / task.total) * 100)));
}

export default function TaskCenter() {
  const { t } = useI18n();
  const tasks = useSyncExternalStore(subscribeTasks, getTasks, getTasks);
  const [collapsed, setCollapsed] = useState(false);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  const panelRef = useRef<HTMLElement>(null);
  const dragRef = useRef<{ dx: number; dy: number } | null>(null);

  if (tasks.length === 0) return null;

  const running = tasks.filter((task) => task.status === "running").length;
  const finished = tasks.length - running;

  const onPointerDown = (event: ReactPointerEvent<HTMLElement>) => {
    if ((event.target as HTMLElement).closest("button")) return;
    const rect = panelRef.current?.getBoundingClientRect();
    if (!rect) return;
    dragRef.current = { dx: event.clientX - rect.left, dy: event.clientY - rect.top };
    event.currentTarget.setPointerCapture(event.pointerId);
  };

  const onPointerMove = (event: ReactPointerEvent<HTMLElement>) => {
    const drag = dragRef.current;
    if (!drag) return;
    const rect = panelRef.current?.getBoundingClientRect();
    if (!rect) return;
    const left = Math.min(
      Math.max(8, event.clientX - drag.dx),
      window.innerWidth - rect.width - 8,
    );
    const top = Math.min(
      Math.max(8, event.clientY - drag.dy),
      window.innerHeight - Math.min(rect.height, 48) - 8,
    );
    setPos({ left, top });
  };

  const onPointerUp = () => {
    dragRef.current = null;
  };

  return (
    <section
      ref={panelRef}
      className={`task-center ${collapsed ? "collapsed" : ""} ${pos ? "floating" : ""}`}
      style={pos ? { left: pos.left, top: pos.top } : undefined}
      aria-live="polite"
    >
      <header
        className="task-center-head"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
      >
        <span className={`task-center-pulse ${running > 0 ? "active" : ""}`} aria-hidden />
        <strong>{t("task.center_title")}</strong>
        <span className="task-center-count">
          {running > 0 ? t("task.running_count", { n: running }) : t("task.finished_count", { n: finished })}
        </span>
        <button
          className="task-center-icon"
          title={collapsed ? t("task.expand") : t("task.collapse")}
          onClick={() => setCollapsed((value) => !value)}
        >
          {collapsed ? "▴" : "▾"}
        </button>
        {finished > 0 && (
          <button className="task-center-text" onClick={clearFinishedTasks}>
            {t("task.clear_done")}
          </button>
        )}
      </header>

      {!collapsed && (
        <ul className="task-list">
          {tasks.map((task) => {
            const percent = percentOf(task);
            return (
              <li key={task.id} className={`task-item ${task.status}`}>
                <div className="task-item-head">
                  <span className="task-item-title">{task.title}</span>
                  <span className="task-item-state">
                    {task.status === "running"
                      ? t("task.state_running")
                      : task.status === "done"
                        ? t("task.state_done")
                        : t("task.state_failed")}
                  </span>
                  <button
                    className="task-item-close"
                    title={t("button.close")}
                    onClick={() => dismissTask(task.id)}
                  >
                    ×
                  </button>
                </div>
                {task.status === "running" && (
                  <div
                    className="task-bar"
                    data-indeterminate={task.done === 0 ? "true" : "false"}
                  >
                    <span style={{ width: `${percent}%` }} />
                  </div>
                )}
                <div className="task-item-foot">
                  <span className="task-item-detail" title={task.detail || task.error || ""}>
                    {task.error ?? task.detail}
                  </span>
                  {task.total > 0 && (
                    <span className="task-item-count">
                      {t("task.progress", { done: task.done, total: task.total })}
                    </span>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
