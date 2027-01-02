//! Read-only statistics service for the "总览" home page.
//!
//! Everything here derives from the existing in-memory MFT index
//! (`index::store::IndexStore`). No file is opened for reading and no full
//! directory tree is ever copied to the WebView: every command returns a small,
//! aggregated payload.

use std::collections::HashMap;
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::Mutex;
use std::sync::RwLock;

use serde::Serialize;
use tauri::{AppHandle, Manager};

use crate::index::builder::now_secs;
use crate::index::commands::{local_volumes, VolumeInfo};
use crate::index::model::Index;
use crate::index::store::{default_volume, normalize_volume, volume_root, IndexStore};

const CATEGORY_KEYS: [&str; 9] = [
    "video",
    "image",
    "audio",
    "document",
    "archive",
    "code",
    "executable",
    "data",
    "other",
];

const VIDEO: &[&str] = &[".mp4", ".mkv", ".avi", ".mov", ".wmv", ".flv", ".webm", ".m4v", ".mpg", ".mpeg", ".3gp"];
const IMAGE: &[&str] = &[".jpg", ".jpeg", ".png", ".gif", ".bmp", ".tiff", ".tif", ".webp", ".svg", ".heic", ".raw", ".psd", ".ai", ".ico"];
const AUDIO: &[&str] = &[".mp3", ".wav", ".flac", ".aac", ".ogg", ".wma", ".m4a", ".alac", ".aiff"];
const DOCUMENT: &[&str] = &[".txt", ".pdf", ".doc", ".docx", ".rtf", ".odt", ".pages", ".md", ".tex", ".epub", ".mobi"];
const ARCHIVE: &[&str] = &[".zip", ".rar", ".7z", ".tar", ".gz", ".bz2", ".xz", ".iso", ".dmg", ".tgz", ".lz"];
const CODE: &[&str] = &[
    ".py", ".js", ".ts", ".jsx", ".tsx", ".java", ".c", ".cpp", ".h", ".hpp", ".cs", ".go", ".rs",
    ".rb", ".php", ".swift", ".kt", ".scala", ".sh", ".bash", ".ps1", ".bat", ".cmd", ".html", ".css",
    ".scss", ".less", ".vue", ".svelte", ".json", ".xml", ".yaml", ".yml", ".toml", ".ini", ".cfg",
];
const EXECUTABLE: &[&str] = &[".exe", ".msi", ".app", ".appimage", ".deb", ".rpm", ".apk", ".dll", ".so", ".dylib"];
const DATA: &[&str] = &[".csv", ".tsv", ".db", ".sqlite", ".sqlite3", ".mdb", ".accdb", ".parquet", ".feather", ".h5", ".hdf5"];

/// Extension bucket for a file type. Mirrors `src/lib/fileType.ts` so the home
/// page and the space-analysis list always agree. Allocation-free: every list
/// entry is a dotted lowercase extension, so the bare extension is compared
/// against each entry without its leading dot.
pub(crate) fn category_of_ext(extension: &str) -> usize {
    let matches = |list: &[&str]| {
        list.iter()
            .any(|item| extension.eq_ignore_ascii_case(&item[1..]))
    };
    if matches(VIDEO) {
        0
    } else if matches(IMAGE) {
        1
    } else if matches(AUDIO) {
        2
    } else if matches(DOCUMENT) {
        3
    } else if matches(ARCHIVE) {
        4
    } else if matches(CODE) {
        5
    } else if matches(EXECUTABLE) {
        6
    } else if matches(DATA) {
        7
    } else {
        8
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StatisticsCoverage {
    pub(crate) complete: bool,
    pub(crate) truncated_entries: u64,
    pub(crate) skipped_directory_count: Option<u64>,
    pub(crate) generated_at: i64,
    pub(crate) source_index_built_at: i64,
    pub(crate) source_generation: u64,
    pub(crate) note: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VolumeSummary {
    pub(crate) volume: String,
    pub(crate) label: String,
    pub(crate) total_bytes: u64,
    pub(crate) free_bytes: u64,
    pub(crate) used_bytes: u64,
    pub(crate) used_percent: f64,
    pub(crate) indexed: bool,
    pub(crate) index_status: String,
    pub(crate) engine: String,
    pub(crate) indexed_entries: u64,
    pub(crate) truncated_entries: u64,
    pub(crate) last_scan_at: Option<i64>,
    pub(crate) stats_status: String,
    pub(crate) data_freshness: String,
    pub(crate) removable: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OverviewHealth {
    pub(crate) level: String,
    pub(crate) issues: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OverviewSummary {
    pub(crate) generated_at: i64,
    pub(crate) selected_volume: Option<String>,
    pub(crate) volumes: Vec<VolumeSummary>,
    pub(crate) health: OverviewHealth,
    pub(crate) coverage: Option<StatisticsCoverage>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileTypeStat {
    pub(crate) category: String,
    pub(crate) bytes: u64,
    pub(crate) file_count: u64,
    pub(crate) percent: f64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileTypeStatsResponse {
    pub(crate) volume: String,
    pub(crate) generated_at: i64,
    pub(crate) categories: Vec<FileTypeStat>,
    pub(crate) coverage: StatisticsCoverage,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DirectorySummary {
    pub(crate) path: String,
    pub(crate) name: String,
    pub(crate) kind: String,
    pub(crate) size_bytes: u64,
    pub(crate) file_count: u64,
    pub(crate) directory_count: u64,
    pub(crate) skipped: bool,
    pub(crate) percent_of_parent: f64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DirectoryTopResponse {
    pub(crate) volume: String,
    pub(crate) parent_path: String,
    pub(crate) total_children: u64,
    pub(crate) items: Vec<DirectorySummary>,
    pub(crate) generated_at: i64,
    pub(crate) coverage: StatisticsCoverage,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OverviewTreemapResponse {
    pub(crate) root: DirectorySummary,
    pub(crate) children: Vec<DirectorySummary>,
    pub(crate) other_bytes: u64,
    pub(crate) generated_at: i64,
    pub(crate) coverage: StatisticsCoverage,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScanHistoryItem {
    pub(crate) volume: String,
    pub(crate) path: String,
    pub(crate) scanned_at: i64,
    pub(crate) engine: String,
    pub(crate) file_count: u64,
    pub(crate) directory_count: u64,
    pub(crate) elapsed_ms: u64,
    pub(crate) status: String,
}

/// Per-slot subtree totals. `bytes[slot]` includes all descendants, `files`
/// counts descendant files and `dirs` counts the directory itself plus all
/// descendant directories.
struct Subtree {
    bytes: Vec<u64>,
    files: Vec<u32>,
    dirs: Vec<u32>,
}

fn compute_subtree(index: &Index) -> Subtree {
    let n = index.len();
    let mut bytes = vec![0u64; n];
    let mut files = vec![0u32; n];
    let mut dirs = vec![0u32; n];
    if n == 0 {
        return Subtree { bytes, files, dirs };
    }
    for slot in 0..n {
        let idx = slot as u32;
        if !index.is_live(idx) {
            continue;
        }
        if index.is_dir(idx) {
            dirs[slot] = 1;
        } else {
            bytes[slot] = index.sizes[slot];
            files[slot] = 1;
        }
    }

    // Memoized depth computation. Each slot is visited a bounded number of
    // times, so the whole pass stays close to O(n).
    let mut depth = vec![u16::MAX; n];
    depth[0] = 0;
    let mut chain: Vec<u32> = Vec::new();
    for start in 0..n {
        if depth[start] != u16::MAX {
            continue;
        }
        chain.clear();
        let mut current = start as u32;
        let base = loop {
            let slot = current as usize;
            if depth[slot] != u16::MAX {
                break depth[slot];
            }
            chain.push(current);
            let parent = index.parents[slot];
            if parent == u32::MAX || parent as usize == slot || parent as usize >= n {
                break 0;
            }
            current = parent;
        };
        let mut value = base;
        for &node in chain.iter().rev() {
            value = value.saturating_add(1);
            depth[node as usize] = value;
        }
    }

    let mut max_depth = 0u16;
    for &value in &depth {
        if value != u16::MAX && value > max_depth {
            max_depth = value;
        }
    }
    let buckets = max_depth as usize + 1;
    let mut counts = vec![0usize; buckets];
    for &value in &depth {
        if value != u16::MAX {
            counts[value as usize] += 1;
        }
    }
    let mut starts = vec![0usize; buckets + 1];
    for bucket in 0..buckets {
        starts[bucket + 1] = starts[bucket] + counts[bucket];
    }
    let mut cursor = starts.clone();
    let mut order = vec![0u32; n];
    for (slot, &value) in depth.iter().enumerate() {
        if value != u16::MAX {
            order[cursor[value as usize]] = slot as u32;
            cursor[value as usize] += 1;
        }
    }

    // Deepest first, then bubble each node's totals into its parent.
    for &node in order.iter().rev() {
        let slot = node as usize;
        if slot == 0 {
            continue;
        }
        let parent = index.parents[slot];
        if parent == u32::MAX || parent as usize == slot || parent as usize >= n {
            continue;
        }
        let target = parent as usize;
        bytes[target] = bytes[target].saturating_add(bytes[slot]);
        files[target] = files[target].saturating_add(files[slot]);
        dirs[target] = dirs[target].saturating_add(dirs[slot]);
    }

    Subtree { bytes, files, dirs }
}

fn coverage_for_stats(stats: &VolumeStatsCache) -> StatisticsCoverage {
    StatisticsCoverage {
        complete: stats.truncated == 0,
        truncated_entries: stats.truncated,
        skipped_directory_count: None,
        generated_at: now_secs(),
        source_index_built_at: stats.index_built_at,
        source_generation: stats.generation,
        note: if stats.truncated > 0 {
            Some("truncated".to_string())
        } else {
            None
        },
    }
}

fn coverage_for(index: &Index) -> StatisticsCoverage {
    let truncated = index.truncated_entries;
    StatisticsCoverage {
        complete: truncated == 0,
        truncated_entries: truncated,
        skipped_directory_count: None,
        generated_at: now_secs(),
        source_index_built_at: index.built_at,
        source_generation: index.version,
        note: if truncated > 0 {
            Some("truncated".to_string())
        } else {
            None
        },
    }
}

fn volume_root_path(volume: &str) -> String {
    volume_root(volume)
}

fn display_root_name(volume: &str) -> String {
    format!("{volume}:")
}

fn find_slot(index: &Index, volume: &str, path: &str) -> Option<u32> {
    let normalized = path.trim().replace('/', "\\");
    let root = volume_root_path(volume);
    let root_display = format!("{volume}:");
    let trimmed = normalized.trim_end_matches('\\');
    if trimmed.eq_ignore_ascii_case(root.trim_end_matches('\\'))
        || trimmed.eq_ignore_ascii_case(root_display.as_str())
    {
        return Some(0);
    }
    let rest = if let Some(value) = normalized.strip_prefix(root.as_str()) {
        value
    } else if let Some(value) = normalized.strip_prefix(root_display.as_str()) {
        value.trim_start_matches('\\')
    } else {
        normalized.as_str()
    };
    let parts: Vec<&str> = rest.split('\\').filter(|part| !part.is_empty()).collect();
    let mut current = 0u32;
    for part in parts {
        let mut next = None;
        for slot in 1..index.len() as u32 {
            if !index.is_live(slot) {
                continue;
            }
            if index.parents[slot as usize] == current
                && index.name(slot).eq_ignore_ascii_case(part)
            {
                next = Some(slot);
                break;
            }
        }
        current = next?;
    }
    Some(current)
}

// --- Per-volume statistics cache -------------------------------------------

const STALE_AFTER_SECS: i64 = 7 * 24 * 60 * 60;

#[derive(Clone, Copy, Default)]
struct DirAgg {
    bytes: u64,
    files: u32,
    dirs: u32,
}

struct VolumeStatsCache {
    generation: u64,
    index_built_at: i64,
    truncated: u64,
    dirs: HashMap<u32, DirAgg>,
}

/// Small, rebuildable on-disk cache for the file-type aggregation. It is
/// validated (magic, schema, volume, checksum, exact length) and only used when
/// its `generation` matches the resident index.
#[derive(Clone)]
struct PersistedFileTypes {
    generation: u64,
    index_built_at: i64,
    truncated: u64,
    type_bytes: [u64; 9],
    type_counts: [u64; 9],
}

const CACHE_MAGIC: &[u8; 8] = b"NCVSTAT1";
const CACHE_SCHEMA: u32 = 1;
const CACHE_MAX_BYTES: u64 = 64 * 1024;

fn fnv1a(bytes: &[u8]) -> u64 {
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for byte in bytes {
        hash ^= *byte as u64;
        hash = hash.wrapping_mul(0x0000_0100_0000_01b3);
    }
    hash
}

fn cache_path(app: &AppHandle, volume: &str) -> Option<PathBuf> {
    let dir = app.path().app_data_dir().ok()?;
    Some(dir.join("overview-cache").join(format!("{volume}.stats")))
}

fn encode_file_types(volume: &str, data: &PersistedFileTypes) -> Vec<u8> {
    let mut out = Vec::with_capacity(256);
    out.extend_from_slice(CACHE_MAGIC);
    out.extend_from_slice(&CACHE_SCHEMA.to_le_bytes());
    let volume_bytes = volume.as_bytes();
    out.extend_from_slice(&(volume_bytes.len() as u16).to_le_bytes());
    out.extend_from_slice(volume_bytes);
    out.extend_from_slice(&data.generation.to_le_bytes());
    out.extend_from_slice(&data.index_built_at.to_le_bytes());
    out.extend_from_slice(&data.truncated.to_le_bytes());
    for value in data.type_bytes {
        out.extend_from_slice(&value.to_le_bytes());
    }
    for value in data.type_counts {
        out.extend_from_slice(&value.to_le_bytes());
    }
    let checksum = fnv1a(&out);
    out.extend_from_slice(&checksum.to_le_bytes());
    out
}

struct CacheCursor<'a> {
    data: &'a [u8],
    pos: usize,
}

impl<'a> CacheCursor<'a> {
    fn new(data: &'a [u8]) -> Self {
        CacheCursor { data, pos: 0 }
    }

    fn take(&mut self, count: usize) -> Option<&'a [u8]> {
        let end = self.pos.checked_add(count)?;
        let slice = self.data.get(self.pos..end)?;
        self.pos = end;
        Some(slice)
    }

    fn array<const N: usize>(&mut self) -> Option<[u8; N]> {
        self.take(N)?.try_into().ok()
    }

    fn u16(&mut self) -> Option<u16> {
        Some(u16::from_le_bytes(self.array()?))
    }

    fn u32(&mut self) -> Option<u32> {
        Some(u32::from_le_bytes(self.array()?))
    }

    fn u64(&mut self) -> Option<u64> {
        Some(u64::from_le_bytes(self.array()?))
    }

    fn i64(&mut self) -> Option<i64> {
        Some(i64::from_le_bytes(self.array()?))
    }
}

fn decode_file_types(volume: &str, bytes: &[u8]) -> Option<PersistedFileTypes> {
    if bytes.len() < 8 + 4 + 2 + 8 * 3 + 9 * 8 * 2 + 8 {
        return None;
    }
    let (payload, checksum_bytes) = bytes.split_at(bytes.len() - 8);
    let checksum = u64::from_le_bytes(checksum_bytes.try_into().ok()?);
    if checksum != fnv1a(payload) {
        return None;
    }
    let mut cursor = CacheCursor::new(payload);
    if cursor.take(8)? != CACHE_MAGIC {
        return None;
    }
    if cursor.u32()? != CACHE_SCHEMA {
        return None;
    }
    let volume_len = cursor.u16()? as usize;
    let stored_volume = std::str::from_utf8(cursor.take(volume_len)?).ok()?;
    if !stored_volume.eq_ignore_ascii_case(volume) {
        return None;
    }
    let generation = cursor.u64()?;
    let index_built_at = cursor.i64()?;
    let truncated = cursor.u64()?;
    let mut type_bytes = [0u64; 9];
    for value in type_bytes.iter_mut() {
        *value = cursor.u64()?;
    }
    let mut type_counts = [0u64; 9];
    for value in type_counts.iter_mut() {
        *value = cursor.u64()?;
    }
    if cursor.pos != payload.len() {
        return None;
    }
    Some(PersistedFileTypes {
        generation,
        index_built_at,
        truncated,
        type_bytes,
        type_counts,
    })
}

fn load_file_types(path: &Path, volume: &str) -> Option<PersistedFileTypes> {
    let metadata = fs::metadata(path).ok()?;
    if metadata.len() > CACHE_MAX_BYTES {
        return None;
    }
    let bytes = fs::read(path).ok()?;
    decode_file_types(volume, &bytes)
}

/// Writes through a sibling temp file and renames it into place so a crash can
/// never leave a half-written cache. Failures are silently ignored.
fn write_file_types_atomic(path: &Path, bytes: &[u8]) {
    if bytes.len() as u64 > CACHE_MAX_BYTES {
        return;
    }
    let Some(parent) = path.parent() else {
        return;
    };
    if fs::create_dir_all(parent).is_err() {
        return;
    }
    let temp = path.with_extension("tmp");
    let written = (|| -> std::io::Result<()> {
        let mut file = fs::File::create(&temp)?;
        file.write_all(bytes)?;
        file.sync_all()?;
        Ok(())
    })();
    if written.is_ok() && fs::rename(&temp, path).is_ok() {
        return;
    }
    let _ = fs::remove_file(&temp);
}

/// In-memory aggregate reused across overview queries until the index
/// generation changes. It is built once from the resident index, so opening the
/// overview or drilling through folders never re-runs a full aggregation.
#[derive(Default)]
pub struct OverviewCache {
    volumes: Mutex<HashMap<String, Arc<VolumeStatsCache>>>,
}

impl OverviewCache {
    fn get_or_build(&self, volume: &str, index: &Index) -> Arc<VolumeStatsCache> {
        let generation = index.version;
        if let Ok(map) = self.volumes.lock() {
            if let Some(cached) = map.get(volume) {
                if cached.generation == generation {
                    return cached.clone();
                }
            }
        }
        let built = Arc::new(build_volume_stats(index));
        if let Ok(mut map) = self.volumes.lock() {
            map.insert(volume.to_string(), built.clone());
        }
        built
    }

    fn invalidate(&self, volume: Option<&str>) {
        if let Ok(mut map) = self.volumes.lock() {
            match volume {
                Some(name) => {
                    map.remove(name);
                }
                None => map.clear(),
            }
        }
    }
}

fn build_volume_stats(index: &Index) -> VolumeStatsCache {
    let subtree = compute_subtree(index);
    let mut dirs: HashMap<u32, DirAgg> = HashMap::new();
    for slot in 0..index.len() {
        let idx = slot as u32;
        if index.is_live(idx) && index.is_dir(idx) {
            dirs.insert(
                idx,
                DirAgg {
                    bytes: subtree.bytes[slot],
                    files: subtree.files[slot],
                    dirs: subtree.dirs[slot],
                },
            );
        }
    }
    VolumeStatsCache {
        generation: index.version,
        index_built_at: index.built_at,
        truncated: index.truncated_entries,
        dirs,
    }
}

fn stats_metrics(stats: &VolumeStatsCache, index: &Index, slot: u32) -> (u64, u64, u64) {
    if let Some(agg) = stats.dirs.get(&slot) {
        // `agg.dirs` includes the directory itself; report descendants only.
        (agg.bytes, agg.files as u64, agg.dirs.saturating_sub(1) as u64)
    } else {
        (index.sizes[slot as usize], 1, 0)
    }
}

fn dir_entry(index: &Index, stats: &VolumeStatsCache, slot: u32) -> DirectorySummary {
    let is_dir = index.is_dir(slot);
    let (bytes, files, dirs) = stats_metrics(stats, index, slot);
    let name = if slot == 0 {
        display_root_name(&index.volume)
    } else {
        index.name(slot).to_string()
    };
    DirectorySummary {
        path: index.path_of(slot),
        name,
        kind: if is_dir { "directory" } else { "file" }.to_string(),
        size_bytes: bytes,
        file_count: files,
        directory_count: if is_dir { dirs } else { 0 },
        skipped: false,
        percent_of_parent: 0.0,
    }
}

fn direct_children(index: &Index, parent: u32, include_files: bool) -> Vec<u32> {
    let mut children = Vec::new();
    for slot in 1..index.len() as u32 {
        if !index.is_live(slot) {
            continue;
        }
        if index.parents[slot as usize] != parent {
            continue;
        }
        if index.name(slot).is_empty() {
            continue;
        }
        if !include_files && !index.is_dir(slot) {
            continue;
        }
        children.push(slot);
    }
    children
}

fn sort_by_size(index: &Index, stats: &VolumeStatsCache, children: &mut [u32], by_file_count: bool) {
    children.sort_by(|left, right| {
        let (left_bytes, left_files, _) = stats_metrics(stats, index, *left);
        let (right_bytes, right_files, _) = stats_metrics(stats, index, *right);
        let primary = if by_file_count {
            right_files.cmp(&left_files)
        } else {
            right_bytes.cmp(&left_bytes)
        };
        primary.then_with(|| {
            index
                .name(*left)
                .to_ascii_lowercase()
                .cmp(&index.name(*right).to_ascii_lowercase())
        })
    });
}

fn read_handle(app: &AppHandle, volume: &str) -> Result<Arc<RwLock<Index>>, String> {
    app.state::<IndexStore>()
        .index_for(volume)
        .ok_or_else(|| format!("volume {volume} is not indexed"))
}

// ---------------------------------------------------------------------------
// Aggregation entry points (run inside spawn_blocking)
// ---------------------------------------------------------------------------

/// Lightweight copy of a volume slot's metadata plus its index handle. Created
/// while the short `IndexStore` read lock is held, then used after the lock is
/// released so index locks are never taken while holding the store lock.
struct SlotSnapshot {
    status: String,
    engine: String,
    built_at: i64,
    truncated: u64,
    stored_count: u64,
    elapsed_ms: u64,
    index: Option<Arc<RwLock<Index>>>,
}

impl SlotSnapshot {
    fn new(
        status: String,
        engine: String,
        built_at: i64,
        truncated: u64,
        stored_count: u64,
        elapsed_ms: u64,
        index: Option<Arc<RwLock<Index>>>,
    ) -> Self {
        SlotSnapshot {
            status,
            engine,
            built_at,
            truncated,
            stored_count,
            elapsed_ms,
            index,
        }
    }

    fn read_counts(&self) -> (u64, bool) {
        match &self.index {
            Some(handle) => match handle.read() {
                Ok(index) => (index.live_count(), true),
                Err(_) => (self.stored_count, false),
            },
            None => (self.stored_count, false),
        }
    }
}

fn compute_volumes(app: &AppHandle) -> Vec<VolumeSummary> {
    let infos = local_volumes();
    let store = app.state::<IndexStore>();
    // Copy metadata (and the index handle) under a short read lock, then drop
    // it before any index lock is touched to avoid lock-order inversion with
    // the USN writer (index write -> store lock).
    let mut snapshots: std::collections::BTreeMap<String, SlotSnapshot> = match store.state.read() {
        Ok(state) => state
            .volumes
            .iter()
            .map(|(volume, slot)| {
                (
                    volume.clone(),
                    SlotSnapshot::new(
                        slot.status.clone(),
                        slot.engine.clone(),
                        slot.built_at,
                        slot.truncated,
                        slot.stored_count,
                        slot.elapsed_ms,
                        slot.index.clone(),
                    ),
                )
            })
            .collect(),
        Err(_) => std::collections::BTreeMap::new(),
    };
    let mut result: Vec<VolumeSummary> = Vec::new();
    for info in &infos {
        match snapshots.remove(&info.letter) {
            Some(snapshot) => {
                let (entries, loaded) = snapshot.read_counts();
                result.push(build_volume_summary(
                    info.clone(),
                    entries,
                    loaded,
                    snapshot.truncated,
                    snapshot.status,
                    snapshot.engine,
                    snapshot.built_at,
                ));
            }
            None => result.push(volume_summary_from(info.clone(), None, None)),
        }
    }
    // Indexed volumes that are not currently present as a local drive (for
    // example a removed removable disk) are still reported as offline.
    for (volume, snapshot) in snapshots {
        let (entries, loaded) = snapshot.read_counts();
        let indexed = loaded || snapshot.stored_count != 0;
        result.push(VolumeSummary {
            volume,
            label: String::new(),
            total_bytes: 0,
            free_bytes: 0,
            used_bytes: 0,
            used_percent: 0.0,
            indexed,
            index_status: snapshot.status.clone(),
            engine: snapshot.engine.clone(),
            indexed_entries: entries,
            truncated_entries: snapshot.truncated,
            last_scan_at: if snapshot.built_at > 0 {
                Some(snapshot.built_at)
            } else {
                None
            },
            stats_status: stats_status(&snapshot.status, loaded),
            data_freshness: data_freshness(indexed, snapshot.built_at),
            removable: false,
        });
    }
    result.sort_by(|left, right| left.volume.cmp(&right.volume));
    result
}

fn volume_summary_from(info: VolumeInfo, _entries: Option<u64>, _loaded: Option<bool>) -> VolumeSummary {
    let used = info.total_bytes.saturating_sub(info.free_bytes);
    VolumeSummary {
        volume: info.letter.clone(),
        label: info.label.clone(),
        total_bytes: info.total_bytes,
        free_bytes: info.free_bytes,
        used_bytes: used,
        used_percent: if info.total_bytes > 0 {
            used as f64 * 100.0 / info.total_bytes as f64
        } else {
            0.0
        },
        indexed: false,
        index_status: "missing".to_string(),
        engine: String::new(),
        indexed_entries: 0,
        truncated_entries: 0,
        last_scan_at: None,
        stats_status: "missing".to_string(),
        data_freshness: data_freshness(false, 0),
        removable: info.removable,
    }
}

fn build_volume_summary(
    info: VolumeInfo,
    entries: u64,
    loaded: bool,
    truncated: u64,
    status: String,
    engine: String,
    built_at: i64,
) -> VolumeSummary {
    // Disk usage must match the system: folder totals are logical sizes
    // (hard links and compression make their sum differ from allocated space).
    let used = info.total_bytes.saturating_sub(info.free_bytes);
    let indexed = loaded
        || matches!(
            status.as_str(),
            "ready" | "stored" | "building" | "syncing" | "loading"
        );
    VolumeSummary {
        volume: info.letter.clone(),
        label: info.label.clone(),
        total_bytes: info.total_bytes,
        free_bytes: info.free_bytes,
        used_bytes: used,
        used_percent: if info.total_bytes > 0 {
            used as f64 * 100.0 / info.total_bytes as f64
        } else {
            0.0
        },
        indexed,
        index_status: status.clone(),
        engine,
        indexed_entries: entries,
        truncated_entries: truncated,
        last_scan_at: if built_at > 0 { Some(built_at) } else { None },
        stats_status: stats_status(&status, loaded),
        data_freshness: data_freshness(indexed, built_at),
        removable: info.removable,
    }
}

fn stats_status(status: &str, loaded: bool) -> String {
    match status {
        "building" | "syncing" | "loading" => "building".to_string(),
        "error" => "error".to_string(),
        "ready" if loaded => "ready".to_string(),
        "stored" => "missing".to_string(),
        "ready" => "missing".to_string(),
        _ => "missing".to_string(),
    }
}

fn data_freshness(indexed: bool, built_at: i64) -> String {
    if !indexed || built_at <= 0 {
        return "unknown".to_string();
    }
    if now_secs().saturating_sub(built_at) > STALE_AFTER_SECS {
        "stale".to_string()
    } else {
        "fresh".to_string()
    }
}

fn compute_health(volumes: &[VolumeSummary], selected: Option<&VolumeSummary>) -> OverviewHealth {
    let mut issues: Vec<String> = Vec::new();
    let any_indexed = volumes.iter().any(|volume| volume.indexed);
    let mut level = "ok";
    if !any_indexed {
        level = "noIndex";
        issues.push("indexMissing".to_string());
    }
    if volumes.iter().any(|volume| volume.total_bytes > 0 && volume.used_percent >= 90.0) {
        level = "critical";
        issues.push("diskCritical".to_string());
    } else if volumes
        .iter()
        .any(|volume| volume.total_bytes > 0 && volume.used_percent >= 75.0)
    {
        if level == "ok" {
            level = "warning";
        }
        issues.push("diskWarning".to_string());
    }
    if volumes.iter().any(|volume| volume.truncated_entries > 0) {
        if level == "ok" {
            level = "partial";
        }
        issues.push("truncated".to_string());
    }
    if let Some(volume) = selected {
        if volume.indexed && volume.stats_status != "ready" {
            if level == "ok" {
                level = "warning";
            }
            issues.push("statsUpdating".to_string());
        }
        if volume.indexed && volume.last_scan_at.is_none() {
            if level == "ok" {
                level = "warning";
            }
            issues.push("indexStale".to_string());
        }
    }
    OverviewHealth {
        level: level.to_string(),
        issues,
    }
}

fn pick_volume(volumes: &[VolumeSummary], preferred: Option<String>) -> Option<String> {
    if let Some(value) = preferred {
        let letter = normalize_volume(&value);
        if volumes.iter().any(|volume| volume.volume.eq_ignore_ascii_case(&letter)) {
            return Some(letter);
        }
    }
    let system = default_volume();
    if let Some(volume) = volumes
        .iter()
        .find(|volume| volume.volume.eq_ignore_ascii_case(&system) && volume.indexed)
    {
        return Some(volume.volume.clone());
    }
    if let Some(volume) = volumes.iter().find(|volume| volume.indexed) {
        return Some(volume.volume.clone());
    }
    if let Some(volume) = volumes
        .iter()
        .find(|volume| volume.volume.eq_ignore_ascii_case(&system))
    {
        return Some(volume.volume.clone());
    }
    volumes.first().map(|volume| volume.volume.clone())
}

fn compute_summary(app: &AppHandle, preferred: Option<String>) -> OverviewSummary {
    let volumes = compute_volumes(app);
    let selected = pick_volume(&volumes, preferred);
    let selected_summary = selected
        .as_ref()
        .and_then(|letter| volumes.iter().find(|volume| volume.volume.eq_ignore_ascii_case(letter)));
    let health = compute_health(&volumes, selected_summary);
    let coverage = selected.as_ref().and_then(|letter| {
        let handle = app.state::<IndexStore>().index_for(letter)?;
        let index = handle.read().ok()?;
        Some(coverage_for(&index))
    });
    OverviewSummary {
        generated_at: now_secs(),
        selected_volume: selected,
        volumes,
        health,
        coverage,
    }
}

fn scan_file_types(index: &Index) -> PersistedFileTypes {
    let mut type_bytes = [0u64; 9];
    let mut type_counts = [0u64; 9];
    // Bucket each interned extension once, then index the table per file:
    // no per-file lowercase or dotted-string allocation.
    let categories: Vec<usize> = index
        .exts
        .iter()
        .map(|ext| category_of_ext(ext))
        .collect();
    for slot in 1..index.len() {
        let idx = slot as u32;
        if !index.is_live(idx) || index.is_dir(idx) {
            continue;
        }
        if index.name(idx).is_empty() {
            continue;
        }
        let ext_id = index.ext_ids[slot] as usize;
        let category = categories.get(ext_id).copied().unwrap_or(8);
        type_bytes[category] = type_bytes[category].saturating_add(index.sizes[slot]);
        type_counts[category] += 1;
    }
    PersistedFileTypes {
        generation: index.version,
        index_built_at: index.built_at,
        truncated: index.truncated_entries,
        type_bytes,
        type_counts,
    }
}

fn compute_file_types(app: &AppHandle, volume: &str) -> Result<FileTypeStatsResponse, String> {
    let handle = read_handle(app, volume)?;
    let index = handle
        .read()
        .map_err(|_| "index is unavailable".to_string())?;
    // Reuse the small on-disk cache when it belongs to the same index
    // generation; otherwise scan once and atomically refresh it.
    let path = cache_path(app, volume);
    let cached = path.as_deref().and_then(|file| load_file_types(file, volume));
    let data = match cached {
        Some(cached) if cached.generation == index.version => cached,
        _ => {
            let scanned = scan_file_types(&index);
            if let Some(file) = &path {
                write_file_types_atomic(file, &encode_file_types(volume, &scanned));
            }
            scanned
        }
    };
    let total: u64 = data.type_bytes.iter().sum();
    let categories = (0..9)
        .map(|category| FileTypeStat {
            category: CATEGORY_KEYS[category].to_string(),
            bytes: data.type_bytes[category],
            file_count: data.type_counts[category],
            percent: if total > 0 {
                data.type_bytes[category] as f64 * 100.0 / total as f64
            } else {
                0.0
            },
        })
        .collect();
    let coverage = StatisticsCoverage {
        complete: data.truncated == 0,
        truncated_entries: data.truncated,
        skipped_directory_count: None,
        generated_at: now_secs(),
        source_index_built_at: data.index_built_at,
        source_generation: data.generation,
        note: if data.truncated > 0 {
            Some("truncated".to_string())
        } else {
            None
        },
    };
    Ok(FileTypeStatsResponse {
        volume: volume.to_string(),
        generated_at: now_secs(),
        categories,
        coverage,
    })
}

fn compute_directory_top(
    app: &AppHandle,
    volume: &str,
    parent_path: Option<String>,
    limit: Option<u32>,
    sort_by: Option<String>,
) -> Result<DirectoryTopResponse, String> {
    let handle = read_handle(app, volume)?;
    let index = handle
        .read()
        .map_err(|_| "index is unavailable".to_string())?;
    let stats = app.state::<OverviewCache>().get_or_build(volume, &index);
    let parent = parent_path
        .as_deref()
        .filter(|value| !value.trim().is_empty())
        .and_then(|value| find_slot(&index, volume, value))
        .unwrap_or(0);
    let parent_total = stats_metrics(&stats, &index, parent).0;
    let by_file_count = sort_by.as_deref() == Some("fileCount");
    let mut children = direct_children(&index, parent, true);
    let total_children = children.len() as u64;
    sort_by_size(&index, &stats, &mut children, by_file_count);
    let cap = limit.unwrap_or(10).clamp(1, 50) as usize;
    let items: Vec<DirectorySummary> = children
        .iter()
        .take(cap)
        .map(|slot| {
            let mut summary = dir_entry(&index, &stats, *slot);
            summary.percent_of_parent = if parent_total > 0 {
                summary.size_bytes as f64 * 100.0 / parent_total as f64
            } else {
                0.0
            };
            summary
        })
        .collect();
    Ok(DirectoryTopResponse {
        volume: volume.to_string(),
        parent_path: if parent == 0 {
            volume_root_path(volume)
        } else {
            index.path_of(parent)
        },
        total_children,
        items,
        generated_at: now_secs(),
        coverage: coverage_for_stats(&stats),
    })
}

fn compute_treemap(
    app: &AppHandle,
    volume: &str,
    path: Option<String>,
    limit: Option<u32>,
    include_files: Option<bool>,
) -> Result<OverviewTreemapResponse, String> {
    let handle = read_handle(app, volume)?;
    let index = handle
        .read()
        .map_err(|_| "index is unavailable".to_string())?;
    let stats = app.state::<OverviewCache>().get_or_build(volume, &index);
    let root_slot = path
        .as_deref()
        .filter(|value| !value.trim().is_empty())
        .and_then(|value| find_slot(&index, volume, value))
        .unwrap_or(0);
    let parent_total = stats_metrics(&stats, &index, root_slot).0;
    let include_files = include_files.unwrap_or(false);
    let mut children = direct_children(&index, root_slot, include_files);
    sort_by_size(&index, &stats, &mut children, false);
    let cap = limit.unwrap_or(100).clamp(1, 200) as usize;
    let shown: Vec<DirectorySummary> = children
        .iter()
        .take(cap)
        .map(|slot| {
            let mut summary = dir_entry(&index, &stats, *slot);
            summary.percent_of_parent = if parent_total > 0 {
                summary.size_bytes as f64 * 100.0 / parent_total as f64
            } else {
                0.0
            };
            summary
        })
        .collect();
    let other_bytes: u64 = {
        let shown_total = shown
            .iter()
            .fold(0u64, |sum, item| sum.saturating_add(item.size_bytes));
        parent_total.saturating_sub(shown_total)
    };
    let mut root = dir_entry(&index, &stats, root_slot);
    root.percent_of_parent = 100.0;
    Ok(OverviewTreemapResponse {
        root,
        children: shown,
        other_bytes,
        generated_at: now_secs(),
        coverage: coverage_for_stats(&stats),
    })
}

fn compute_history(app: &AppHandle) -> Vec<ScanHistoryItem> {
    let store = app.state::<IndexStore>();
    let snapshots: Vec<(String, SlotSnapshot)> = match store.state.read() {
        Ok(state) => state
            .volumes
            .iter()
            .map(|(volume, slot)| {
                (
                    volume.clone(),
                    SlotSnapshot::new(
                        slot.status.clone(),
                        slot.engine.clone(),
                        slot.built_at,
                        slot.truncated,
                        slot.stored_count,
                        slot.elapsed_ms,
                        slot.index.clone(),
                    ),
                )
            })
            .collect(),
        Err(_) => return Vec::new(),
    };
    let mut items: Vec<ScanHistoryItem> = snapshots
        .into_iter()
        .map(|(volume, snapshot)| {
            let (file_count, engine) = match &snapshot.index {
                Some(handle) => match handle.read() {
                    Ok(index) => (
                        index.live_count(),
                        if index.mft_built { "mft" } else { "walk" }.to_string(),
                    ),
                    Err(_) => (snapshot.stored_count, snapshot.engine.clone()),
                },
                None => (
                    snapshot.stored_count,
                    if snapshot.engine.is_empty() {
                        "unknown".to_string()
                    } else {
                        snapshot.engine.clone()
                    },
                ),
            };
            let status = if snapshot.status == "error" {
                "failed"
            } else if snapshot.truncated > 0 {
                "partial"
            } else if matches!(snapshot.status.as_str(), "ready" | "stored") {
                "completed"
            } else {
                "partial"
            };
            ScanHistoryItem {
                volume: volume.clone(),
                path: volume_root_path(&volume),
                scanned_at: snapshot.built_at,
                engine: if engine.is_empty() {
                    "unknown".to_string()
                } else {
                    engine
                },
                file_count,
                directory_count: 0,
                elapsed_ms: snapshot.elapsed_ms,
                status: status.to_string(),
            }
        })
        .filter(|item| item.scanned_at > 0)
        .collect();
    items.sort_by(|left, right| right.scanned_at.cmp(&left.scanned_at));
    items.truncate(5);
    items
}

// ---------------------------------------------------------------------------
// Tauri commands
// ---------------------------------------------------------------------------

#[tauri::command]
pub async fn overview_get_summary(
    app: AppHandle,
    preferred_volume: Option<String>,
) -> Result<OverviewSummary, String> {
    tauri::async_runtime::spawn_blocking(move || compute_summary(&app, preferred_volume))
        .await
        .map_err(|err| format!("overview task failed: {err}"))
}

#[tauri::command]
pub async fn overview_get_volumes(app: AppHandle) -> Result<Vec<VolumeSummary>, String> {
    tauri::async_runtime::spawn_blocking(move || compute_volumes(&app))
        .await
        .map_err(|err| format!("overview task failed: {err}"))
}

#[tauri::command]
pub async fn overview_get_file_types(
    app: AppHandle,
    volume: String,
) -> Result<FileTypeStatsResponse, String> {
    let volume = normalize_volume(&volume);
    tauri::async_runtime::spawn_blocking(move || compute_file_types(&app, &volume))
        .await
        .map_err(|err| format!("overview task failed: {err}"))?
}

#[tauri::command]
pub async fn overview_get_directory_top(
    app: AppHandle,
    volume: String,
    parent_path: Option<String>,
    limit: Option<u32>,
    sort_by: Option<String>,
) -> Result<DirectoryTopResponse, String> {
    let volume = normalize_volume(&volume);
    tauri::async_runtime::spawn_blocking(move || {
        compute_directory_top(&app, &volume, parent_path, limit, sort_by)
    })
    .await
    .map_err(|err| format!("overview task failed: {err}"))?
}

#[tauri::command]
pub async fn overview_get_treemap(
    app: AppHandle,
    volume: String,
    path: Option<String>,
    limit: Option<u32>,
    include_files: Option<bool>,
) -> Result<OverviewTreemapResponse, String> {
    let volume = normalize_volume(&volume);
    tauri::async_runtime::spawn_blocking(move || {
        compute_treemap(&app, &volume, path, limit, include_files)
    })
    .await
    .map_err(|err| format!("overview task failed: {err}"))?
}

#[tauri::command]
pub async fn overview_get_history(app: AppHandle) -> Result<Vec<ScanHistoryItem>, String> {
    tauri::async_runtime::spawn_blocking(move || compute_history(&app))
        .await
        .map_err(|err| format!("overview task failed: {err}"))
}

/// Loads any stored index snapshot so the statistics can be computed. This is
/// intentionally a no-op when the index is already resident.
#[tauri::command]
pub fn overview_refresh_stats(
    app: AppHandle,
    volume: Option<String>,
    force: Option<bool>,
) -> Result<(), String> {
    let target = volume.as_deref().map(normalize_volume);
    if force.unwrap_or(false) {
        app.state::<OverviewCache>().invalidate(target.as_deref());
        match &target {
            Some(volume) => {
                if let Some(path) = cache_path(&app, volume) {
                    let _ = fs::remove_file(path);
                }
            }
            None => {
                if let Ok(dir) = app.path().app_data_dir() {
                    let _ = fs::remove_dir_all(dir.join("overview-cache"));
                }
            }
        }
    }
    crate::index::commands::ensure_loaded(app);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_index() -> Index {
        let mut index = Index::new("C");
        let users = index.push_entry(10, 0, "Users", 0x10, 0, 0);
        let docs = index.push_entry(11, users, "docs", 0x10, 0, 0);
        index.push_entry(12, docs, "a.txt", 0, 100, 0);
        index.push_entry(13, docs, "b.mp4", 0, 900, 0);
        index.push_entry(14, 0, "setup.exe", 0, 50, 0);
        index.set_parent(users, 0);
        index.set_parent(docs, users);
        index.set_parent(12, docs);
        index.set_parent(13, docs);
        index.set_parent(14, 0);
        index
    }

    #[test]
    fn subtree_rolls_sizes_and_counts_to_parents() {
        let index = sample_index();
        let subtree = compute_subtree(&index);
        let users = 1usize;
        let docs = 2usize;
        assert_eq!(subtree.bytes[docs], 1_000);
        assert_eq!(subtree.bytes[users], 1_000);
        assert_eq!(subtree.bytes[0], 1_050);
        assert_eq!(subtree.files[docs], 2);
        assert_eq!(subtree.files[0], 3);
        // docs + Users under root, plus the root itself.
        assert_eq!(subtree.dirs[0], 3);
    }

    #[test]
    fn file_type_scan_and_directory_cache_agree_with_the_index() {
        let index = sample_index();
        let types = scan_file_types(&index);
        // a.txt -> document, b.mp4 -> video, setup.exe -> executable.
        assert_eq!(types.type_bytes[3], 100);
        assert_eq!(types.type_bytes[0], 900);
        assert_eq!(types.type_bytes[6], 50);
        assert_eq!(types.type_counts[0], 1);
        assert_eq!(types.type_counts[3], 1);

        let stats = build_volume_stats(&index);
        // Subtree sizes are served from the directory table.
        assert_eq!(stats_metrics(&stats, &index, 2).0, 1_000);
        assert_eq!(stats_metrics(&stats, &index, 1).0, 1_000);
        assert_eq!(stats_metrics(&stats, &index, 0).0, 1_050);
        assert_eq!(stats_metrics(&stats, &index, 0).1, 3);
        // Root/Users/docs minus the root itself.
        assert_eq!(stats_metrics(&stats, &index, 0).2, 2);
    }

    #[test]
    fn persisted_file_types_round_trip_and_reject_bad_input() {
        let data = PersistedFileTypes {
            generation: 7,
            index_built_at: 1_700_000_000,
            truncated: 4,
            type_bytes: [1, 2, 3, 4, 5, 6, 7, 8, 9],
            type_counts: [9, 8, 7, 6, 5, 4, 3, 2, 1],
        };
        let bytes = encode_file_types("C", &data);
        let decoded = decode_file_types("C", &bytes).expect("valid cache");
        assert_eq!(decoded.generation, 7);
        assert_eq!(decoded.truncated, 4);
        assert_eq!(decoded.type_bytes[8], 9);
        assert_eq!(decoded.type_counts[0], 9);
        // Wrong volume, corrupted checksum and truncated data are rejected.
        assert!(decode_file_types("D", &bytes).is_none());
        let mut corrupted = bytes.clone();
        corrupted[12] ^= 0xff;
        assert!(decode_file_types("C", &corrupted).is_none());
        assert!(decode_file_types("C", &bytes[..bytes.len() - 1]).is_none());
    }

    #[test]
    fn atomic_cache_write_round_trips_on_disk() {
        let dir = std::env::temp_dir().join(format!("ncduwin-overview-cache-{}", std::process::id()));
        let path = dir.join("C.stats");
        let mut data = PersistedFileTypes {
            generation: 3,
            index_built_at: 1,
            truncated: 0,
            type_bytes: [0; 9],
            type_counts: [0; 9],
        };
        data.type_bytes[0] = 42;
        write_file_types_atomic(&path, &encode_file_types("C", &data));
        let loaded = load_file_types(&path, "C").expect("cache should load");
        assert_eq!(loaded.generation, 3);
        assert_eq!(loaded.type_bytes[0], 42);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn cache_is_reused_until_the_index_generation_changes() {
        let mut index = sample_index();
        let cache = OverviewCache::default();
        let first = cache.get_or_build("C", &index);
        let second = cache.get_or_build("C", &index);
        assert!(Arc::ptr_eq(&first, &second));

        index.version = index.version.wrapping_add(1);
        let rebuilt = cache.get_or_build("C", &index);
        assert!(!Arc::ptr_eq(&first, &rebuilt));
        assert_eq!(rebuilt.generation, index.version);

        cache.invalidate(Some("C"));
        let after_clear = cache.get_or_build("C", &index);
        assert!(!Arc::ptr_eq(&rebuilt, &after_clear));
    }

    #[test]
    fn extensions_map_to_the_same_categories_as_the_frontend() {
        assert_eq!(category_of_ext("mp4"), 0);
        assert_eq!(category_of_ext("png"), 1);
        assert_eq!(category_of_ext("txt"), 3);
        assert_eq!(category_of_ext("zip"), 4);
        assert_eq!(category_of_ext("ts"), 5);
        assert_eq!(category_of_ext("exe"), 6);
        assert_eq!(category_of_ext("sqlite"), 7);
        assert_eq!(category_of_ext(""), 8);
        assert_eq!(category_of_ext("unknown-ext"), 8);
    }

    #[test]
    fn find_slot_walks_the_path_and_handles_the_drive_root() {
        let index = sample_index();
        assert_eq!(find_slot(&index, "C", "C:\\"), Some(0));
        assert_eq!(find_slot(&index, "C", "C:\\Users"), Some(1));
        assert_eq!(find_slot(&index, "C", "C:\\Users\\docs\\a.txt"), Some(3));
        assert_eq!(find_slot(&index, "C", "C:\\missing"), None);
    }
}
