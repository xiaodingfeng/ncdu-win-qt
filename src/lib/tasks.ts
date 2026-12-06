export type TaskStatus = "running" | "done" | "error";

export interface BackgroundTask {
  id: string;
  title: string;
  detail: string;
  done: number;
  total: number;
  status: TaskStatus;
  error?: string;
  startedAt: number;
  finishedAt?: number;
}

let tasks: BackgroundTask[] = [];
const listeners = new Set<() => void>();
const dismissTimers = new Map<string, number>();
let sequence = 0;

function notify(): void {
  for (const listener of listeners) listener();
}

function commit(next: BackgroundTask[]): void {
  tasks = next;
  notify();
}

export function subscribeTasks(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function getTasks(): BackgroundTask[] {
  return tasks;
}

export function startTask(title: string, detail = "", total = 0): string {
  sequence += 1;
  const id = `task-${Date.now()}-${sequence}`;
  const previousTimer = dismissTimers.get(id);
  if (previousTimer !== undefined) window.clearTimeout(previousTimer);
  dismissTimers.delete(id);
  const task: BackgroundTask = {
    id,
    title,
    detail,
    done: 0,
    total,
    status: "running",
    startedAt: Date.now(),
  };
  // Keep the newest twelve entries; running tasks are never dropped.
  const next = [task, ...tasks];
  const running = next.filter((item) => item.status === "running");
  const finished = next.filter((item) => item.status !== "running").slice(0, 12 - running.length);
  commit([...running, ...finished].sort((a, b) => b.startedAt - a.startedAt));
  return id;
}

export function updateTask(
  id: string,
  patch: Partial<Pick<BackgroundTask, "detail" | "done" | "total">>,
): void {
  commit(
    tasks.map((task) => (task.id === id ? { ...task, ...patch } : task)),
  );
}

export function finishTask(id: string, error?: string): void {
  commit(
    tasks.map((task) =>
      task.id === id
        ? {
            ...task,
            status: error ? "error" : "done",
            error,
            detail: error ?? task.detail,
            finishedAt: Date.now(),
          }
        : task,
    ),
  );
  if (!error) {
    const timer = window.setTimeout(() => dismissTask(id), 9000);
    dismissTimers.set(id, timer);
  }
}

export function dismissTask(id: string): void {
  const timer = dismissTimers.get(id);
  if (timer !== undefined) window.clearTimeout(timer);
  dismissTimers.delete(id);
  commit(tasks.filter((task) => task.id !== id));
}

export function clearFinishedTasks(): void {
  for (const task of tasks) {
    if (task.status === "running") continue;
    const timer = dismissTimers.get(task.id);
    if (timer !== undefined) window.clearTimeout(timer);
    dismissTimers.delete(task.id);
  }
  commit(tasks.filter((task) => task.status === "running"));
}
