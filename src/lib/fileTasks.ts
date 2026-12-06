import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { deletePaths, type DeleteResult } from "./ops";
import { finishTask, startTask, updateTask } from "./tasks";

interface DeleteProgress {
  taskId: string;
  done: number;
  total: number;
  path: string;
}

/**
 * Runs a delete/recycle operation as a background task. The promise still
 * resolves with the final result, but the UI stays usable while it runs and
 * the progress is shown in the floating task panel.
 */
export async function runDeleteTask(
  paths: string[],
  permanent: boolean,
  title: string,
): Promise<DeleteResult> {
  const id = startTask(title, "", paths.length);
  let unlisten: UnlistenFn | undefined;
  try {
    unlisten = await listen<DeleteProgress>("ops://delete-progress", (event) => {
      const payload = event.payload;
      if (payload.taskId !== id) return;
      updateTask(id, {
        done: payload.done,
        total: payload.total,
        detail: payload.path,
      });
    });
    const result = await deletePaths(paths, permanent, id);
    updateTask(id, { done: result.deleted, total: paths.length, detail: "" });
    finishTask(id, result.failed.length > 0 ? result.failed[0].message : undefined);
    return result;
  } catch (error) {
    finishTask(id, String(error));
    throw error;
  } finally {
    unlisten?.();
  }
}
