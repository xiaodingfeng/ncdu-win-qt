//! Space-change snapshots: periodic per-volume summaries of directory and
//! extension usage plus the comparison between any two saved snapshots.
//!
//! A snapshot is derived from the resident MFT index, so taking one never
//! walks the file system. Two files are written per snapshot under
//! `app_data_dir()/snapshots`: `meta-<id>.json` (small metadata) and
//! `data-<id>.json.gz` (gzip-compressed directory/extension/category totals).

use std::collections::{HashMap, HashSet};
use std::fs;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};

use flate2::read::GzDecoder;
use flate2::write::GzEncoder;
use flate2::Compression;
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};

use crate::index::builder::now_secs;
use crate::index::model::Index;
use crate::index::store::{normalize_volume, IndexStore};
use crate::overview::category_of_ext;

/// Largest directories kept in a snapshot (big directories are never missed).
const TOP_DIRS: usize = 15_000;
/// Largest non-root files kept in a snapshot.
const TOP_FILES: usize = 20_000;
/// Files directly under the volume root are always kept (up to this cap) so
/// root-level additions such as pagefile.sys are never missed, whatever their
/// size.
const MAX_ROOT_FILES: usize = 5_000;
/// Largest extensions kept in a snapshot.
const TOP_EXTS: usize = 200;
/// Root-level file differences returned by a comparison.
const MAX_ROOT_FILE_CHANGES: usize = 150;
/// Directory differences returned by one level of a comparison.
const MAX_DIR_CHANGES: usize = 150;
/// Directory differences returned when drilling into one directory.
const MAX_CHILD_CHANGES: usize = 500;
/// File differences returned when drilling into one directory.
const MAX_CHILD_FILE_CHANGES: usize = 500;
/// Extension differences returned by a comparison.
const MAX_EXT_CHANGES: usize = 20;
const CATEGORY_COUNT: usize = 9;
/// Safety bound for walking parent chains of a corrupt index.
const MAX_ANCESTOR_STEPS: usize = 512;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SnapshotMeta {
    pub id: String,
    pub volume: String,
    pub label: String,
    /// Unix seconds.
    pub created_at: i64,
    /// Unix milliseconds. Zero for metadata written before this field existed.
    #[serde(default)]
    pub created_at_ms: i64,
    pub total_bytes: u64,
    pub file_count: u64,
    pub dir_count: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DirUsage {
    pub path: String,
    pub bytes: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExtUsage {
    /// Lower-case extension without the leading dot; empty means no extension.
    pub ext: String,
    pub bytes: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FileUsage {
    pub path: String,
    pub bytes: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SnapshotData {
    pub volume: String,
    pub total_bytes: u64,
    pub dirs: Vec<DirUsage>,
    pub exts: Vec<ExtUsage>,
    pub categories: [u64; CATEGORY_COUNT],
    /// Files are optional so snapshots written before file tracking existed
    /// still load (they simply report no file-level changes).
    #[serde(default)]
    pub files: Vec<FileUsage>,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DirChange {
    pub path: String,
    pub before: u64,
    pub after: u64,
    pub delta: i64,
    /// One of `grown`, `new`, `shrunk`, `removed`.
    pub kind: String,
    /// Whether at least one direct child directory also changed, meaning the
    /// UI can drill into this row for a deeper breakdown.
    pub drillable: bool,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct FileChange {
    pub path: String,
    pub before: u64,
    pub after: u64,
    pub delta: i64,
    /// One of `grown`, `new`, `shrunk`, `removed`.
    pub kind: String,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ExtChange {
    /// Lower-case extension without the leading dot; empty means no extension.
    pub ext: String,
    pub before: u64,
    pub after: u64,
    pub delta: i64,
    /// One of `grown`, `new`, `shrunk`, `removed`.
    pub kind: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CompareResponse {
    pub a: SnapshotMeta,
    pub b: SnapshotMeta,
    pub total_change: i64,
    pub growth_bytes: u64,
    pub new_bytes: u64,
    pub shrink_bytes: u64,
    pub removed_bytes: u64,
    pub dir_changes: Vec<DirChange>,
    /// Changed files directly under the volume root.
    pub files: Vec<FileChange>,
    pub ext_changes: Vec<ExtChange>,
    pub categories_a: [u64; CATEGORY_COUNT],
    pub categories_b: [u64; CATEGORY_COUNT],
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ChildrenResponse {
    pub dirs: Vec<DirChange>,
    pub files: Vec<FileChange>,
}

// ---------------------------------------------------------------------------
// Aggregation
// ---------------------------------------------------------------------------

/// Sums every live file into all of its ancestor directories. The returned
/// slice is indexed by slot; file slots stay at zero, directory slots hold
/// their full subtree usage and slot 0 holds the volume total.
pub(crate) fn subtree_totals(index: &Index) -> Vec<u64> {
    let n = index.len();
    let mut totals = vec![0u64; n];
    if n == 0 {
        return totals;
    }
    for slot in 0..n {
        let idx = slot as u32;
        if !index.is_live(idx) || index.is_dir(idx) {
            continue;
        }
        let size = index.sizes[slot];
        if size == 0 {
            continue;
        }
        let mut current = slot;
        let mut steps = 0usize;
        loop {
            let parent = index.parents.get(current).copied().unwrap_or(u32::MAX);
            if parent == u32::MAX || parent as usize >= n || parent as usize == current {
                break;
            }
            let target = parent as usize;
            totals[target] = totals[target].saturating_add(size);
            current = target;
            steps += 1;
            if steps > MAX_ANCESTOR_STEPS {
                break;
            }
        }
    }
    totals
}

/// Builds the snapshot metadata and compact data from a resident index.
pub(crate) fn summarize_index(index: &Index, id: String, label: String) -> (SnapshotMeta, SnapshotData) {
    let _probe = crate::memprobe::span("snapshot.summarize");
    let n = index.len();
    let totals = subtree_totals(index);
    let total_bytes = totals.first().copied().unwrap_or(0);

    let mut file_count = 0u64;
    let mut dir_count = 0u64;
    let mut dir_slots: Vec<(u32, u64)> = Vec::new();
    let mut file_slots: Vec<(u32, u64)> = Vec::new();
    let mut root_file_slots: Vec<(u32, u64)> = Vec::new();
    let mut ext_totals = vec![0u64; index.exts.len()];
    let mut categories = [0u64; CATEGORY_COUNT];
    // Bucket each interned extension once instead of allocating per file.
    let ext_categories: Vec<usize> = index
        .exts
        .iter()
        .map(|ext| category_of_ext(ext))
        .collect();

    for slot in 0..n {
        let idx = slot as u32;
        if !index.is_live(idx) || index.name(idx).is_empty() {
            continue;
        }
        if index.is_dir(idx) {
            dir_count += 1;
            // Slot 0 is the volume root; its total lives in metadata.
            if slot != 0 {
                dir_slots.push((idx, totals[slot]));
            }
            continue;
        }
        file_count += 1;
        let size = index.sizes[slot];
        if size > 0 {
            let parent = index.parents.get(slot).copied().unwrap_or(u32::MAX);
            if parent == 0 {
                root_file_slots.push((idx, size));
            } else {
                file_slots.push((idx, size));
            }
        }
        let ext_id = index.ext_ids[slot] as usize;
        if let Some(total) = ext_totals.get_mut(ext_id) {
            *total = total.saturating_add(size);
        }
        let category = ext_categories
            .get(ext_id)
            .copied()
            .unwrap_or(CATEGORY_COUNT - 1);
        categories[category] = categories[category].saturating_add(size);
    }

    dir_slots.sort_unstable_by(|left, right| right.1.cmp(&left.1).then_with(|| left.0.cmp(&right.0)));
    dir_slots.truncate(TOP_DIRS);
    let dirs: Vec<DirUsage> = dir_slots
        .into_iter()
        .map(|(slot, bytes)| DirUsage {
            path: index.path_of(slot),
            bytes,
        })
        .collect();

    // Keep the largest files plus every file sitting directly in the volume
    // root, so changes such as a newly created pagefile.sys are always visible
    // without drilling into any directory.
    file_slots
        .sort_unstable_by(|left, right| right.1.cmp(&left.1).then_with(|| left.0.cmp(&right.0)));
    file_slots.truncate(TOP_FILES);
    root_file_slots
        .sort_unstable_by(|left, right| right.1.cmp(&left.1).then_with(|| left.0.cmp(&right.0)));
    root_file_slots.truncate(MAX_ROOT_FILES);
    let mut files: Vec<FileUsage> = root_file_slots
        .into_iter()
        .chain(file_slots)
        .map(|(slot, bytes)| FileUsage {
            path: index.path_of(slot),
            bytes,
        })
        .collect();
    files.sort_unstable_by(|left, right| {
        right
            .bytes
            .cmp(&left.bytes)
            .then_with(|| left.path.cmp(&right.path))
    });

    let mut ext_order: Vec<(usize, u64)> = ext_totals
        .into_iter()
        .enumerate()
        .filter(|(_, bytes)| *bytes > 0)
        .collect();
    ext_order.sort_unstable_by(|left, right| right.1.cmp(&left.1).then_with(|| left.0.cmp(&right.0)));
    ext_order.truncate(TOP_EXTS);
    let exts: Vec<ExtUsage> = ext_order
        .into_iter()
        .filter_map(|(ext_id, bytes)| {
            index.exts.get(ext_id).map(|ext| ExtUsage {
                ext: ext.clone(),
                bytes,
            })
        })
        .collect();

    let meta = SnapshotMeta {
        id,
        volume: index.volume.clone(),
        label,
        created_at: now_secs(),
        created_at_ms: now_millis(),
        total_bytes,
        file_count,
        dir_count,
    };
    let data = SnapshotData {
        volume: index.volume.clone(),
        total_bytes,
        dirs,
        exts,
        categories,
        files,
    };
    (meta, data)
}

// ---------------------------------------------------------------------------
// Comparison
// ---------------------------------------------------------------------------

fn now_millis() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|value| value.as_millis() as i64)
        .unwrap_or(0)
}

fn signed_delta(before: u64, after: u64) -> i64 {
    if after >= before {
        (after - before).min(i64::MAX as u64) as i64
    } else {
        -((before - after).min(i64::MAX as u64) as i64)
    }
}

fn change_kind(before: u64, after: u64) -> &'static str {
    if before == 0 {
        "new"
    } else if after == 0 {
        "removed"
    } else if after > before {
        "grown"
    } else {
        "shrunk"
    }
}

/// Parent directory of a normalized path key, or `None` at the volume root.
fn parent_key(path: &str) -> Option<&str> {
    let trimmed = path.trim_end_matches('\\');
    let index = trimmed.rfind('\\')?;
    if index < 3 {
        None
    } else {
        Some(&path[..index])
    }
}

struct DirPair {
    display: String,
    before: u64,
    after: u64,
}

struct FilePair {
    display: String,
    before: u64,
    after: u64,
}

/// Full diff between two snapshots: every directory and file seen in either
/// side plus the changed directory keys and the directories that have changed
/// direct children (directory or file) — the rows that can be drilled into.
struct DirDiff {
    pairs: HashMap<String, DirPair>,
    files: HashMap<String, FilePair>,
    changed: HashSet<String>,
    parents_with_changed_children: HashSet<String>,
}

fn build_dir_diff(data_a: &SnapshotData, data_b: &SnapshotData) -> DirDiff {
    // Keys are ASCII-lowercased so Windows path casing never produces
    // phantom new/removed rows.
    let mut pairs: HashMap<String, DirPair> =
        HashMap::with_capacity(data_a.dirs.len().max(data_b.dirs.len()));
    for dir in &data_a.dirs {
        pairs.insert(
            dir.path.to_ascii_lowercase(),
            DirPair {
                display: dir.path.clone(),
                before: dir.bytes,
                after: 0,
            },
        );
    }
    for dir in &data_b.dirs {
        let key = dir.path.to_ascii_lowercase();
        match pairs.get_mut(&key) {
            Some(pair) => {
                pair.after = dir.bytes;
                if dir.bytes > 0 {
                    pair.display = dir.path.clone();
                }
            }
            None => {
                pairs.insert(
                    key,
                    DirPair {
                        display: dir.path.clone(),
                        before: 0,
                        after: dir.bytes,
                    },
                );
            }
        }
    }

    let mut files: HashMap<String, FilePair> =
        HashMap::with_capacity(data_a.files.len().max(data_b.files.len()));
    for file in &data_a.files {
        files.insert(
            file.path.to_ascii_lowercase(),
            FilePair {
                display: file.path.clone(),
                before: file.bytes,
                after: 0,
            },
        );
    }
    for file in &data_b.files {
        let key = file.path.to_ascii_lowercase();
        match files.get_mut(&key) {
            Some(pair) => {
                pair.after = file.bytes;
                if file.bytes > 0 {
                    pair.display = file.path.clone();
                }
            }
            None => {
                files.insert(
                    key,
                    FilePair {
                        display: file.path.clone(),
                        before: 0,
                        after: file.bytes,
                    },
                );
            }
        }
    }

    let changed: HashSet<String> = pairs
        .iter()
        .filter(|(_, pair)| pair.before != pair.after)
        .map(|(key, _)| key.clone())
        .collect();

    let mut parents_with_changed_children: HashSet<String> = HashSet::new();
    for key in &changed {
        if let Some(parent) = parent_key(key) {
            if pairs.contains_key(parent) {
                parents_with_changed_children.insert(parent.to_string());
            }
        }
    }
    for (key, pair) in &files {
        if pair.before == pair.after {
            continue;
        }
        if let Some(parent) = parent_key(key) {
            if pairs.contains_key(parent) {
                parents_with_changed_children.insert(parent.to_string());
            }
        }
    }

    DirDiff {
        pairs,
        files,
        changed,
        parents_with_changed_children,
    }
}

fn sort_dir_changes(items: &mut [DirChange]) {
    items.sort_unstable_by(|left, right| {
        right
            .delta
            .unsigned_abs()
            .cmp(&left.delta.unsigned_abs())
            .then_with(|| left.path.to_ascii_lowercase().cmp(&right.path.to_ascii_lowercase()))
    });
}

fn sort_file_changes(items: &mut [FileChange]) {
    items.sort_unstable_by(|left, right| {
        right
            .delta
            .unsigned_abs()
            .cmp(&left.delta.unsigned_abs())
            .then_with(|| left.path.to_ascii_lowercase().cmp(&right.path.to_ascii_lowercase()))
    });
}

pub(crate) fn compare_data(
    a: SnapshotMeta,
    b: SnapshotMeta,
    data_a: &SnapshotData,
    data_b: &SnapshotData,
) -> CompareResponse {
    let total_change = signed_delta(a.total_bytes, b.total_bytes);
    let diff = build_dir_diff(data_a, data_b);

    let mut dir_changes: Vec<DirChange> = Vec::new();
    let mut growth_bytes = 0u64;
    let mut new_bytes = 0u64;
    let mut shrink_bytes = 0u64;
    let mut removed_bytes = 0u64;

    for (key, pair) in &diff.pairs {
        if pair.before == pair.after {
            continue;
        }
        // Only keep the top-most changed directory: a changed ancestor already
        // accounts for all of its descendants, so keeping both would double
        // count. Nested changes are still reachable by drilling down.
        let mut covered = false;
        let mut ancestor = parent_key(key);
        while let Some(parent) = ancestor {
            if diff.changed.contains(parent) {
                covered = true;
                break;
            }
            ancestor = parent_key(parent);
        }
        if covered {
            continue;
        }
        let kind = change_kind(pair.before, pair.after);
        match kind {
            "new" => new_bytes = new_bytes.saturating_add(pair.after),
            "removed" => removed_bytes = removed_bytes.saturating_add(pair.before),
            "grown" => growth_bytes = growth_bytes.saturating_add(pair.after - pair.before),
            "shrunk" => shrink_bytes = shrink_bytes.saturating_add(pair.before - pair.after),
            _ => {}
        }
        dir_changes.push(DirChange {
            path: pair.display.clone(),
            before: pair.before,
            after: pair.after,
            delta: signed_delta(pair.before, pair.after),
            kind: kind.to_string(),
            drillable: diff.parents_with_changed_children.contains(key),
        });
    }
    sort_dir_changes(&mut dir_changes);
    dir_changes.truncate(MAX_DIR_CHANGES);

    // Files directly under the volume root are not covered by any directory
    // row, so the root level lists them next to the top-level directories.
    let mut files: Vec<FileChange> = diff
        .files
        .iter()
        .filter(|(key, pair)| pair.before != pair.after && parent_key(key.as_str()).is_none())
        .map(|(_, pair)| FileChange {
            path: pair.display.clone(),
            before: pair.before,
            after: pair.after,
            delta: signed_delta(pair.before, pair.after),
            kind: change_kind(pair.before, pair.after).to_string(),
        })
        .collect();
    sort_file_changes(&mut files);
    files.truncate(MAX_ROOT_FILE_CHANGES);

    let mut ext_pairs: HashMap<String, (u64, u64)> = HashMap::new();
    for item in &data_a.exts {
        let pair = ext_pairs.entry(item.ext.to_ascii_lowercase()).or_insert((0, 0));
        pair.0 = item.bytes;
    }
    for item in &data_b.exts {
        let pair = ext_pairs.entry(item.ext.to_ascii_lowercase()).or_insert((0, 0));
        pair.1 = item.bytes;
    }
    let mut ext_changes: Vec<ExtChange> = ext_pairs
        .into_iter()
        .filter_map(|(ext, (before, after))| {
            if before == after {
                return None;
            }
            Some(ExtChange {
                ext,
                before,
                after,
                delta: signed_delta(before, after),
                kind: change_kind(before, after).to_string(),
            })
        })
        .collect();
    ext_changes.sort_unstable_by(|left, right| {
        right
            .delta
            .unsigned_abs()
            .cmp(&left.delta.unsigned_abs())
            .then_with(|| left.ext.cmp(&right.ext))
    });
    ext_changes.truncate(MAX_EXT_CHANGES);

    CompareResponse {
        a,
        b,
        total_change,
        growth_bytes,
        new_bytes,
        shrink_bytes,
        removed_bytes,
        dir_changes,
        files,
        ext_changes,
        categories_a: data_a.categories,
        categories_b: data_b.categories,
    }
}

/// Changed direct children of `parent` between two snapshot data sets: both
/// subdirectories and files. Paths are matched case-insensitively, and each
/// child directory reports whether it can be drilled into further.
pub(crate) fn children_changes(
    data_a: &SnapshotData,
    data_b: &SnapshotData,
    parent: &str,
) -> ChildrenResponse {
    let parent = parent.trim_end_matches('\\').to_ascii_lowercase();
    if parent.is_empty() {
        return ChildrenResponse {
            dirs: Vec::new(),
            files: Vec::new(),
        };
    }
    let diff = build_dir_diff(data_a, data_b);

    let mut dirs: Vec<DirChange> = diff
        .pairs
        .iter()
        .filter(|(key, pair)| {
            pair.before != pair.after && parent_key(key.as_str()) == Some(parent.as_str())
        })
        .map(|(key, pair)| DirChange {
            path: pair.display.clone(),
            before: pair.before,
            after: pair.after,
            delta: signed_delta(pair.before, pair.after),
            kind: change_kind(pair.before, pair.after).to_string(),
            drillable: diff.parents_with_changed_children.contains(key),
        })
        .collect();
    sort_dir_changes(&mut dirs);
    dirs.truncate(MAX_CHILD_CHANGES);

    let mut files: Vec<FileChange> = diff
        .files
        .iter()
        .filter(|(key, pair)| {
            pair.before != pair.after && parent_key(key.as_str()) == Some(parent.as_str())
        })
        .map(|(_, pair)| FileChange {
            path: pair.display.clone(),
            before: pair.before,
            after: pair.after,
            delta: signed_delta(pair.before, pair.after),
            kind: change_kind(pair.before, pair.after).to_string(),
        })
        .collect();
    sort_file_changes(&mut files);
    files.truncate(MAX_CHILD_FILE_CHANGES);

    ChildrenResponse { dirs, files }
}

// ---------------------------------------------------------------------------
// Storage
// ---------------------------------------------------------------------------

fn write_lock() -> &'static Mutex<()> {
    static LOCK: OnceLock<Mutex<()>> = OnceLock::new();
    LOCK.get_or_init(|| Mutex::new(()))
}

fn snapshots_dir(app: &AppHandle) -> Result<PathBuf, String> {
    let base = app
        .path()
        .app_data_dir()
        .map_err(|err| format!("application data folder is unavailable: {err}"))?;
    Ok(base.join("snapshots"))
}

fn meta_path(dir: &Path, id: &str) -> PathBuf {
    dir.join(format!("meta-{id}.json"))
}

fn data_path(dir: &Path, id: &str) -> PathBuf {
    dir.join(format!("data-{id}.json.gz"))
}

fn valid_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 80
        && id
            .chars()
            .all(|value| value.is_ascii_alphanumeric() || value == '-')
}

fn next_id(dir: &Path, volume: &str) -> String {
    let base = format!("{volume}-{}", now_secs());
    let taken = |candidate: &str| {
        meta_path(dir, candidate).exists() || data_path(dir, candidate).exists()
    };
    if !taken(&base) {
        return base;
    }
    for suffix in 1..10_000 {
        let candidate = format!("{base}-{suffix}");
        if !taken(&candidate) {
            return candidate;
        }
    }
    format!("{base}-{}", std::process::id())
}

fn write_atomic(path: &Path, bytes: &[u8]) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|err| format!("cannot create snapshot folder: {err}"))?;
    }
    let mut temp_name = path.as_os_str().to_os_string();
    temp_name.push(".tmp");
    let temp = PathBuf::from(temp_name);
    let written = (|| -> std::io::Result<()> {
        let mut file = fs::File::create(&temp)?;
        file.write_all(bytes)?;
        file.sync_all()?;
        Ok(())
    })();
    if let Err(err) = written {
        let _ = fs::remove_file(&temp);
        return Err(format!("cannot write snapshot: {err}"));
    }
    if let Err(err) = fs::rename(&temp, path) {
        let _ = fs::remove_file(&temp);
        return Err(format!("cannot finalize snapshot: {err}"));
    }
    Ok(())
}

fn encode_gzip(data: &SnapshotData) -> Result<Vec<u8>, String> {
    let json = serde_json::to_vec(data)
        .map_err(|err| format!("cannot encode snapshot data: {err}"))?;
    let mut encoder = GzEncoder::new(Vec::new(), Compression::default());
    encoder
        .write_all(&json)
        .map_err(|err| format!("cannot compress snapshot data: {err}"))?;
    encoder
        .finish()
        .map_err(|err| format!("cannot compress snapshot data: {err}"))
}

fn decode_gzip(bytes: &[u8]) -> Result<SnapshotData, String> {
    let mut decoder = GzDecoder::new(bytes);
    let mut json = Vec::new();
    decoder
        .read_to_end(&mut json)
        .map_err(|err| format!("snapshot data is corrupted: {err}"))?;
    serde_json::from_slice(&json).map_err(|err| format!("snapshot data is invalid: {err}"))
}

fn read_meta(path: &Path) -> Result<SnapshotMeta, String> {
    let bytes = fs::read(path).map_err(|err| format!("snapshot metadata is unavailable: {err}"))?;
    serde_json::from_slice(&bytes).map_err(|err| format!("snapshot metadata is invalid: {err}"))
}

fn read_data(dir: &Path, id: &str) -> Result<SnapshotData, String> {
    let bytes = fs::read(data_path(dir, id))
        .map_err(|err| format!("snapshot data is unavailable: {err}"))?;
    decode_gzip(&bytes)
}

fn list_in(dir: &Path, volume: Option<&str>) -> Vec<SnapshotMeta> {
    let mut items = Vec::new();
    let Ok(entries) = fs::read_dir(dir) else {
        return items;
    };
    for entry in entries.flatten() {
        let file_name = entry.file_name();
        let Some(file_name) = file_name.to_str() else {
            continue;
        };
        let Some(id) = file_name
            .strip_prefix("meta-")
            .and_then(|rest| rest.strip_suffix(".json"))
        else {
            continue;
        };
        if !valid_id(id) {
            continue;
        }
        let Ok(bytes) = fs::read(entry.path()) else {
            continue;
        };
        let Ok(meta) = serde_json::from_slice::<SnapshotMeta>(&bytes) else {
            continue;
        };
        if let Some(volume) = volume {
            if !meta.volume.eq_ignore_ascii_case(volume) {
                continue;
            }
        }
        items.push(meta);
    }
    items.sort_by(|left, right| {
        right
            .created_at
            .cmp(&left.created_at)
            .then_with(|| right.created_at_ms.cmp(&left.created_at_ms))
            .then_with(|| right.id.cmp(&left.id))
    });
    items
}

fn delete_in(dir: &Path, id: &str) -> Result<(), String> {
    if !valid_id(id) {
        return Err("invalid snapshot id".to_string());
    }
    let meta = meta_path(dir, id);
    let data = data_path(dir, id);
    let mut removed = false;
    for path in [&meta, &data] {
        if path.exists() {
            fs::remove_file(path)
                .map_err(|err| format!("cannot delete snapshot: {err}"))?;
            removed = true;
        }
    }
    if !removed {
        return Err("snapshot not found".to_string());
    }
    Ok(())
}

fn delete_all_in(dir: &Path, volume: Option<&str>) -> Result<usize, String> {
    let items = list_in(dir, volume);
    let mut removed = 0usize;
    for item in items {
        delete_in(dir, &item.id)?;
        removed += 1;
    }
    Ok(removed)
}

// ---------------------------------------------------------------------------
// Command implementations
// ---------------------------------------------------------------------------

fn take_snapshot(app: &AppHandle, volume: &str, label: Option<String>) -> Result<SnapshotMeta, String> {
    let volume = normalize_volume(volume);
    let Some(handle) = app.state::<IndexStore>().index_for(&volume) else {
        return Err("index_missing".to_string());
    };
    let label: String = label.unwrap_or_default().trim().chars().take(60).collect();
    let dir = snapshots_dir(app)?;
    fs::create_dir_all(&dir).map_err(|err| format!("cannot create snapshot folder: {err}"))?;

    let guard = write_lock().lock().unwrap_or_else(|err| err.into_inner());
    let id = next_id(&dir, &volume);
    let (meta, data) = {
        let index = handle
            .read()
            .map_err(|_| "index is unavailable".to_string())?;
        summarize_index(&index, id, label)
    };
    let data_bytes = encode_gzip(&data)?;
    let meta_bytes = serde_json::to_vec_pretty(&meta)
        .map_err(|err| format!("cannot encode snapshot metadata: {err}"))?;
    let data_file = data_path(&dir, &meta.id);
    write_atomic(&data_file, &data_bytes)?;
    // The metadata file is written last so a snapshot only becomes visible
    // after its data file is complete.
    if let Err(err) = write_atomic(&meta_path(&dir, &meta.id), &meta_bytes) {
        let _ = fs::remove_file(&data_file);
        drop(guard);
        return Err(err);
    }
    drop(guard);
    log::info!(
        "snapshot saved: {} ({} bytes, {} files, {} dirs)",
        meta.id,
        meta.total_bytes,
        meta.file_count,
        meta.dir_count
    );
    Ok(meta)
}

fn list_snapshots(app: &AppHandle, volume: Option<String>) -> Result<Vec<SnapshotMeta>, String> {
    let dir = snapshots_dir(app)?;
    let filter = volume
        .map(|value| normalize_volume(&value))
        .filter(|value| !value.is_empty());
    Ok(list_in(&dir, filter.as_deref()))
}

fn compare_snapshots(app: &AppHandle, a_id: &str, b_id: &str) -> Result<CompareResponse, String> {
    if !valid_id(a_id) || !valid_id(b_id) {
        return Err("invalid snapshot id".to_string());
    }
    let dir = snapshots_dir(app)?;
    let a = read_meta(&meta_path(&dir, a_id))?;
    let b = read_meta(&meta_path(&dir, b_id))?;
    let data_a = read_data(&dir, a_id)?;
    let data_b = read_data(&dir, b_id)?;
    Ok(compare_data(a, b, &data_a, &data_b))
}

fn child_snapshots(
    app: &AppHandle,
    a_id: &str,
    b_id: &str,
    path: &str,
) -> Result<ChildrenResponse, String> {
    if !valid_id(a_id) || !valid_id(b_id) {
        return Err("invalid snapshot id".to_string());
    }
    let dir = snapshots_dir(app)?;
    let data_a = read_data(&dir, a_id)?;
    let data_b = read_data(&dir, b_id)?;
    Ok(children_changes(&data_a, &data_b, path))
}

fn delete_snapshot(app: &AppHandle, id: &str) -> Result<(), String> {
    let dir = snapshots_dir(app)?;
    let guard = write_lock().lock().unwrap_or_else(|err| err.into_inner());
    let result = delete_in(&dir, id);
    drop(guard);
    result
}

fn delete_all_snapshots(app: &AppHandle, volume: Option<String>) -> Result<usize, String> {
    let dir = snapshots_dir(app)?;
    let filter = volume
        .map(|value| normalize_volume(&value))
        .filter(|value| !value.is_empty());
    let guard = write_lock().lock().unwrap_or_else(|err| err.into_inner());
    let result = delete_all_in(&dir, filter.as_deref());
    drop(guard);
    result
}

// ---------------------------------------------------------------------------
// Tauri commands
// ---------------------------------------------------------------------------

#[tauri::command]
pub async fn snapshot_take(
    app: AppHandle,
    volume: String,
    label: Option<String>,
) -> Result<SnapshotMeta, String> {
    tauri::async_runtime::spawn_blocking(move || take_snapshot(&app, &volume, label))
        .await
        .map_err(|err| format!("snapshot task failed: {err}"))?
}

#[tauri::command]
pub async fn snapshot_list(
    app: AppHandle,
    volume: Option<String>,
) -> Result<Vec<SnapshotMeta>, String> {
    tauri::async_runtime::spawn_blocking(move || list_snapshots(&app, volume))
        .await
        .map_err(|err| format!("snapshot task failed: {err}"))?
}

#[tauri::command]
pub async fn snapshot_compare(
    app: AppHandle,
    a: String,
    b: String,
) -> Result<CompareResponse, String> {
    tauri::async_runtime::spawn_blocking(move || compare_snapshots(&app, &a, &b))
        .await
        .map_err(|err| format!("snapshot task failed: {err}"))?
}

#[tauri::command]
pub async fn snapshot_delete(app: AppHandle, id: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || delete_snapshot(&app, &id))
        .await
        .map_err(|err| format!("snapshot task failed: {err}"))?
}

#[tauri::command]
pub async fn snapshot_children(
    app: AppHandle,
    a: String,
    b: String,
    path: String,
) -> Result<ChildrenResponse, String> {
    tauri::async_runtime::spawn_blocking(move || child_snapshots(&app, &a, &b, &path))
        .await
        .map_err(|err| format!("snapshot task failed: {err}"))?
}

#[tauri::command]
pub async fn snapshot_delete_all(
    app: AppHandle,
    volume: Option<String>,
) -> Result<usize, String> {
    tauri::async_runtime::spawn_blocking(move || delete_all_snapshots(&app, volume))
        .await
        .map_err(|err| format!("snapshot task failed: {err}"))?
}

#[cfg(test)]
mod tests {
    use super::*;

    const ATTR_DIR: u32 = 0x10;

    fn sample_index() -> Index {
        let mut index = Index::new("C");
        let users = index.push_entry(10, 0, "Users", ATTR_DIR, 0, 0);
        let docs = index.push_entry(11, users, "docs", ATTR_DIR, 0, 0);
        index.push_entry(12, docs, "a.txt", 0, 100, 0);
        index.push_entry(13, docs, "b.mp4", 0, 900, 0);
        index.push_entry(14, 0, "setup.exe", 0, 50, 0);
        index
    }

    fn meta(id: &str, total_bytes: u64) -> SnapshotMeta {
        SnapshotMeta {
            id: id.to_string(),
            volume: "C".to_string(),
            label: String::new(),
            created_at: 1,
            created_at_ms: 1_000,
            total_bytes,
            file_count: 0,
            dir_count: 0,
        }
    }

    fn data(dirs: &[(&str, u64)], exts: &[(&str, u64)]) -> SnapshotData {
        SnapshotData {
            volume: "C".to_string(),
            total_bytes: 0,
            dirs: dirs
                .iter()
                .map(|(path, bytes)| DirUsage {
                    path: (*path).to_string(),
                    bytes: *bytes,
                })
                .collect(),
            exts: exts
                .iter()
                .map(|(ext, bytes)| ExtUsage {
                    ext: (*ext).to_string(),
                    bytes: *bytes,
                })
                .collect(),
            categories: [0; CATEGORY_COUNT],
            files: Vec::new(),
        }
    }

    fn data_with_files(
        dirs: &[(&str, u64)],
        exts: &[(&str, u64)],
        files: &[(&str, u64)],
    ) -> SnapshotData {
        let mut result = data(dirs, exts);
        result.files = files
            .iter()
            .map(|(path, bytes)| FileUsage {
                path: (*path).to_string(),
                bytes: *bytes,
            })
            .collect();
        result
    }

    #[test]
    fn subtree_totals_rolls_file_sizes_to_every_ancestor() {
        let index = sample_index();
        let totals = subtree_totals(&index);
        // Root: docs (1000) + setup.exe (50); Users/docs contain a.txt + b.mp4.
        assert_eq!(totals[0], 1_050);
        assert_eq!(totals[1], 1_000);
        assert_eq!(totals[2], 1_000);
        // File slots themselves are not subtree directories.
        assert_eq!(totals[3], 0);
    }

    #[test]
    fn summary_keeps_directories_extensions_and_categories() {
        let index = sample_index();
        let (meta, data) = summarize_index(&index, "C-1".to_string(), "before".to_string());
        assert_eq!(meta.id, "C-1");
        assert_eq!(meta.label, "before");
        assert!(meta.created_at_ms > 0);
        assert_eq!(meta.total_bytes, 1_050);
        assert_eq!(meta.file_count, 3);
        // Users and docs; the volume root is tracked through total_bytes.
        assert_eq!(meta.dir_count, 2);

        assert_eq!(data.dirs.len(), 2);
        assert_eq!(data.dirs[0].bytes, 1_000);
        // Extensions sorted by usage: mp4, txt, exe.
        let exts: Vec<(&str, u64)> = data.exts.iter().map(|item| (item.ext.as_str(), item.bytes)).collect();
        assert_eq!(exts, vec![("mp4", 900), ("txt", 100), ("exe", 50)]);
        // video, document, executable buckets.
        assert_eq!(data.categories[0], 900);
        assert_eq!(data.categories[3], 100);
        assert_eq!(data.categories[6], 50);

        // Files are kept largest first, including the root-level setup.exe.
        let file_bytes: Vec<u64> = data.files.iter().map(|item| item.bytes).collect();
        assert_eq!(file_bytes, vec![900, 100, 50]);
        assert!(data.files[0].path.ends_with("b.mp4"));
        assert_eq!(data.files[2].path, "C:\\setup.exe");
    }

    #[test]
    fn compare_keeps_only_top_most_changed_directories() {
        let a = data(
            &[
                ("C:\\Users", 1_000),
                ("C:\\Users\\docs", 1_000),
                ("C:\\Temp", 200),
                ("C:\\Old", 300),
            ],
            &[("mp4", 100), ("txt", 50)],
        );
        let b = data(
            &[
                ("C:\\Users", 1_200),
                ("C:\\Users\\docs", 1_200),
                ("C:\\Temp", 200),
                ("C:\\New", 250),
            ],
            &[("mp4", 400), ("txt", 50)],
        );
        let response = compare_data(meta("A", 1_500), meta("B", 1_650), &a, &b);

        assert_eq!(response.total_change, 150);
        assert_eq!(response.growth_bytes, 200);
        assert_eq!(response.new_bytes, 250);
        assert_eq!(response.shrink_bytes, 0);
        assert_eq!(response.removed_bytes, 300);

        let paths: Vec<&str> = response.dir_changes.iter().map(|item| item.path.as_str()).collect();
        // docs is covered by its changed ancestor Users; Temp is unchanged.
        assert!(!paths.contains(&"C:\\Users\\docs"));
        assert!(!paths.contains(&"C:\\Temp"));
        // Sorted by absolute delta: Old (300), New (250), Users (200).
        assert_eq!(paths, vec!["C:\\Old", "C:\\New", "C:\\Users"]);
        let kinds: Vec<&str> = response.dir_changes.iter().map(|item| item.kind.as_str()).collect();
        assert_eq!(kinds, vec!["removed", "new", "grown"]);
        let users = response.dir_changes.last().expect("users row");
        assert_eq!((users.before, users.after, users.delta), (1_000, 1_200, 200));
        // Users has a changed direct child (docs), the others do not.
        assert!(users.drillable);
        let old = response
            .dir_changes
            .iter()
            .find(|item| item.path == "C:\\Old")
            .expect("old row");
        assert!(!old.drillable);

        assert_eq!(response.ext_changes.len(), 1);
        let ext = &response.ext_changes[0];
        assert_eq!((ext.ext.as_str(), ext.before, ext.after, ext.delta), ("mp4", 100, 400, 300));
        assert_eq!(ext.kind, "grown");
    }

    #[test]
    fn children_lists_only_direct_changed_children_with_drillable_flags() {
        let a = data(
            &[
                ("C:\\Users", 1_450),
                ("C:\\Users\\docs", 1_000),
                ("C:\\Users\\docs\\deep", 1_000),
                ("C:\\Users\\other", 400),
                ("C:\\Users\\empty", 50),
            ],
            &[],
        );
        let b = data(
            &[
                ("C:\\Users", 1_550),
                ("C:\\Users\\docs", 1_050),
                ("C:\\Users\\docs\\deep", 1_050),
                ("C:\\Users\\other", 450),
                ("C:\\Users\\empty", 50),
            ],
            &[],
        );

        let children = children_changes(&a, &b, "C:\\Users");
        let paths: Vec<&str> = children.dirs.iter().map(|item| item.path.as_str()).collect();
        // deep is a grandchild and empty did not change, so neither is listed.
        // docs and other tie on |delta| and sort by path.
        assert_eq!(paths, vec!["C:\\Users\\docs", "C:\\Users\\other"]);
        assert!(children.files.is_empty());
        assert_eq!(children.dirs[0].kind, "grown");
        assert_eq!(
            (children.dirs[0].before, children.dirs[0].after, children.dirs[0].delta),
            (1_000, 1_050, 50)
        );
        // docs has a changed direct child (deep); other is a leaf.
        assert!(children.dirs[0].drillable);
        assert!(!children.dirs[1].drillable);

        // Parent lookup is case-insensitive, like the rest of the comparison.
        let deeper = children_changes(&a, &b, "c:\\users\\docs");
        assert_eq!(deeper.dirs.len(), 1);
        assert_eq!(deeper.dirs[0].path, "C:\\Users\\docs\\deep");
        assert!(!deeper.dirs[0].drillable);

        // A leaf and the volume root have no changed direct children.
        let leaf = children_changes(&a, &b, "C:\\Users\\other");
        assert!(leaf.dirs.is_empty() && leaf.files.is_empty());
        let root = children_changes(&a, &b, "C:\\");
        assert!(root.dirs.is_empty() && root.files.is_empty());
    }

    #[test]
    fn compare_lists_root_files_and_children_list_nested_files() {
        let a = data_with_files(
            &[("C:\\Data", 100), ("C:\\Data\\sub", 60)],
            &[],
            &[
                ("C:\\pagefile.sys", 100),
                ("C:\\Data\\x.bin", 40),
                ("C:\\Data\\sub\\y.bin", 60),
            ],
        );
        let b = data_with_files(
            &[("C:\\Data", 170), ("C:\\Data\\sub", 80)],
            &[],
            &[
                ("C:\\pagefile.sys", 250),
                ("C:\\Data\\x.bin", 90),
                ("C:\\Data\\sub\\y.bin", 80),
            ],
        );
        let response = compare_data(meta("A", 200), meta("B", 420), &a, &b);

        // Only files sitting directly in the volume root are listed at top level.
        let root_files: Vec<&str> = response.files.iter().map(|item| item.path.as_str()).collect();
        assert_eq!(root_files, vec!["C:\\pagefile.sys"]);
        let pagefile = &response.files[0];
        assert_eq!(
            (pagefile.before, pagefile.after, pagefile.delta, pagefile.kind.as_str()),
            (100, 250, 150, "grown")
        );

        // Data changed only through its files/child dir, so it is drillable.
        assert_eq!(response.dir_changes.len(), 1);
        let data_dir = &response.dir_changes[0];
        assert_eq!(data_dir.path, "C:\\Data");
        assert!(data_dir.drillable);

        let children = children_changes(&a, &b, "C:\\Data");
        // sub is a direct child directory; y.bin is one level too deep for here.
        assert_eq!(
            children.dirs.iter().map(|item| item.path.as_str()).collect::<Vec<_>>(),
            vec!["C:\\Data\\sub"]
        );
        assert!(children.dirs[0].drillable);
        assert_eq!(
            children
                .files
                .iter()
                .map(|item| item.path.as_str())
                .collect::<Vec<_>>(),
            vec!["C:\\Data\\x.bin"]
        );
        assert_eq!(
            (children.files[0].before, children.files[0].after, children.files[0].delta),
            (40, 90, 50)
        );

        // Drilling into sub reveals its own file change.
        let deep = children_changes(&a, &b, "C:\\Data\\sub");
        assert!(deep.dirs.is_empty());
        assert_eq!(
            deep.files
                .iter()
                .map(|item| item.path.as_str())
                .collect::<Vec<_>>(),
            vec!["C:\\Data\\sub\\y.bin"]
        );
        assert_eq!((deep.files[0].before, deep.files[0].after), (60, 80));
    }

    #[test]
    fn compare_marks_shrunk_directories_and_uses_case_insensitive_paths() {
        let a = data(
            &[("C:\\Cache", 800), ("C:\\OnlyA", 90)],
            &[("zip", 80)],
        );
        let b = data(&[("c:\\cache", 300)], &[("zip", 30)]);
        let response = compare_data(meta("A", 890), meta("B", 300), &a, &b);

        assert_eq!(response.total_change, -590);
        assert_eq!(response.shrink_bytes, 500);
        assert_eq!(response.removed_bytes, 90);
        assert_eq!(response.growth_bytes, 0);
        assert_eq!(response.new_bytes, 0);

        let cache = response
            .dir_changes
            .iter()
            .find(|item| item.path.eq_ignore_ascii_case("c:\\cache"))
            .expect("cache row");
        assert_eq!(cache.kind, "shrunk");
        assert_eq!((cache.before, cache.after, cache.delta), (800, 300, -500));
        // Only one Cache row even though the casing differs.
        assert_eq!(
            response
                .dir_changes
                .iter()
                .filter(|item| item.path.eq_ignore_ascii_case("c:\\cache"))
                .count(),
            1
        );
        assert_eq!(response.ext_changes[0].kind, "shrunk");
        assert_eq!(response.ext_changes[0].delta, -50);
    }

    #[test]
    fn compare_truncates_directory_and_extension_lists() {
        let mut dirs_a: Vec<(String, u64)> = Vec::new();
        let mut dirs_b: Vec<(String, u64)> = Vec::new();
        for index in 0..(MAX_DIR_CHANGES + 25) {
            dirs_a.push((String::new(), 0));
            dirs_b.push((String::new(), 0));
            dirs_a[index].0 = format!("C:\\dir{index:04}");
            dirs_b[index].0 = format!("C:\\dir{index:04}");
            dirs_a[index].1 = 1;
            dirs_b[index].1 = 1 + index as u64;
        }
        let a = SnapshotData {
            volume: "C".to_string(),
            total_bytes: 0,
            dirs: dirs_a.into_iter().map(|(path, bytes)| DirUsage { path, bytes }).collect(),
            exts: Vec::new(),
            categories: [0; CATEGORY_COUNT],
            files: Vec::new(),
        };
        let b = SnapshotData {
            volume: "C".to_string(),
            total_bytes: 0,
            dirs: dirs_b.into_iter().map(|(path, bytes)| DirUsage { path, bytes }).collect(),
            exts: Vec::new(),
            categories: [0; CATEGORY_COUNT],
            files: Vec::new(),
        };
        let response = compare_data(meta("A", 0), meta("B", 0), &a, &b);
        assert_eq!(response.dir_changes.len(), MAX_DIR_CHANGES);
        // The largest growth (the last directory) sorts first.
        let expected_first = format!("C:\\dir{:04}", MAX_DIR_CHANGES + 24);
        assert_eq!(response.dir_changes[0].path, expected_first);

        let mut exts_a: Vec<ExtUsage> = Vec::new();
        let mut exts_b: Vec<ExtUsage> = Vec::new();
        for index in 0..(MAX_EXT_CHANGES + 5) {
            exts_a.push(ExtUsage { ext: format!("e{index:02}"), bytes: 10 });
            exts_b.push(ExtUsage { ext: format!("e{index:02}"), bytes: 10 + index as u64 });
        }
        let ext_a = SnapshotData {
            volume: "C".to_string(),
            total_bytes: 0,
            dirs: Vec::new(),
            exts: exts_a,
            categories: [0; CATEGORY_COUNT],
            files: Vec::new(),
        };
        let ext_b = SnapshotData {
            volume: "C".to_string(),
            total_bytes: 0,
            dirs: Vec::new(),
            exts: exts_b,
            categories: [0; CATEGORY_COUNT],
            files: Vec::new(),
        };
        let response = compare_data(meta("A", 0), meta("B", 0), &ext_a, &ext_b);
        assert_eq!(response.ext_changes.len(), MAX_EXT_CHANGES);
        assert_eq!(response.ext_changes[0].ext, format!("e{:02}", MAX_EXT_CHANGES + 4));
    }

    #[test]
    fn gzip_round_trip_preserves_snapshot_data() {
        let (_, data) = summarize_index(&sample_index(), "C-1".to_string(), String::new());
        let compressed = encode_gzip(&data).expect("encode");
        let decoded = decode_gzip(&compressed).expect("decode");
        assert_eq!(decoded.total_bytes, data.total_bytes);
        assert_eq!(decoded.dirs.len(), data.dirs.len());
        assert_eq!(decoded.exts[0].ext, data.exts[0].ext);
        assert_eq!(decoded.categories, data.categories);
        assert_eq!(decoded.files.len(), data.files.len());
        assert_eq!(decoded.files[0].path, data.files[0].path);
        // A corrupted stream must be rejected instead of panicking.
        assert!(decode_gzip(&compressed[..compressed.len() / 2]).is_err());
    }

    #[test]
    fn snapshot_data_without_files_still_deserializes() {
        let legacy = r#"{"volume":"C","totalBytes":100,"dirs":[{"path":"C:\\Users","bytes":100}],"exts":[],"categories":[0,0,0,0,0,0,0,0,0]}"#;
        let data: SnapshotData = serde_json::from_str(legacy).expect("legacy snapshot data");
        assert!(data.files.is_empty());
        assert_eq!(data.dirs.len(), 1);
        assert_eq!(data.dirs[0].path, "C:\\Users");
    }

    #[test]
    fn ids_and_parent_keys_are_safe() {
        assert!(valid_id("C-1700000000"));
        assert!(valid_id("D-1700000000-2"));
        assert!(!valid_id(""));
        assert!(!valid_id("../meta"));
        assert!(!valid_id("C-1/x"));
        assert_eq!(parent_key("c:\\users\\docs"), Some("c:\\users"));
        assert_eq!(parent_key("c:\\users"), None);
        assert_eq!(parent_key("c:\\"), None);
    }

    #[test]
    fn storage_lists_filters_and_deletes_snapshots() {
        let dir = std::env::temp_dir().join(format!(
            "ncduwin-snapshot-test-{}-{:?}",
            std::process::id(),
            std::thread::current().id()
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).expect("temp dir");

        let mut first = meta("C-100", 10);
        first.created_at = 100;
        first.label = "first".to_string();
        let mut second = meta("C-200", 20);
        second.created_at = 200;
        let mut other_volume = meta("D-300", 30);
        other_volume.volume = "D".to_string();
        other_volume.created_at = 300;

        for item in [&first, &second, &other_volume] {
            let bytes = serde_json::to_vec(item).expect("meta json");
            write_atomic(&meta_path(&dir, &item.id), &bytes).expect("write meta");
            write_atomic(&data_path(&dir, &item.id), b"data").expect("write data");
        }
        // A stray temp file and an unrelated file must be ignored.
        write_atomic(&meta_path(&dir, "C-999"), b"not json").expect("bad meta");
        fs::write(dir.join("notes.txt"), b"ignore").expect("stray file");

        let all = list_in(&dir, None);
        assert_eq!(all.len(), 3);
        assert_eq!(all[0].id, "D-300");
        assert_eq!(all[1].id, "C-200");
        assert_eq!(all[2].id, "C-100");

        let only_c = list_in(&dir, Some("c"));
        assert_eq!(only_c.iter().map(|item| item.id.as_str()).collect::<Vec<_>>(), vec!["C-200", "C-100"]);

        // Deleting removes both files of the snapshot.
        delete_in(&dir, "C-100").expect("delete");
        assert!(!meta_path(&dir, "C-100").exists());
        assert!(!data_path(&dir, "C-100").exists());
        assert_eq!(list_in(&dir, None).len(), 2);
        // Missing or invalid ids are rejected.
        assert!(delete_in(&dir, "C-100").is_err());
        assert!(delete_in(&dir, "../C-200").is_err());

        // Deleting every snapshot of one volume leaves other volumes alone.
        assert_eq!(delete_all_in(&dir, Some("c")).expect("delete all c"), 1);
        assert_eq!(
            list_in(&dir, None).iter().map(|item| item.id.as_str()).collect::<Vec<_>>(),
            vec!["D-300"]
        );
        // Deleting everything removes the remaining snapshot as well.
        assert_eq!(delete_all_in(&dir, None).expect("delete all"), 1);
        assert!(list_in(&dir, None).is_empty());
        assert_eq!(delete_all_in(&dir, None).expect("delete all empty"), 0);
        let _ = fs::remove_dir_all(&dir);
    }
}
