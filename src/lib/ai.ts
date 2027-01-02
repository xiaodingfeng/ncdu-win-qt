import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import type {
  AiChunk,
  AiConfigInfo,
  AiDefaultReport,
  AiDone,
  AiError,
  AiSessionSummary,
  ChatMessage,
} from "../types/ai";

export function aiGetConfig(): Promise<AiConfigInfo> {
  return invoke<AiConfigInfo>("ai_get_config");
}

export function aiSaveConfig(
  baseUrl: string,
  model: string,
  apiKey: string | null,
  clearKey: boolean,
): Promise<AiConfigInfo> {
  return invoke<AiConfigInfo>("ai_save_config", { baseUrl, model, apiKey, clearKey });
}

export function aiFetchDefaults(): Promise<AiDefaultReport> {
  return invoke<AiDefaultReport>("ai_fetch_defaults");
}

export function aiFetchModels(baseUrl?: string, apiKey?: string): Promise<string[]> {
  return invoke<string[]>("ai_fetch_models", {
    baseUrl: baseUrl ? baseUrl.trim() : null,
    apiKey: apiKey ? apiKey.trim() : null,
  });
}

export function aiChat(
  messages: ChatMessage[],
  requestId: number,
  model?: string | null,
): Promise<void> {
  return invoke("ai_chat", { messages, model: model ?? null, requestId });
}

export function aiCancel(requestId?: number | null): Promise<void> {
  return invoke("ai_cancel", { requestId: requestId ?? null });
}

/** Saved conversations, newest first. */
export function aiSessionsList(): Promise<AiSessionSummary[]> {
  return invoke<AiSessionSummary[]>("ai_sessions_list");
}

/** Turns of one saved conversation (newest last). */
export function aiSessionLoad(id: string): Promise<ChatMessage[]> {
  return invoke<ChatMessage[]>("ai_session_load", { id });
}

/**
 * Creates or updates a conversation. `title` is only passed when a session gets
 * an explicit name (AI analysis); otherwise the backend derives one from the
 * first user message. Resolves to `null` when the session became empty.
 */
export function aiSessionSave(
  id: string,
  title: string | null,
  turns: ChatMessage[],
): Promise<AiSessionSummary | null> {
  return invoke<AiSessionSummary | null>("ai_session_save", { id, title, turns });
}

/** Deletes one or more conversations and returns the remaining list. */
export function aiSessionsDelete(ids: string[]): Promise<AiSessionSummary[]> {
  return invoke<AiSessionSummary[]>("ai_sessions_delete", { ids });
}

/** Searches titles and message contents; empty query lists everything. */
export function aiSessionsSearch(query: string): Promise<AiSessionSummary[]> {
  return invoke<AiSessionSummary[]>("ai_sessions_search", { query });
}

export interface AiEvents {
  onChunk: (payload: AiChunk) => void;
  onDone: (payload: AiDone) => void;
  onError: (payload: AiError) => void;
}

export async function subscribeAi(events: Partial<AiEvents>): Promise<UnlistenFn> {
  const unlisteners = await Promise.all([
    listen<AiChunk>("ai://chunk", (event) => events.onChunk?.(event.payload)),
    listen<AiDone>("ai://done", (event) => events.onDone?.(event.payload)),
    listen<AiError>("ai://error", (event) => events.onError?.(event.payload)),
  ]);
  return () => unlisteners.forEach((unlisten) => unlisten());
}
