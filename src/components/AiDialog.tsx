import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useI18n } from "../context/I18nContext";
import Modal from "./Modal";
import Fade from "./Fade";
import { renderMarkdown } from "../lib/markdown";
import {
  aiCancel,
  aiChat,
  aiGetConfig,
  aiSessionLoad,
  aiSessionSave,
  aiSessionsDelete,
  aiSessionsList,
  aiSessionsSearch,
  subscribeAi,
} from "../lib/ai";
import type { AiSessionSummary, ChatMessage } from "../types/ai";

interface Props {
  open: boolean;
  /** Incremented on every entry-point trigger, so a new analysis resets the view. */
  triggerKey: number;
  /** Right-click / menu analysis subject; gives the new session an explicit title. */
  subject?: string;
  /** System prompt for general product Q&A. */
  systemPrompt?: string;
  /** When present, creates a fresh session and runs this analysis prompt. */
  initialPrompt?: string;
  onClose: () => void;
  onConfigure: () => void;
}

interface Turn {
  role: "user" | "assistant";
  content: string;
}

interface ActiveRun {
  id: number;
  sessionId: string;
  history: Turn[];
  buffer: string;
}

interface PendingRun {
  sessionId: string;
  history: Turn[];
}

/** One finished turn. Memoized so streaming chunks never re-render or re-parse it. */
const TurnView = memo(function TurnView({
  role,
  content,
  roleLabel,
}: {
  role: Turn["role"];
  content: string;
  roleLabel: string;
}) {
  const html = useMemo(
    () => (role === "assistant" ? renderMarkdown(content) : null),
    [role, content],
  );
  return (
    <div className={`ai-turn ${role}`}>
      <div className="ai-role">{roleLabel}</div>
      {html !== null ? (
        <div className="ai-content ai-markdown" dangerouslySetInnerHTML={{ __html: html }} />
      ) : (
        <div className="ai-content">{content}</div>
      )}
    </div>
  );
});

function newSessionId(): string {
  const millis = Date.now().toString(36);
  const random = Math.random().toString(36).slice(2, 8);
  return `s${millis}-${random}`;
}

function toTurns(messages: ChatMessage[]): Turn[] {
  return messages
    .filter((message) => message.role === "user" || message.role === "assistant")
    .map((message) => ({
      role: message.role === "assistant" ? "assistant" : "user",
      content: message.content,
    }));
}

/** Short local timestamp for a session row: `MM-DD HH:mm` this year, else date. */
function formatUpdatedAt(seconds: number): string {
  if (!seconds) return "";
  const date = new Date(seconds * 1000);
  const pad = (value: number) => String(value).padStart(2, "0");
  const now = new Date();
  const monthDay = `${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  if (date.getFullYear() !== now.getFullYear()) {
    return `${date.getFullYear()}-${monthDay}`;
  }
  return `${monthDay} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export default function AiDialog({
  open,
  triggerKey,
  subject,
  systemPrompt,
  initialPrompt,
  onClose,
  onConfigure,
}: Props) {
  const { t } = useI18n();
  const [turns, setTurns] = useState<Turn[]>([]);
  const [buffer, setBuffer] = useState("");
  const [streamingSessionId, setStreamingSessionId] = useState<string | null>(null);
  const [sessionErrors, setSessionErrors] = useState<Record<string, string>>({});
  const [configured, setConfigured] = useState<boolean | null>(null);
  const [input, setInput] = useState("");
  const [sessions, setSessions] = useState<AiSessionSummary[]>([]);
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [searchResults, setSearchResults] = useState<AiSessionSummary[] | null>(null);
  const [searchTick, setSearchTick] = useState(0);
  const [manage, setManage] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [pendingDelete, setPendingDelete] = useState<string[] | null>(null);

  const frameRef = useRef<number | null>(null);
  const historyReady = useRef(false);
  /** Last persisted turn list per session, to avoid duplicate writes. */
  const savedSnapshot = useRef<Map<string, string>>(new Map());
  /** Explicit titles for freshly created analysis sessions. */
  const titleHints = useRef<Map<string, string>>(new Map());
  const wasOpen = useRef(false);
  const viewRef = useRef<HTMLDivElement>(null);
  const sessionIdRef = useRef<string | null>(null);
  const queryRef = useRef("");
  const systemPromptRef = useRef(systemPrompt);
  /** Ordered save chain: rapid turn updates must persist in order. */
  const saveChainRef = useRef<Promise<unknown>>(Promise.resolve());
  /** Discards results of an in-flight session load after a newer switch. */
  const switchTokenRef = useRef(0);
  /** The one backend request allowed at a time, bound to its own session. */
  const activeRunRef = useRef<ActiveRun | null>(null);
  /** A send issued while another session is streaming; runs after it finishes. */
  const pendingRunRef = useRef<PendingRun | null>(null);
  const nextRequestIdRef = useRef(0);
  const startRunRef = useRef<(id: string, history: Turn[]) => void>(() => undefined);
  const finalizeRunRef = useRef<(run: ActiveRun, text: string | null, error?: string) => void>(
    () => undefined,
  );

  queryRef.current = query;
  systemPromptRef.current = systemPrompt;

  const stopFrame = useCallback(() => {
    if (frameRef.current != null) {
      cancelAnimationFrame(frameRef.current);
      frameRef.current = null;
    }
  }, []);

  /** Persists turns under their own session id, even if the view has switched away. */
  const persistTurns = useCallback((id: string, nextTurns: Turn[]) => {
    if (nextTurns.length === 0) return;
    const snapshot = JSON.stringify(nextTurns);
    if (savedSnapshot.current.get(id) === snapshot) return;
    savedSnapshot.current.set(id, snapshot);
    const title = titleHints.current.get(id) ?? null;
    saveChainRef.current = saveChainRef.current
      .then(() => aiSessionSave(id, title, nextTurns))
      .then((summary) => {
        if (!summary) return;
        setSessions((previous) => [
          summary,
          ...previous.filter((item) => item.id !== summary.id),
        ]);
        if (queryRef.current.trim()) setSearchTick((value) => value + 1);
      })
      .catch((err) => console.warn("failed to save AI session", err));
  }, []);

  const clearError = useCallback((id: string) => {
    setSessionErrors((previous) => {
      if (!(id in previous)) return previous;
      const next = { ...previous };
      delete next[id];
      return next;
    });
  }, []);

  const startRun = useCallback(
    (id: string, history: Turn[]) => {
      if (activeRunRef.current) {
        pendingRunRef.current = { sessionId: id, history };
        return;
      }
      const requestId = ++nextRequestIdRef.current;
      activeRunRef.current = { id: requestId, sessionId: id, history, buffer: "" };
      setStreamingSessionId(id);
      if (sessionIdRef.current === id) setBuffer("");
      const messages: ChatMessage[] = [];
      const prompt = systemPromptRef.current;
      if (prompt) messages.push({ role: "system", content: prompt });
      for (const turn of history) messages.push({ role: turn.role, content: turn.content });
      void aiChat(messages, requestId).catch((err) => {
        const run = activeRunRef.current;
        if (run && run.id === requestId) finalizeRunRef.current(run, run.buffer || null, String(err));
      });
    },
    [],
  );
  startRunRef.current = startRun;

  const finalizeRun = useCallback(
    (run: ActiveRun, text: string | null, errorMessage?: string) => {
      const completed = text ? [...run.history, { role: "assistant" as const, content: text }] : run.history;
      persistTurns(run.sessionId, completed);
      if (errorMessage) {
        setSessionErrors((previous) => ({ ...previous, [run.sessionId]: errorMessage }));
      }
      if (sessionIdRef.current === run.sessionId) {
        setBuffer("");
        if (text) setTurns(completed);
      }
      activeRunRef.current = null;
      const pending = pendingRunRef.current;
      pendingRunRef.current = null;
      if (pending) startRunRef.current(pending.sessionId, pending.history);
      else setStreamingSessionId(null);
    },
    [persistTurns],
  );
  finalizeRunRef.current = finalizeRun;

  /** Subscribes once for the lifetime of the dialog, so background replies survive view switches. */
  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | undefined;
    void subscribeAi({
      onChunk: (payload) => {
        if (disposed) return;
        const run = activeRunRef.current;
        if (!run || run.id !== payload.id) return;
        run.buffer += payload.delta;
        // Coalesce chunks into one render per animation frame: a long answer
        // no longer re-renders and re-parses Markdown for every token.
        if (sessionIdRef.current === run.sessionId && frameRef.current == null) {
          frameRef.current = requestAnimationFrame(() => {
            frameRef.current = null;
            if (!disposed) setBuffer(run.buffer);
          });
        }
      },
      onDone: (payload) => {
        if (disposed) return;
        const run = activeRunRef.current;
        if (!run || run.id !== payload.id) return;
        stopFrame();
        finalizeRunRef.current(run, run.buffer || null);
      },
      onError: (payload) => {
        if (disposed) return;
        const run = activeRunRef.current;
        if (!run || run.id !== payload.id) return;
        stopFrame();
        finalizeRunRef.current(run, run.buffer || null, payload.message);
      },
    }).then((stop) => {
      if (disposed) stop();
      else unlisten = stop;
    });
    return () => {
      disposed = true;
      stopFrame();
      unlisten?.();
    };
  }, [stopFrame]);

  const applySession = useCallback((id: string, loaded: Turn[]) => {
    sessionIdRef.current = id;
    savedSnapshot.current.set(id, JSON.stringify(loaded));
    setSessionId(id);
    setTurns(loaded);
    const run = activeRunRef.current;
    setBuffer(run && run.sessionId === id ? run.buffer : "");
    setInput("");
    historyReady.current = true;
  }, []);

  useEffect(() => {
    if (!open) {
      wasOpen.current = false;
      return;
    }
    if (wasOpen.current) return;
    wasOpen.current = true;
    let cancelled = false;
    switchTokenRef.current += 1;
    historyReady.current = false;
    savedSnapshot.current.clear();
    titleHints.current.clear();
    sessionIdRef.current = null;
    setConfigured(null);
    setSessionId(null);
    setTurns([]);
    setBuffer("");
    // A background reply started before closing may still be active on reopen.
    setStreamingSessionId(activeRunRef.current?.sessionId ?? null);
    setSessionErrors({});
    setInput("");
    setSessions([]);
    setQuery("");
    setSearchResults(null);
    setManage(false);
    setSelected(new Set());
    setPendingDelete(null);
    void (async () => {
      try {
        const config = await aiGetConfig();
        if (cancelled) return;
        const ready = !!config.baseUrl && !!config.hasApiKey;
        setConfigured(ready);
        if (!ready) return;
        let list: AiSessionSummary[] = [];
        try {
          list = await aiSessionsList();
        } catch (err) {
          if (!cancelled) setSessionErrors({ "": String(err) });
        }
        if (cancelled) return;
        setSessions(list);
        if (initialPrompt) {
          // Right-click / menu analysis always starts its own saved session.
          const id = newSessionId();
          if (subject) titleHints.current.set(id, subject);
          const history: Turn[] = [{ role: "user", content: initialPrompt }];
          sessionIdRef.current = id;
          historyReady.current = true;
          setSessionId(id);
          setTurns(history);
          persistTurns(id, history);
          startRunRef.current(id, history);
          return;
        }
        if (list.length === 0) {
          applySession(newSessionId(), []);
          return;
        }
        try {
          const loaded = await aiSessionLoad(list[0].id);
          if (cancelled) return;
          applySession(list[0].id, toTurns(loaded));
        } catch (err) {
          if (cancelled) return;
          setSessionErrors({ "": String(err) });
          applySession(newSessionId(), []);
        }
      } catch (err) {
        if (cancelled) return;
        setConfigured(false);
        setSessionErrors({ "": String(err) });
      }
    })();
    return () => {
      cancelled = true;
      // Allow the next run to initialize again: this also covers StrictMode's
      // mount/unmount/mount cycle, where the first run is always cancelled.
      wasOpen.current = false;
    };
  }, [open, triggerKey, subject, initialPrompt, applySession, persistTurns]);

  // Debounced backend search over titles and message contents.
  useEffect(() => {
    if (!open) return;
    const trimmed = query.trim();
    if (!trimmed) {
      setSearchResults(null);
      return;
    }
    let cancelled = false;
    const timer = window.setTimeout(() => {
      void aiSessionsSearch(trimmed)
        .then((list) => {
          if (!cancelled) setSearchResults(list);
        })
        .catch(() => {
          if (!cancelled) setSearchResults([]);
        });
    }, 180);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [query, open, searchTick]);

  useEffect(() => {
    const view = viewRef.current;
    if (view) view.scrollTop = view.scrollHeight;
  }, [turns, buffer, streamingSessionId, sessionId]);

  const streaming = Boolean(sessionId) && streamingSessionId === sessionId;
  const error = sessionErrors[sessionId ?? ""] ?? null;

  const send = () => {
    const text = input.trim();
    if (!text || !sessionId || streaming) return;
    setInput("");
    clearError(sessionId);
    const history: Turn[] = [...turns, { role: "user", content: text }];
    setTurns(history);
    persistTurns(sessionId, history);
    startRun(sessionId, history);
  };

  const stopGenerating = () => {
    const run = activeRunRef.current;
    if (!run) return;
    void aiCancel(run.id).catch(() => undefined);
    stopFrame();
    finalizeRun(run, run.buffer || null);
  };

  const copy = () => {
    const text = turns.map((turn) => turn.content).join("\n\n") + (buffer ? `\n\n${buffer}` : "");
    void navigator.clipboard.writeText(text);
  };

  const switchSession = useCallback(
    async (id: string) => {
      if (!id || id === sessionIdRef.current) return;
      const token = ++switchTokenRef.current;
      setPendingDelete(null);
      try {
        // Let queued saves for the previous session land before reading disk.
        await saveChainRef.current.catch(() => undefined);
        if (token !== switchTokenRef.current) return;
        const loaded = await aiSessionLoad(id);
        if (token !== switchTokenRef.current) return;
        applySession(id, toTurns(loaded));
      } catch (err) {
        if (token !== switchTokenRef.current) return;
        setSessionErrors((previous) => ({ ...previous, [id]: String(err) }));
      }
    },
    [applySession],
  );

  const removeSessions = async (ids: string[]) => {
    if (ids.length === 0) return;
    const idSet = new Set(ids);
    // A deleted session must not keep streaming or be recreated by a late save.
    const run = activeRunRef.current;
    if (run && idSet.has(run.sessionId)) {
      void aiCancel(run.id).catch(() => undefined);
      stopFrame();
      activeRunRef.current = null;
      const pending = pendingRunRef.current;
      pendingRunRef.current = null;
      if (pending) startRunRef.current(pending.sessionId, pending.history);
      else setStreamingSessionId(null);
    }
    if (pendingRunRef.current && idSet.has(pendingRunRef.current.sessionId)) {
      pendingRunRef.current = null;
    }
    const activeId = sessionIdRef.current;
    const activeRemoved = Boolean(activeId && idSet.has(activeId));
    try {
      await saveChainRef.current.catch(() => undefined);
      const remaining = await aiSessionsDelete(ids);
      for (const id of ids) {
        savedSnapshot.current.delete(id);
        titleHints.current.delete(id);
      }
      setSessions(remaining);
      setPendingDelete(null);
      setSelected(new Set());
      setSearchTick((value) => value + 1);
      if (remaining.length === 0) setManage(false);
      if (!activeRemoved) return;
      switchTokenRef.current += 1;
      const next = remaining[0];
      if (!next) {
        createDraft();
        return;
      }
      try {
        const loaded = await aiSessionLoad(next.id);
        applySession(next.id, toTurns(loaded));
      } catch (err) {
        setSessionErrors((previous) => ({ ...previous, "": String(err) }));
        createDraft();
      }
    } catch (err) {
      setSessionErrors((previous) => ({ ...previous, "": String(err) }));
    }
  };

  const toggleManage = () => {
    setManage((value) => !value);
    setSelected(new Set());
    setPendingDelete(null);
  };

  const toggleSelect = (id: string) => {
    setSelected((previous) => {
      const next = new Set(previous);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
    setPendingDelete(null);
  };

  const displayed = query.trim() ? (searchResults ?? []) : sessions;
  const selectedDisplayed = displayed.filter((item) => selected.has(item.id));
  const allDisplayedSelected =
    displayed.length > 0 && displayed.every((item) => selected.has(item.id));

  const selectAllDisplayed = () => {
    setPendingDelete(null);
    setSelected(allDisplayedSelected ? new Set() : new Set(displayed.map((item) => item.id)));
  };

  const createDraft = useCallback(() => {
    switchTokenRef.current += 1;
    setPendingDelete(null);
    applySession(newSessionId(), []);
  }, [applySession]);

  const newSession = () => createDraft();

  // Closing the dialog aborts the in-flight request at once so the next
  // question never waits on a stalled answer, while still saving the user
  // turn and any partial reply to its session.
  const handleClose = useCallback(() => {
    const run = activeRunRef.current;
    if (run) {
      void aiCancel(run.id).catch(() => undefined);
      stopFrame();
      activeRunRef.current = null;
      pendingRunRef.current = null;
      finalizeRun(run, run.buffer || null);
    } else {
      pendingRunRef.current = null;
    }
    onClose();
  }, [finalizeRun, onClose, stopFrame]);

  return (
    <Fade show={open}>
      <Modal
        title={subject ? `${t("ai.analysis.title")} — ${subject}` : t("ai.dialog.title")}
        width={1000}
        resizable
        className="modal-fill"
        onClose={handleClose}
        footer={
          <>
            <button className="btn" onClick={copy} disabled={turns.length === 0 && !buffer}>
              {t("ai.analysis.copy")}
            </button>
            <div className="toolbar-spacer" />
            {streaming && (
              <button className="btn" onClick={stopGenerating}>
                {t("button.cancel")}
              </button>
            )}
            <button className="btn primary" onClick={handleClose}>
              {t("button.close")}
            </button>
          </>
        }
      >
        <div className="ai-dialog with-sessions">
          {configured === false ? (
            <div className="ai-empty">
              <p className="dialog-text">{t("ai.analysis.not_configured")}</p>
              <button className="btn primary" onClick={onConfigure}>
                {t("ai.analysis.configure")}
              </button>
            </div>
          ) : (
            <>
              <aside className="ai-sessions">
                <div className="ai-sessions-bar">
                  <button className="btn small primary" onClick={newSession}>
                    {t("ai.history.new")}
                  </button>
                  <button
                    className="btn small"
                    onClick={toggleManage}
                    disabled={sessions.length === 0 && !manage}
                  >
                    {manage ? t("ai.history.done") : t("ai.history.manage")}
                  </button>
                </div>
                <input
                  className="input ai-sessions-search"
                  value={query}
                  placeholder={t("ai.history.search")}
                  onChange={(event) => setQuery(event.target.value)}
                />
                {manage && (
                  <div className="ai-sessions-manage">
                    <label className="check">
                      <input
                        type="checkbox"
                        checked={allDisplayedSelected}
                        onChange={selectAllDisplayed}
                      />
                      {t("ai.history.select_all")}
                    </label>
                    <span className="spacer" />
                    <button
                      className="btn tiny danger-outline"
                      disabled={selectedDisplayed.length === 0}
                      onClick={() =>
                        setPendingDelete(selectedDisplayed.map((item) => item.id))
                      }
                    >
                      {t("ai.history.delete_selected", { count: selectedDisplayed.length })}
                    </button>
                  </div>
                )}
                <div className="ai-session-list">
                  {displayed.map((item) => {
                    const active = item.id === sessionId;
                    const checked = selected.has(item.id);
                    const busy = item.id === streamingSessionId;
                    return (
                      <div
                        key={item.id}
                        className={`ai-session-item ${active ? "active" : ""} ${
                          manage && checked ? "selected" : ""
                        }`}
                        role="button"
                        tabIndex={0}
                        onClick={() => {
                          if (manage) toggleSelect(item.id);
                          else void switchSession(item.id);
                        }}
                        onKeyDown={(event) => {
                          if (event.key === "Enter" || event.key === " ") {
                            event.preventDefault();
                            if (manage) toggleSelect(item.id);
                            else void switchSession(item.id);
                          }
                        }}
                      >
                        {manage && (
                          <input
                            type="checkbox"
                            checked={checked}
                            aria-label={t("ai.history.select")}
                            onChange={() => toggleSelect(item.id)}
                            onClick={(event) => event.stopPropagation()}
                          />
                        )}
                        <div className="ai-session-text">
                          <div className="ai-session-title">
                            {busy && <span className="ai-session-busy" aria-hidden />}
                            {item.title || t("ai.history.untitled")}
                          </div>
                          {item.preview && (
                            <div className="ai-session-preview">{item.preview}</div>
                          )}
                          <div className="ai-session-time">
                            {formatUpdatedAt(item.updatedAt)}
                          </div>
                        </div>
                        {!manage && (
                          <button
                            className="ai-session-del"
                            title={t("ai.history.delete")}
                            aria-label={t("ai.history.delete")}
                            onClick={(event) => {
                              event.stopPropagation();
                              setPendingDelete([item.id]);
                            }}
                          >
                            ×
                          </button>
                        )}
                      </div>
                    );
                  })}
                  {displayed.length === 0 && (
                    <div className="ai-sessions-empty">
                      {query.trim() ? t("ai.history.no_match") : t("ai.history.empty")}
                    </div>
                  )}
                </div>
                {pendingDelete && (
                  <div className="ai-sessions-confirm">
                    <span>{t("ai.history.confirm_delete", { count: pendingDelete.length })}</span>
                    <div className="ai-sessions-confirm-actions">
                      <button className="btn tiny" onClick={() => setPendingDelete(null)}>
                        {t("button.cancel")}
                      </button>
                      <button
                        className="btn tiny danger"
                        onClick={() => void removeSessions(pendingDelete)}
                      >
                        {t("ai.history.delete")}
                      </button>
                    </div>
                  </div>
                )}
              </aside>
              <div className="ai-chat-col">
                <div className="ai-chat" ref={viewRef}>
                  {turns.length === 0 && !streaming && !buffer && (
                    <div className="ai-placeholder">{t("ai.analysis.input_placeholder")}</div>
                  )}
                  {turns.map((turn, index) => (
                    <TurnView
                      key={`${turn.role}-${index}`}
                      role={turn.role}
                      content={turn.content}
                      roleLabel={
                        turn.role === "user" ? t("ai.analysis.you") : t("ai.analysis.assistant")
                      }
                    />
                  ))}
                  {streaming && (
                    <div className="ai-turn assistant">
                      <div className="ai-role">{t("ai.analysis.assistant")}</div>
                      {buffer ? (
                        <div
                          className="ai-content ai-markdown"
                          dangerouslySetInnerHTML={{ __html: renderMarkdown(buffer) }}
                        />
                      ) : (
                        <div className="ai-content muted">{t("ai.analysis.analyzing")}</div>
                      )}
                    </div>
                  )}
                  {error && <div className="ai-error">{t("ai.analysis.failed", { error })}</div>}
                </div>
                <div className="ai-input-row">
                  <input
                    className="input"
                    value={input}
                    placeholder={t("ai.analysis.input_placeholder")}
                    onChange={(event) => setInput(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === "Enter" && !event.shiftKey) {
                        event.preventDefault();
                        send();
                      }
                    }}
                  />
                  <button className="btn primary" disabled={streaming || !input.trim()} onClick={send}>
                    {t("ai.analysis.send")}
                  </button>
                </div>
              </div>
            </>
          )}
        </div>
      </Modal>
    </Fade>
  );
}
