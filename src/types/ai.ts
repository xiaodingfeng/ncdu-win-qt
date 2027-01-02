// Cross-layer contract with src-tauri/src/ai.rs.

export interface AiConfigInfo {
  baseUrl: string;
  model: string;
  hasApiKey: boolean;
}

export interface AiDefaultReport {
  baseUrl: string;
  apiKeySet: boolean;
  error: string | null;
}

export type ChatRole = "system" | "user" | "assistant";

export interface ChatMessage {
  role: ChatRole;
  content: string;
}

export interface AiChunk {
  id: number;
  delta: string;
}

export interface AiDone {
  id: number;
}

export interface AiError {
  id: number;
  message: string;
}

/** Row shown in the AI dialog session sidebar (turns are loaded on demand). */
export interface AiSessionSummary {
  id: string;
  title: string;
  preview: string;
  createdAt: number;
  updatedAt: number;
  turnCount: number;
}
