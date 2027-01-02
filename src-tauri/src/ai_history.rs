//! Persistent multi-session AI conversation history.
//!
//! One small JSON file in the app config directory. Every write normalizes the
//! whole store (per-session turn/byte caps, session count cap, total store byte
//! cap) so the file and the memory needed to load it can never grow without
//! bound.

use std::fs;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};

const HISTORY_FILE: &str = "ai_history.json";
const FORMAT_VERSION: u32 = 2;
/// Per-session caps.
const MAX_TURNS: usize = 100;
const MAX_MESSAGE_BYTES: usize = 128 * 1024;
const MAX_SESSION_BYTES: usize = 512 * 1024;
/// Store-wide caps across all sessions, keeping the file load instant and bounded.
const MAX_SESSIONS: usize = 100;
const MAX_STORE_BYTES: usize = 2 * 1024 * 1024;
const MAX_TITLE_CHARS: usize = 60;
const MAX_PREVIEW_CHARS: usize = 120;
/// Title used when a session has no text to derive one from.
const DEFAULT_TITLE: &str = "New chat";

static ID_COUNTER: AtomicU64 = AtomicU64::new(0);
/// Serializes read-modify-write cycles on the history file so concurrent
/// commands (save/delete/...) never lose updates.
static HISTORY_LOCK: Mutex<()> = Mutex::new(());

fn lock_history() -> std::sync::MutexGuard<'static, ()> {
    HISTORY_LOCK.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct HistoryTurn {
    pub role: String,
    pub content: String,
}

/// Lightweight row for the session sidebar; turns are loaded on demand.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionSummary {
    pub id: String,
    pub title: String,
    pub preview: String,
    pub created_at: i64,
    pub updated_at: i64,
    pub turn_count: usize,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct Session {
    id: String,
    title: String,
    created_at: i64,
    updated_at: i64,
    turns: Vec<HistoryTurn>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct HistoryFile {
    version: u32,
    updated_at: i64,
    sessions: Vec<Session>,
}

impl Default for HistoryFile {
    fn default() -> Self {
        Self {
            version: FORMAT_VERSION,
            updated_at: 0,
            sessions: Vec::new(),
        }
    }
}

/// Accepts both the current multi-session file and the legacy single-history
/// shape (`{updatedAt, turns}`) so existing users keep their last chat.
#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct RawHistory {
    sessions: Option<Vec<Session>>,
    turns: Option<Vec<HistoryTurn>>,
    updated_at: i64,
}

fn history_path(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_config_dir()
        .map_err(|err| format!("cannot resolve app config dir: {err}"))?;
    fs::create_dir_all(&dir).map_err(|err| format!("cannot create {}: {err}", dir.display()))?;
    Ok(dir.join(HISTORY_FILE))
}

fn now_secs() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|value| value.as_secs() as i64)
        .unwrap_or(0)
}

fn new_id() -> String {
    let millis = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|value| value.as_millis())
        .unwrap_or(0);
    let counter = ID_COUNTER.fetch_add(1, Ordering::Relaxed);
    format!("s{millis:x}-{counter:x}")
}

/// Clips to at most `MAX_MESSAGE_BYTES` on a UTF-8 boundary.
fn clip(content: String) -> String {
    if content.len() <= MAX_MESSAGE_BYTES {
        return content;
    }
    let mut end = MAX_MESSAGE_BYTES;
    while end > 0 && !content.is_char_boundary(end) {
        end -= 1;
    }
    let mut clipped = content[..end].to_string();
    clipped.push('…');
    clipped
}

fn turn_bytes(turn: &HistoryTurn) -> usize {
    turn.role.len() + turn.content.len()
}

/// Keeps user/assistant turns only and drops the oldest ones until the count
/// and byte caps hold. The newest exchange is always kept.
fn trim(turns: Vec<HistoryTurn>) -> Vec<HistoryTurn> {
    let mut turns: Vec<HistoryTurn> = turns
        .into_iter()
        .filter(|turn| turn.role == "user" || turn.role == "assistant")
        .map(|turn| HistoryTurn {
            role: turn.role,
            content: clip(turn.content),
        })
        .collect();
    let mut total: usize = turns.iter().map(turn_bytes).sum();
    let mut start = 0usize;
    while turns.len() - start > 1 && (turns.len() - start > MAX_TURNS || total > MAX_SESSION_BYTES)
    {
        total = total.saturating_sub(turn_bytes(&turns[start]));
        start += 1;
    }
    let mut kept: Vec<HistoryTurn> = turns.drain(start..).collect();
    // A history that starts with an assistant reply confuses chat completions;
    // drop the orphaned reply so the kept history always opens on a user turn.
    while kept.len() > 1 && kept[0].role == "assistant" {
        kept.remove(0);
    }
    kept
}

/// Collapses whitespace runs and clips to `max_chars` characters, appending an
/// ellipsis only when something was cut.
fn summarize_text(text: &str, max_chars: usize) -> String {
    let mut out = String::new();
    let mut count = 0usize;
    let mut clipped = false;
    for word in text.split_whitespace() {
        let word_chars = word.chars().count();
        if count >= max_chars {
            clipped = true;
            break;
        }
        if !out.is_empty() {
            if count + 1 > max_chars {
                clipped = true;
                break;
            }
            out.push(' ');
            count += 1;
        }
        if count + word_chars > max_chars {
            out.extend(word.chars().take(max_chars - count));
            clipped = true;
            break;
        }
        out.push_str(word);
        count += word_chars;
    }
    if clipped && !out.is_empty() {
        out.push('…');
    }
    out
}

/// Explicit hint first, then the first user message, then a neutral fallback.
fn derive_title(turns: &[HistoryTurn], hint: &str) -> String {
    let title = summarize_text(hint, MAX_TITLE_CHARS);
    if !title.is_empty() {
        return title;
    }
    let from_user = turns
        .iter()
        .find(|turn| turn.role == "user")
        .map(|turn| summarize_text(&turn.content, MAX_TITLE_CHARS))
        .unwrap_or_default();
    if from_user.is_empty() {
        DEFAULT_TITLE.to_string()
    } else {
        from_user
    }
}

fn preview_of(session: &Session) -> String {
    session
        .turns
        .last()
        .map(|turn| summarize_text(&turn.content, MAX_PREVIEW_CHARS))
        .unwrap_or_default()
}

fn summary_of(session: &Session) -> SessionSummary {
    SessionSummary {
        id: session.id.clone(),
        title: session.title.clone(),
        preview: preview_of(session),
        created_at: session.created_at,
        updated_at: session.updated_at,
        turn_count: session.turns.len(),
    }
}

fn normalize_store(store: &mut HistoryFile) {
    let now = now_secs();
    let mut sessions: Vec<Session> = Vec::with_capacity(store.sessions.len());
    for mut session in std::mem::take(&mut store.sessions) {
        session.id = session.id.trim().to_string();
        if session.id.is_empty() || sessions.iter().any(|kept| kept.id == session.id) {
            continue;
        }
        session.turns = trim(std::mem::take(&mut session.turns));
        if session.turns.is_empty() {
            continue;
        }
        if session.created_at <= 0 {
            session.created_at = now;
        }
        if session.updated_at < session.created_at {
            session.updated_at = session.created_at;
        }
        session.title = derive_title(&session.turns, &session.title);
        sessions.push(session);
    }
    // Newest first; the stable sort keeps on-disk order for equal timestamps.
    sessions.sort_by(|left, right| right.updated_at.cmp(&left.updated_at));
    while sessions.len() > MAX_SESSIONS {
        sessions.pop();
    }
    let bytes_of = |session: &Session| session.turns.iter().map(turn_bytes).sum::<usize>();
    let mut total: usize = sessions.iter().map(bytes_of).sum();
    while sessions.len() > 1 && total > MAX_STORE_BYTES {
        if let Some(dropped) = sessions.pop() {
            total = total.saturating_sub(bytes_of(&dropped));
        }
    }
    store.version = FORMAT_VERSION;
    store.updated_at = now;
    store.sessions = sessions;
}

/// Inserts or updates `id`. Returns `None` when the session has no turns left
/// (the caller effectively deleted it).
fn upsert_session(
    store: &mut HistoryFile,
    id: &str,
    title: Option<String>,
    turns: Vec<HistoryTurn>,
) -> Option<SessionSummary> {
    let id = if id.trim().is_empty() {
        new_id()
    } else {
        id.trim().to_string()
    };
    let now = now_secs();
    let previous = store
        .sessions
        .iter()
        .position(|session| session.id == id)
        .map(|index| store.sessions.remove(index));
    let turns = trim(turns);
    if turns.is_empty() {
        normalize_store(store);
        return None;
    }
    let created_at = previous
        .as_ref()
        .map(|session| session.created_at)
        .filter(|value| *value > 0)
        .unwrap_or(now);
    let previous_updated = previous.as_ref().map(|session| session.updated_at).unwrap_or(0);
    let hint = title.unwrap_or_default();
    let resolved_title = if hint.trim().is_empty() {
        previous.map(|session| session.title).unwrap_or_default()
    } else {
        summarize_text(&hint, MAX_TITLE_CHARS)
    };
    let session = Session {
        id: id.clone(),
        title: resolved_title,
        created_at,
        updated_at: now.max(previous_updated),
        turns,
    };
    // Front of the list so this session wins equal-timestamp ordering and is
    // never the one dropped by the size caps below.
    store.sessions.insert(0, session);
    normalize_store(store);
    store.sessions.iter().find(|session| session.id == id).map(summary_of)
}

fn delete_sessions(store: &mut HistoryFile, ids: &[String]) -> bool {
    let before = store.sessions.len();
    store
        .sessions
        .retain(|session| !ids.iter().any(|id| id == &session.id));
    store.sessions.len() != before
}

fn search_summaries(store: &HistoryFile, query: &str) -> Vec<SessionSummary> {
    let needle = query.trim().to_lowercase();
    if needle.is_empty() {
        return store.sessions.iter().map(summary_of).collect();
    }
    let mut results = Vec::new();
    for session in &store.sessions {
        let title_hit = session.title.to_lowercase().contains(&needle);
        let matched_turn = session
            .turns
            .iter()
            .find(|turn| turn.content.to_lowercase().contains(&needle));
        if !title_hit && matched_turn.is_none() {
            continue;
        }
        let mut summary = summary_of(session);
        if !title_hit {
            if let Some(turn) = matched_turn {
                summary.preview = summarize_text(&turn.content, MAX_PREVIEW_CHARS);
            }
        }
        results.push(summary);
    }
    results
}

fn store_from_raw(raw: RawHistory) -> HistoryFile {
    let mut store = HistoryFile::default();
    if let Some(sessions) = raw.sessions {
        store.sessions = sessions;
    } else if let Some(turns) = raw.turns {
        let turns = trim(turns);
        if !turns.is_empty() {
            let at = raw.updated_at;
            store.sessions.push(Session {
                id: format!("legacy-{at}"),
                title: String::new(),
                created_at: at,
                updated_at: at,
                turns,
            });
        }
    }
    normalize_store(&mut store);
    store
}

fn load_store(app: &AppHandle) -> Result<HistoryFile, String> {
    let path = history_path(app)?;
    if !path.exists() {
        return Ok(HistoryFile::default());
    }
    let text =
        fs::read_to_string(&path).map_err(|err| format!("cannot read {}: {err}", path.display()))?;
    let text = text.trim_start_matches('\u{feff}').trim();
    if text.is_empty() {
        return Ok(HistoryFile::default());
    }
    match serde_json::from_str::<RawHistory>(text) {
        Ok(raw) => Ok(store_from_raw(raw)),
        Err(err) => {
            log::warn!("AI history is unreadable, starting empty: {err}");
            Ok(HistoryFile::default())
        }
    }
}

fn save_store(app: &AppHandle, store: &mut HistoryFile) -> Result<(), String> {
    normalize_store(store);
    let path = history_path(app)?;
    let json = serde_json::to_string(store)
        .map_err(|err| format!("cannot serialize AI history: {err}"))?;
    // Atomic replace: a crash mid-write leaves the previous history readable.
    let temp = path.with_extension("json.tmp");
    fs::write(&temp, json).map_err(|err| format!("cannot write {}: {err}", temp.display()))?;
    fs::rename(&temp, &path).map_err(|err| {
        let _ = fs::remove_file(&temp);
        format!("cannot replace {}: {err}", path.display())
    })
}

async fn blocking<T, F>(task: F) -> Result<T, String>
where
    T: Send + 'static,
    F: FnOnce() -> Result<T, String> + Send + 'static,
{
    tauri::async_runtime::spawn_blocking(task)
        .await
        .map_err(|err| format!("history task failed: {err}"))?
}

#[tauri::command]
pub async fn ai_sessions_list(app: AppHandle) -> Result<Vec<SessionSummary>, String> {
    blocking(move || {
        let _guard = lock_history();
        let store = load_store(&app)?;
        Ok(store.sessions.iter().map(summary_of).collect())
    })
    .await
}

#[tauri::command]
pub async fn ai_session_load(app: AppHandle, id: String) -> Result<Vec<HistoryTurn>, String> {
    blocking(move || {
        let _guard = lock_history();
        let store = load_store(&app)?;
        Ok(store
            .sessions
            .into_iter()
            .find(|session| session.id == id)
            .map(|session| session.turns)
            .unwrap_or_default())
    })
    .await
}

#[tauri::command]
pub async fn ai_session_save(
    app: AppHandle,
    id: String,
    title: Option<String>,
    turns: Vec<HistoryTurn>,
) -> Result<Option<SessionSummary>, String> {
    blocking(move || {
        let _guard = lock_history();
        let mut store = load_store(&app)?;
        let summary = upsert_session(&mut store, &id, title, turns);
        save_store(&app, &mut store)?;
        Ok(summary)
    })
    .await
}

#[tauri::command]
pub async fn ai_sessions_delete(
    app: AppHandle,
    ids: Vec<String>,
) -> Result<Vec<SessionSummary>, String> {
    blocking(move || {
        let _guard = lock_history();
        let mut store = load_store(&app)?;
        if delete_sessions(&mut store, &ids) {
            save_store(&app, &mut store)?;
        }
        Ok(store.sessions.iter().map(summary_of).collect())
    })
    .await
}

#[tauri::command]
pub async fn ai_sessions_search(
    app: AppHandle,
    query: String,
) -> Result<Vec<SessionSummary>, String> {
    blocking(move || {
        let _guard = lock_history();
        let store = load_store(&app)?;
        Ok(search_summaries(&store, &query))
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    fn turn(role: &str, content: &str) -> HistoryTurn {
        HistoryTurn {
            role: role.to_string(),
            content: content.to_string(),
        }
    }

    fn session(id: &str, updated_at: i64, turns: Vec<HistoryTurn>) -> Session {
        Session {
            id: id.to_string(),
            title: String::new(),
            created_at: updated_at,
            updated_at,
            turns,
        }
    }

    fn store_with(sessions: Vec<Session>) -> HistoryFile {
        HistoryFile {
            version: FORMAT_VERSION,
            updated_at: 0,
            sessions,
        }
    }

    #[test]
    fn trim_keeps_only_user_and_assistant_turns() {
        let trimmed = trim(vec![
            turn("system", "hidden"),
            turn("user", "hello"),
            turn("assistant", "hi"),
        ]);
        assert_eq!(trimmed.len(), 2);
        assert_eq!(trimmed[0].role, "user");
        assert_eq!(trimmed[1].role, "assistant");
    }

    #[test]
    fn trim_drops_oldest_turns_to_fit_the_turn_cap() {
        let mut turns = Vec::new();
        for index in 0..(MAX_TURNS as i32 * 2) {
            let role = if index % 2 == 0 { "user" } else { "assistant" };
            turns.push(turn(role, &format!("message {index}")));
        }
        let trimmed = trim(turns);
        assert!(trimmed.len() <= MAX_TURNS);
        assert_eq!(
            trimmed.last().map(|t| t.content.clone()),
            Some(format!("message {}", MAX_TURNS as i32 * 2 - 1))
        );
        assert_eq!(trimmed[0].role, "user");
    }

    #[test]
    fn trim_drops_oldest_turns_to_fit_the_byte_cap() {
        let big = "x".repeat(MAX_MESSAGE_BYTES);
        let turns = vec![
            turn("user", "old"),
            turn("assistant", &big),
            turn("user", &big),
            turn("assistant", &big),
        ];
        let trimmed = trim(turns);
        let total: usize = trimmed.iter().map(turn_bytes).sum();
        assert!(total <= MAX_SESSION_BYTES);
        assert_eq!(
            trimmed.last().map(|t| t.content.len()),
            Some(MAX_MESSAGE_BYTES)
        );
    }

    #[test]
    fn clip_respects_utf8_boundaries() {
        let content = "汉".repeat(MAX_MESSAGE_BYTES); // 3 bytes per char
        let clipped = clip(content);
        assert!(clipped.len() <= MAX_MESSAGE_BYTES + '…'.len_utf8());
        assert!(clipped.ends_with('…'));
    }

    #[test]
    fn summarize_text_collapses_whitespace_and_clips() {
        assert_eq!(summarize_text("  hello \n\t world  ", 40), "hello world");
        assert_eq!(summarize_text("abcdef", 3), "abc…");
        assert_eq!(summarize_text("abc", 3), "abc");
        assert_eq!(summarize_text("    ", 3), "");
    }

    #[test]
    fn upsert_creates_session_with_title_from_first_user_message() {
        let mut store = HistoryFile::default();
        let summary = upsert_session(
            &mut store,
            "s1",
            None,
            vec![turn("user", "如何清理 C 盘的临时文件？"), turn("assistant", "可以这样…")],
        )
        .expect("session summary");
        assert_eq!(summary.id, "s1");
        assert_eq!(summary.turn_count, 2);
        assert!(summary.title.starts_with("如何清理"));
        assert_eq!(summary.created_at, summary.updated_at);
        assert_eq!(store.sessions.len(), 1);
    }

    #[test]
    fn upsert_title_hint_wins_and_moves_session_to_front() {
        let mut store = store_with(vec![
            session("newer", 20, vec![turn("user", "newer question")]),
            session("old", 10, vec![turn("user", "old question")]),
        ]);
        let summary = upsert_session(
            &mut store,
            "old",
            Some("路径分析".into()),
            vec![
                turn("user", "old question"),
                turn("assistant", "reply"),
            ],
        )
        .expect("session summary");
        assert_eq!(summary.title, "路径分析");
        assert_eq!(store.sessions.len(), 2);
        assert_eq!(store.sessions[0].id, "old");
        assert_eq!(store.sessions[0].turns.len(), 2);
        // A later save without a hint keeps the existing title.
        let kept = upsert_session(&mut store, "old", None, vec![turn("user", "follow-up")])
            .expect("session summary");
        assert_eq!(kept.title, "路径分析");
        assert_eq!(kept.turn_count, 1);
    }

    #[test]
    fn upsert_without_turns_removes_the_session() {
        let mut store = store_with(vec![session("a", 10, vec![turn("user", "hello")])]);
        let summary = upsert_session(&mut store, "a", None, Vec::new());
        assert!(summary.is_none());
        assert!(store.sessions.is_empty());
        // Trimming everything away behaves the same way.
        let summary = upsert_session(&mut store, "a", None, vec![turn("system", "hidden")]);
        assert!(summary.is_none());
        assert!(store.sessions.is_empty());
    }

    #[test]
    fn normalize_caps_session_count_by_dropping_oldest() {
        let total = MAX_SESSIONS as i64 + 5;
        let mut sessions: Vec<Session> = (0..total)
            .map(|index| {
                session(
                    &format!("s{index}"),
                    1000 + index,
                    vec![turn("user", &format!("q{index}"))],
                )
            })
            .collect();
        sessions.reverse();
        let mut store = store_with(sessions);
        normalize_store(&mut store);
        assert_eq!(store.sessions.len(), MAX_SESSIONS);
        assert_eq!(
            store.sessions.first().map(|s| s.id.clone()),
            Some(format!("s{}", total - 1))
        );
        assert!(store.sessions.iter().all(|s| s.id != "s0"));
    }

    #[test]
    fn normalize_caps_total_store_bytes() {
        let big = "x".repeat(MAX_MESSAGE_BYTES);
        let mut sessions = Vec::new();
        for index in 0..8 {
            let turns = vec![
                turn("user", &big),
                turn("assistant", &big),
                turn("user", &big),
                turn("assistant", &big),
            ];
            sessions.push(session(&format!("s{index}"), 100 + index, turns));
        }
        let mut store = store_with(sessions);
        normalize_store(&mut store);
        let total: usize = store
            .sessions
            .iter()
            .flat_map(|session| session.turns.iter())
            .map(turn_bytes)
            .sum();
        assert!(total <= MAX_STORE_BYTES, "total {total} exceeds cap");
        assert!(store.sessions.len() < 8 && !store.sessions.is_empty());
        assert_eq!(store.sessions.first().map(|s| s.id.clone()), Some("s7".to_string()));
    }

    #[test]
    fn normalize_drops_empty_duplicate_and_untitled_edge_cases() {
        let mut store = store_with(vec![
            session("", 1, vec![turn("user", "empty id")]),
            session("a", 2, vec![turn("user", "first")]),
            session("a", 3, vec![turn("user", "duplicate")]),
            session("b", 4, vec![turn("user", "   ")]),
            session("c", 5, vec![turn("system", "only system")]),
        ]);
        normalize_store(&mut store);
        assert_eq!(store.sessions.len(), 2);
        let titles: Vec<&str> = store.sessions.iter().map(|s| s.title.as_str()).collect();
        assert!(titles.contains(&"first"));
        // Whitespace-only and system-only sessions fall back to the neutral title.
        assert!(titles.contains(&DEFAULT_TITLE));
    }

    #[test]
    fn search_matches_title_and_content() {
        let mut store = store_with(vec![
            session("c", 10, vec![turn("user", "other topic")]),
            session("b", 20, vec![
                turn("user", "如何清理 D 盘"),
                turn("assistant", "这里包含 特别关键字 的报告"),
            ]),
            session("a", 30, vec![turn("user", "如何清理 C 盘")]),
        ]);
        normalize_store(&mut store);

        let hits = search_summaries(&store, "C 盘");
        assert_eq!(
            hits.iter().map(|s| s.id.as_str()).collect::<Vec<_>>(),
            vec!["a"]
        );

        // Content-only match returns that turn's snippet as the preview.
        let hits = search_summaries(&store, "特别关键字");
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].id, "b");
        assert!(hits[0].preview.contains("特别关键字"));

        // Case-insensitive matching on ASCII text.
        let hits = search_summaries(&store, "OTHER TOPIC");
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].id, "c");

        // Empty query returns everything, newest first.
        let all = search_summaries(&store, "   ");
        assert_eq!(
            all.iter().map(|s| s.id.as_str()).collect::<Vec<_>>(),
            vec!["a", "b", "c"]
        );
    }

    #[test]
    fn legacy_single_history_is_migrated() {
        let raw: RawHistory = serde_json::from_str(
            r#"{"updatedAt":1700000000,"turns":[{"role":"user","content":"旧问题"},{"role":"assistant","content":"旧回答"}]}"#,
        )
        .expect("legacy json");
        let store = store_from_raw(raw);
        assert_eq!(store.sessions.len(), 1);
        assert_eq!(store.sessions[0].id, "legacy-1700000000");
        assert_eq!(store.sessions[0].turns.len(), 2);
        assert!(store.sessions[0].title.contains("旧问题"));
        assert_eq!(store.version, FORMAT_VERSION);
    }

    #[test]
    fn delete_removes_only_requested_sessions() {
        let mut store = store_with(vec![
            session("a", 3, vec![turn("user", "a")]),
            session("b", 2, vec![turn("user", "b")]),
            session("c", 1, vec![turn("user", "c")]),
        ]);
        normalize_store(&mut store);
        assert!(delete_sessions(&mut store, &["b".into(), "missing".into()]));
        let ids: Vec<&str> = store.sessions.iter().map(|s| s.id.as_str()).collect();
        assert_eq!(ids, vec!["a", "c"]);
        assert!(!delete_sessions(&mut store, &["missing".into()]));
    }
}
