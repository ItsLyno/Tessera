use std::collections::{BTreeSet, HashMap, HashSet};
use std::fs::{self, File};
use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use walkdir::WalkDir;

use crate::games::Game;
use crate::hash_cache::HashCache;
use crate::manifest::Manifest;
use crate::mo2::Instance;
use crate::modlist::{EntryState, ModList};
use crate::state::State;
use crate::tree::{self, FileEntry};
use crate::{Error, Result};

const ROOT_CONFIG_FILES: &[&str] = &["ModOrganizer.ini", "categories.dat"];
const LYNO_STATE_FILES: &[&str] = &[".lyno/state.json", ".lyno/manifest.json", ".lyno/coop"];
const IO_CHUNK: usize = 256 * 1024;
const META_SUFFIX: &str = ".meta.json";
const FILES_SUFFIX: &str = ".files.zst";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum BackupScope {
    Full,
    UserAndConfig,
    ConfigOnly,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum BackupTrigger {
    Manual,
    AutoUpdate,
    AutoSwitch,
    AutoBeforeRestore,
}

impl BackupTrigger {
    pub fn is_auto(self) -> bool {
        matches!(self, Self::AutoUpdate | Self::AutoSwitch)
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupSummary {
    pub id: u64,
    pub name: String,
    pub game: String,
    pub instance_name: String,
    pub instance_dir: PathBuf,
    #[serde(default)]
    pub build_version: Option<String>,
    pub scope: BackupScope,
    pub trigger: BackupTrigger,
    pub created_at: u64,
    pub total_files: usize,
    pub total_bytes: u64,
    pub stored_bytes: u64,
    pub mods_count: usize,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupList {
    pub backups: Vec<BackupSummary>,
    pub store_bytes: u64,
    pub store_dir: PathBuf,
}

#[derive(Debug, Clone)]
pub struct CreateRequest {
    pub name: String,
    pub game: String,
    pub instance_name: String,
    pub scope: BackupScope,
    pub trigger: BackupTrigger,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RestoreReport {
    pub restored_files: usize,
    pub reused_files: usize,
    pub removed_files: usize,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GcReport {
    pub removed_blobs: usize,
    pub freed_bytes: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Event {
    Step { index: usize, total: usize, label: String },
    Bytes { done: u64, total: u64 },
    Done,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct BackupFile {
    path: String,
    size: u64,
    hash: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SnapshotPayload {
    files: Vec<BackupFile>,
    #[serde(default)]
    empty_dirs: Vec<String>,
}

#[derive(Debug, Clone)]
pub struct Store {
    root: PathBuf,
}

impl Store {
    pub fn new(root: impl Into<PathBuf>) -> Self {
        Self { root: root.into() }
    }

    pub fn root(&self) -> &Path {
        &self.root
    }

    pub fn blobs_dir(&self) -> PathBuf {
        self.root.join("blobs")
    }

    pub fn snapshots_dir(&self) -> PathBuf {
        self.root.join("snapshots")
    }

    pub fn blob_path(&self, hash: &str) -> PathBuf {
        let prefix = hash.get(..2).unwrap_or("00");
        self.blobs_dir().join(prefix).join(hash)
    }

    fn hash_cache_path(&self) -> PathBuf {
        self.root.join("hash-cache.json")
    }

    fn tmp_dir(&self) -> PathBuf {
        self.blobs_dir().join(".tmp")
    }

    fn meta_path(&self, id: u64) -> PathBuf {
        self.snapshots_dir().join(format!("{id}{META_SUFFIX}"))
    }

    fn files_path(&self, id: u64) -> PathBuf {
        self.snapshots_dir().join(format!("{id}{FILES_SUFFIX}"))
    }
}

struct ScannedInstance {
    files: Vec<FileEntry>,
    empty_dirs: Vec<String>,
    mods_count: usize,
    build_version: Option<String>,
}

fn check_cancelled(cancel: &AtomicBool) -> Result<()> {
    if cancel.load(Ordering::Relaxed) { Err(Error::Cancelled) } else { Ok(()) }
}

fn now_ms() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_millis() as u64)
}

fn is_safe_rel(rel: &str) -> bool {
    crate::archive::is_safe(rel) && !rel.contains('\\')
}

fn file_entry_at(abs: &Path, rel: String) -> Result<Option<FileEntry>> {
    let meta = match fs::metadata(abs) {
        Ok(m) if m.is_file() => m,
        Ok(_) => return Ok(None),
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(Error::io(abs, e)),
    };
    let mtime = meta.modified().ok().and_then(|t| t.duration_since(UNIX_EPOCH).ok()).map_or(0, |d| d.as_nanos() as u64);
    Ok(Some(FileEntry { path: rel, size: meta.len(), mtime }))
}

fn is_separator(folder: &str) -> bool {
    folder.ends_with("_separator")
}

fn is_build_folder(state: &State, folder: &str) -> bool {
    state.is_managed_folder(folder) || state.separators.contains(folder)
}

fn walk_tree(
    root: &Path,
    prefix: &str,
    keep_file: &dyn Fn(&str) -> bool,
    collect_empty: bool,
    files: &mut Vec<FileEntry>,
    empty_dirs: &mut BTreeSet<String>,
) -> Result<()> {
    if !root.is_dir() {
        return Ok(());
    }
    let mut dirs_seen = Vec::new();
    let mut non_empty_dirs: HashSet<String> = HashSet::new();
    for entry in WalkDir::new(root).follow_links(false) {
        let entry = entry.map_err(|e| {
            let p = e.path().map(Path::to_path_buf).unwrap_or_else(|| root.to_path_buf());
            Error::io(p, e.into())
        })?;
        let rel = entry.path().strip_prefix(root).expect("walkdir stays under root");
        let rel_slash = tree::to_slash(rel);
        if entry.file_type().is_dir() {
            if collect_empty && !rel_slash.is_empty() {
                dirs_seen.push(format!("{prefix}/{rel_slash}"));
            }
            continue;
        }
        if !entry.file_type().is_file() {
            continue;
        }
        if !keep_file(&rel_slash) {
            continue;
        }
        let full_rel = format!("{prefix}/{rel_slash}");
        let meta = entry.metadata().map_err(|e| Error::io(entry.path(), e.into()))?;
        let mtime = meta.modified().ok().and_then(|t| t.duration_since(UNIX_EPOCH).ok()).map_or(0, |d| d.as_nanos() as u64);
        files.push(FileEntry { path: full_rel.clone(), size: meta.len(), mtime });
        if collect_empty {
            let mut cur = full_rel.as_str();
            while let Some((parent, _)) = cur.rsplit_once('/') {
                if !non_empty_dirs.insert(parent.to_owned()) {
                    break;
                }
                cur = parent;
            }
        }
    }
    if collect_empty {
        if files.iter().all(|f| !f.path.starts_with(&format!("{prefix}/"))) && dirs_seen.is_empty() {
            empty_dirs.insert(prefix.to_owned());
        } else {
            for d in dirs_seen {
                if !non_empty_dirs.contains(&d) {
                    empty_dirs.insert(d);
                }
            }
        }
    }
    Ok(())
}

fn scan_instance(inst: &Instance, game: &Game, scope: BackupScope) -> Result<ScannedInstance> {
    let state = State::load(&crate::install::state_path(inst)).unwrap_or_default();
    let mut files = Vec::new();
    let mut empty_dirs = BTreeSet::new();
    let mut mods_count = 0usize;

    for rel in ROOT_CONFIG_FILES {
        if let Some(entry) = file_entry_at(&inst.root().join(rel), (*rel).to_owned())? {
            files.push(entry);
        }
    }

    walk_tree(
        &inst.root().join("profiles"),
        "profiles",
        &|rel| !rel.to_ascii_lowercase().ends_with(".log"),
        true,
        &mut files,
        &mut empty_dirs,
    )?;

    walk_tree(
        &inst.overwrite_dir(),
        "overwrite",
        &|rel| !game.rules.is_generated(rel),
        true,
        &mut files,
        &mut empty_dirs,
    )?;

    if scope == BackupScope::Full {
        for rel in LYNO_STATE_FILES {
            if let Some(entry) = file_entry_at(&tree::from_slash(inst.root(), rel), (*rel).to_owned())? {
                files.push(entry);
            }
        }
        walk_tree(&inst.root().join(".lyno/files"), ".lyno/files", &|_| true, false, &mut files, &mut empty_dirs)?;
    }

    for folder in inst.mod_folders()? {
        let mod_root = inst.mods_dir().join(&folder);
        let mod_prefix = format!("mods/{folder}");
        let build_folder = is_build_folder(&state, &folder);
        match scope {
            BackupScope::Full => {
                if !is_separator(&folder) {
                    mods_count += 1;
                }
                walk_tree(
                    &mod_root,
                    &mod_prefix,
                    &|rel| !game.rules.is_generated(rel),
                    true,
                    &mut files,
                    &mut empty_dirs,
                )?;
            }
            BackupScope::UserAndConfig => {
                if !build_folder {
                    if !is_separator(&folder) {
                        mods_count += 1;
                    }
                    walk_tree(
                        &mod_root,
                        &mod_prefix,
                        &|rel| !game.rules.is_generated(rel),
                        true,
                        &mut files,
                        &mut empty_dirs,
                    )?;
                } else {
                    walk_tree(
                        &mod_root,
                        &mod_prefix,
                        &|rel| !game.rules.is_generated(rel) && game.rules.is_settings(rel),
                        false,
                        &mut files,
                        &mut empty_dirs,
                    )?;
                }
            }
            BackupScope::ConfigOnly => {
                walk_tree(
                    &mod_root,
                    &mod_prefix,
                    &|rel| !game.rules.is_generated(rel) && game.rules.is_settings(rel),
                    false,
                    &mut files,
                    &mut empty_dirs,
                )?;
            }
        }
    }

    files.sort_by(|a, b| a.path.cmp(&b.path));
    Ok(ScannedInstance {
        files,
        empty_dirs: empty_dirs.into_iter().collect(),
        mods_count,
        build_version: state.build_version,
    })
}

fn blob_exists_with_size(path: &Path, expected_size: u64) -> bool {
    fs::metadata(path).is_ok_and(|m| m.is_file() && m.len() == expected_size)
}

fn hash_file_cancellable(path: &Path, cancel: &AtomicBool, buf: &mut [u8]) -> Result<String> {
    let mut file = File::open(path).map_err(|e| Error::io(path, e))?;
    let mut hasher = blake3::Hasher::new();
    loop {
        check_cancelled(cancel)?;
        let n = file.read(buf).map_err(|e| Error::io(path, e))?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
    }
    Ok(hasher.finalize().to_hex().to_string())
}

fn copy_and_hash_cancellable(
    src: &Path,
    dst_tmp: &Path,
    cancel: &AtomicBool,
    buf: &mut [u8],
    on_chunk: &mut dyn FnMut(u64),
) -> Result<String> {
    if let Some(parent) = dst_tmp.parent() {
        fs::create_dir_all(parent).map_err(|e| Error::io(parent, e))?;
    }
    let mut input = File::open(src).map_err(|e| Error::io(src, e))?;
    let mut output = File::create(dst_tmp).map_err(|e| Error::io(dst_tmp, e))?;
    let mut hasher = blake3::Hasher::new();
    let res = (|| -> Result<String> {
        loop {
            check_cancelled(cancel)?;
            let n = input.read(buf).map_err(|e| Error::io(src, e))?;
            if n == 0 {
                break;
            }
            output.write_all(&buf[..n]).map_err(|e| Error::io(dst_tmp, e))?;
            hasher.update(&buf[..n]);
            on_chunk(n as u64);
        }
        output.flush().map_err(|e| Error::io(dst_tmp, e))?;
        Ok(hasher.finalize().to_hex().to_string())
    })();
    if res.is_err() {
        let _ = fs::remove_file(dst_tmp);
    }
    res
}

fn next_snapshot_id(store: &Store) -> u64 {
    let existing_max = list_summaries(store).unwrap_or_default().into_iter().map(|s| s.id).max().unwrap_or(0);
    now_ms().max(existing_max + 1)
}

fn write_atomic_bytes(path: &Path, bytes: &[u8]) -> Result<()> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| Error::io(parent, e))?;
    }
    let tmp = PathBuf::from(format!("{}.tmp", path.display()));
    fs::write(&tmp, bytes).map_err(|e| Error::io(&tmp, e))?;
    if let Err(e) = fs::rename(&tmp, path) {
        let _ = fs::remove_file(&tmp);
        return Err(Error::io(path, e));
    }
    Ok(())
}

fn write_payload(store: &Store, id: u64, payload: &SnapshotPayload) -> Result<()> {
    let json = serde_json::to_vec(payload)?;
    let compressed = zstd::encode_all(json.as_slice(), 3).map_err(|e| Error::io(store.files_path(id), e))?;
    write_atomic_bytes(&store.files_path(id), &compressed)
}

fn read_payload(store: &Store, id: u64) -> Result<SnapshotPayload> {
    let path = store.files_path(id);
    let bytes = fs::read(&path).map_err(|e| Error::io(&path, e))?;
    let decoded = zstd::decode_all(bytes.as_slice()).map_err(|e| Error::io(&path, e))?;
    Ok(serde_json::from_slice(&decoded)?)
}

fn read_summary(store: &Store, id: u64) -> Result<BackupSummary> {
    let path = store.meta_path(id);
    let text = fs::read_to_string(&path).map_err(|e| Error::io(&path, e))?;
    Ok(serde_json::from_str(&text)?)
}

fn list_summaries(store: &Store) -> Result<Vec<BackupSummary>> {
    let dir = store.snapshots_dir();
    if !dir.is_dir() {
        return Ok(Vec::new());
    }
    let mut out = Vec::new();
    for entry in fs::read_dir(&dir).map_err(|e| Error::io(&dir, e))? {
        let entry = entry.map_err(|e| Error::io(&dir, e))?;
        let name = entry.file_name();
        let name = name.to_string_lossy();
        if !name.ends_with(META_SUFFIX) {
            continue;
        }
        if let Ok(text) = fs::read_to_string(entry.path()) {
            if let Ok(summary) = serde_json::from_str::<BackupSummary>(&text) {
                out.push(summary);
            }
        }
    }
    out.sort_by_key(|a| std::cmp::Reverse(a.id));
    Ok(out)
}

fn blobs_disk_usage(store: &Store) -> u64 {
    let dir = store.blobs_dir();
    if !dir.is_dir() {
        return 0;
    }
    let mut total = 0u64;
    for entry in WalkDir::new(&dir).follow_links(false).into_iter().flatten() {
        if entry.file_type().is_file() {
            let in_tmp = entry.path().parent().and_then(Path::file_name).is_some_and(|n| n == ".tmp");
            if !in_tmp {
                if let Ok(meta) = entry.metadata() {
                    total += meta.len();
                }
            }
        }
    }
    total
}

pub fn create(
    store: &Store,
    inst: &Instance,
    game: &Game,
    req: &CreateRequest,
    cancel: &AtomicBool,
    on_event: &mut dyn FnMut(Event),
) -> Result<BackupSummary> {
    check_cancelled(cancel)?;
    on_event(Event::Step { index: 1, total: 3, label: "Сканирование файлов".into() });
    let scanned = scan_instance(inst, game, req.scope)?;
    check_cancelled(cancel)?;

    let total_bytes: u64 = scanned.files.iter().map(|f| f.size).sum();
    let total_files = scanned.files.len();
    on_event(Event::Step { index: 2, total: 3, label: "Сохранение файлов".into() });
    on_event(Event::Bytes { done: 0, total: total_bytes });

    fs::create_dir_all(store.blobs_dir()).map_err(|e| Error::io(store.blobs_dir(), e))?;
    fs::create_dir_all(store.snapshots_dir()).map_err(|e| Error::io(store.snapshots_dir(), e))?;

    let mut cache = HashCache::load(store.hash_cache_path());
    let inst_key = inst.root().to_string_lossy().replace('\\', "/");
    let mut buf = vec![0u8; IO_CHUNK];
    let mut backed_files = Vec::with_capacity(total_files);
    let mut done_bytes = 0u64;
    let mut stored_bytes = 0u64;
    let tmp_dir = store.tmp_dir();
    let pid = std::process::id();

    for (idx, f) in scanned.files.iter().enumerate() {
        check_cancelled(cancel)?;
        let cache_key = format!("{inst_key}\0{}", f.path);
        let src = tree::from_slash(inst.root(), &f.path);

        let cached_hash = cache
            .get(&cache_key, f)
            .filter(|h| blob_exists_with_size(&store.blob_path(h), f.size))
            .map(str::to_owned);

        let hash = if let Some(h) = cached_hash {
            done_bytes += f.size;
            on_event(Event::Bytes { done: done_bytes, total: total_bytes });
            h
        } else {
            let computed = hash_file_cancellable(&src, cancel, &mut buf)?;
            let blob = store.blob_path(&computed);
            if blob_exists_with_size(&blob, f.size) {
                done_bytes += f.size;
                on_event(Event::Bytes { done: done_bytes, total: total_bytes });
            } else {
                let tmp = tmp_dir.join(format!("{pid}-{idx}.tmp"));
                let base_done = done_bytes;
                let mut copied = 0u64;
                let copied_hash = copy_and_hash_cancellable(&src, &tmp, cancel, &mut buf, &mut |n| {
                    copied += n;
                    on_event(Event::Bytes { done: (base_done + copied).min(total_bytes), total: total_bytes });
                })?;
                let target_blob = store.blob_path(&copied_hash);
                if blob_exists_with_size(&target_blob, copied) {
                    let _ = fs::remove_file(&tmp);
                } else {
                    if let Some(parent) = target_blob.parent() {
                        fs::create_dir_all(parent).map_err(|e| Error::io(parent, e))?;
                    }
                    if let Err(e) = fs::rename(&tmp, &target_blob) {
                        let _ = fs::remove_file(&tmp);
                        if !blob_exists_with_size(&target_blob, copied) {
                            return Err(Error::io(&target_blob, e));
                        }
                    }
                    stored_bytes += copied;
                }
                done_bytes += f.size;
                on_event(Event::Bytes { done: done_bytes.min(total_bytes), total: total_bytes });
                cache.insert(cache_key, f, copied_hash.clone());
                cache.save_if_due()?;
                backed_files.push(BackupFile { path: f.path.clone(), size: copied, hash: copied_hash });
                continue;
            }
            cache.insert(cache_key, f, computed.clone());
            cache.save_if_due()?;
            computed
        };

        backed_files.push(BackupFile { path: f.path.clone(), size: f.size, hash });
    }

    cache.save()?;
    check_cancelled(cancel)?;
    on_event(Event::Step { index: 3, total: 3, label: "Запись снимка".into() });

    let id = next_snapshot_id(store);
    let payload = SnapshotPayload { files: backed_files, empty_dirs: scanned.empty_dirs };
    write_payload(store, id, &payload)?;

    let summary = BackupSummary {
        id,
        name: req.name.clone(),
        game: req.game.clone(),
        instance_name: req.instance_name.clone(),
        instance_dir: inst.root().to_path_buf(),
        build_version: scanned.build_version,
        scope: req.scope,
        trigger: req.trigger,
        created_at: now_ms(),
        total_files,
        total_bytes,
        stored_bytes,
        mods_count: scanned.mods_count,
    };
    write_atomic_bytes(&store.meta_path(id), serde_json::to_string_pretty(&summary)?.as_bytes())?;
    on_event(Event::Done);
    Ok(summary)
}

pub fn list(store: &Store) -> Result<BackupList> {
    let backups = list_summaries(store)?;
    let store_bytes = blobs_disk_usage(store);
    Ok(BackupList { backups, store_bytes, store_dir: store.root().to_path_buf() })
}

fn mod_folder_of(rel: &str) -> Option<&str> {
    rel.strip_prefix("mods/")?.split('/').next().filter(|s| !s.is_empty())
}

fn is_settings_only_mod_target(scope: BackupScope, current_state: &State, rel: &str) -> bool {
    let Some(folder) = mod_folder_of(rel) else {
        return false;
    };
    match scope {
        BackupScope::Full => false,
        BackupScope::UserAndConfig => is_build_folder(current_state, folder),
        BackupScope::ConfigOnly => true,
    }
}

fn is_dir_restorable(scope: BackupScope, current_state: &State, rel: &str) -> bool {
    match scope {
        BackupScope::Full => true,
        BackupScope::UserAndConfig => match mod_folder_of(rel) {
            Some(folder) => !is_build_folder(current_state, folder),
            None => true,
        },
        BackupScope::ConfigOnly => !rel.starts_with("mods/") && rel != "mods",
    }
}

fn capture_profile_modlists(inst: &Instance) -> HashMap<String, ModList> {
    let mut out = HashMap::new();
    for profile in crate::profiles::list(inst).unwrap_or_default() {
        if let Ok(list) = ModList::load(&inst.modlist_path(&profile)) {
            out.insert(profile, list);
        }
    }
    out
}

fn reconcile_modlist(
    inst: &Instance,
    restored: &ModList,
    previous: Option<&ModList>,
    build: Option<(&Manifest, &State)>,
) -> ModList {
    let mods_dir = inst.mods_dir();
    let mut list = restored.clone();
    list.entries.retain(|e| e.state == EntryState::Unmanaged || mods_dir.join(&e.name).is_dir());
    let known: HashSet<String> = list.entries.iter().map(|e| e.name.clone()).collect();
    if let Some(prev) = previous {
        for e in prev.entries.iter().filter(|e| !known.contains(&e.name)) {
            if e.state != EntryState::Unmanaged && !mods_dir.join(&e.name).is_dir() {
                continue;
            }
            let mut e = e.clone();
            if e.state == EntryState::Enabled {
                e.state = EntryState::Disabled;
            }
            list.entries.push(e);
        }
    }
    match build {
        Some((manifest, state)) => crate::plan::target_modlist(manifest, state, &list),
        None => list,
    }
}

fn prune_empty_dirs(root: &Path, prefix: &str, keep_dirs: &HashSet<String>) {
    if !root.is_dir() {
        return;
    }
    let mut dirs: Vec<(PathBuf, String)> = WalkDir::new(root)
        .follow_links(false)
        .into_iter()
        .flatten()
        .filter(|e| e.file_type().is_dir())
        .filter_map(|e| {
            let rel = e.path().strip_prefix(root).ok()?;
            let slash = tree::to_slash(rel);
            if slash.is_empty() {
                return None;
            }
            Some((e.into_path(), format!("{prefix}/{slash}")))
        })
        .collect();
    dirs.sort_by_key(|a| std::cmp::Reverse(a.1.len()));
    for (abs, rel) in dirs {
        if keep_dirs.contains(&rel) {
            continue;
        }
        let is_empty = fs::read_dir(&abs).ok().is_some_and(|mut it| it.next().is_none());
        if is_empty {
            let _ = fs::remove_dir(&abs);
        }
    }
}

fn removable_files_for_scope(inst: &Instance, game: &Game, scope: BackupScope, current_state: &State) -> Result<Vec<String>> {
    let mut files = Vec::new();
    let mut empty = BTreeSet::new();

    walk_tree(
        &inst.root().join("profiles"),
        "profiles",
        &|rel| !rel.to_ascii_lowercase().ends_with(".log"),
        false,
        &mut files,
        &mut empty,
    )?;
    walk_tree(
        &inst.overwrite_dir(),
        "overwrite",
        &|rel| !game.rules.is_generated(rel),
        false,
        &mut files,
        &mut empty,
    )?;

    match scope {
        BackupScope::Full => {
            for rel in LYNO_STATE_FILES {
                if let Some(entry) = file_entry_at(&tree::from_slash(inst.root(), rel), (*rel).to_owned())? {
                    files.push(entry);
                }
            }
            walk_tree(&inst.root().join(".lyno/files"), ".lyno/files", &|_| true, false, &mut files, &mut empty)?;
            for folder in inst.mod_folders()? {
                walk_tree(
                    &inst.mods_dir().join(&folder),
                    &format!("mods/{folder}"),
                    &|rel| !game.rules.is_generated(rel),
                    false,
                    &mut files,
                    &mut empty,
                )?;
            }
        }
        BackupScope::UserAndConfig => {
            for folder in inst.mod_folders()? {
                if !is_build_folder(current_state, &folder) {
                    walk_tree(
                        &inst.mods_dir().join(&folder),
                        &format!("mods/{folder}"),
                        &|rel| !game.rules.is_generated(rel),
                        false,
                        &mut files,
                        &mut empty,
                    )?;
                }
            }
        }
        BackupScope::ConfigOnly => {}
    }

    Ok(files.into_iter().map(|f| f.path).collect())
}

pub fn restore(
    store: &Store,
    inst: &Instance,
    game: &Game,
    id: u64,
    installed_manifest: Option<&Manifest>,
    cancel: &AtomicBool,
    on_event: &mut dyn FnMut(Event),
) -> Result<RestoreReport> {
    check_cancelled(cancel)?;
    on_event(Event::Step { index: 1, total: 3, label: "Проверка целостности бекапа".into() });
    let summary = read_summary(store, id)?;
    let payload = read_payload(store, id)?;

    let mut checked_blobs: HashSet<&str> = HashSet::new();
    for f in &payload.files {
        if !is_safe_rel(&f.path) {
            return Err(Error::Integrity(format!("unsafe path in backup: {}", f.path)));
        }
        if checked_blobs.insert(f.hash.as_str()) {
            let blob = store.blob_path(&f.hash);
            if !blob_exists_with_size(&blob, f.size) {
                return Err(Error::Integrity(format!("missing or truncated backup blob for {}", f.path)));
            }
        }
    }
    for d in &payload.empty_dirs {
        if !is_safe_rel(d) {
            return Err(Error::Integrity(format!("unsafe directory path in backup: {d}")));
        }
    }

    let current_state = State::load(&crate::install::state_path(inst)).unwrap_or_default();
    let prev_modlists = if summary.scope != BackupScope::Full {
        capture_profile_modlists(inst)
    } else {
        HashMap::new()
    };

    let total_bytes: u64 = payload.files.iter().map(|f| f.size).sum();
    on_event(Event::Step { index: 2, total: 3, label: "Восстановление файлов".into() });
    on_event(Event::Bytes { done: 0, total: total_bytes });

    let mut buf = vec![0u8; IO_CHUNK];
    let mut done_bytes = 0u64;
    let mut restored_files = 0usize;
    let mut reused_files = 0usize;
    let mut expected_paths: HashSet<String> = HashSet::with_capacity(payload.files.len());
    let mut restored_profiles: BTreeSet<String> = BTreeSet::new();

    for f in &payload.files {
        check_cancelled(cancel)?;
        if is_settings_only_mod_target(summary.scope, &current_state, &f.path) {
            if let Some(folder) = mod_folder_of(&f.path) {
                if !inst.mods_dir().join(folder).is_dir() {
                    done_bytes += f.size;
                    on_event(Event::Bytes { done: done_bytes, total: total_bytes });
                    continue;
                }
            }
        }
        expected_paths.insert(f.path.clone());
        if let Some(rest) = f.path.strip_prefix("profiles/") {
            if let Some((profile, file)) = rest.split_once('/') {
                if file.eq_ignore_ascii_case("modlist.txt") {
                    restored_profiles.insert(profile.to_owned());
                }
            }
        }

        let target = tree::from_slash(inst.root(), &f.path);
        if blob_exists_with_size(&target, f.size) {
            let current_hash = hash_file_cancellable(&target, cancel, &mut buf)?;
            if current_hash == f.hash {
                reused_files += 1;
                done_bytes += f.size;
                on_event(Event::Bytes { done: done_bytes, total: total_bytes });
                continue;
            }
        }

        let blob = store.blob_path(&f.hash);
        let tmp = PathBuf::from(format!("{}.lyno-restore-tmp", target.display()));
        let base_done = done_bytes;
        let mut copied = 0u64;
        let verified_hash = copy_and_hash_cancellable(&blob, &tmp, cancel, &mut buf, &mut |n| {
            copied += n;
            on_event(Event::Bytes { done: (base_done + copied).min(total_bytes), total: total_bytes });
        })?;
        if verified_hash != f.hash {
            let _ = fs::remove_file(&tmp);
            return Err(Error::Integrity(format!("corrupt backup blob for {}", f.path)));
        }
        if let Err(e) = fs::rename(&tmp, &target) {
            let _ = fs::remove_file(&tmp);
            return Err(Error::io(&target, e));
        }
        restored_files += 1;
        done_bytes += f.size;
        on_event(Event::Bytes { done: done_bytes.min(total_bytes), total: total_bytes });
    }

    let mut keep_dirs: HashSet<String> = HashSet::new();
    for d in &payload.empty_dirs {
        if is_dir_restorable(summary.scope, &current_state, d) {
            fs::create_dir_all(tree::from_slash(inst.root(), d)).map_err(|e| Error::io(d, e))?;
            keep_dirs.insert(d.clone());
            let mut cur = d.as_str();
            while let Some((parent, _)) = cur.rsplit_once('/') {
                keep_dirs.insert(parent.to_owned());
                cur = parent;
            }
        }
    }
    for p in &expected_paths {
        let mut cur = p.as_str();
        while let Some((parent, _)) = cur.rsplit_once('/') {
            if !keep_dirs.insert(parent.to_owned()) {
                break;
            }
            cur = parent;
        }
    }

    on_event(Event::Step { index: 3, total: 3, label: "Очистка лишних файлов".into() });
    let mut removed_files = 0usize;
    for rel in removable_files_for_scope(inst, game, summary.scope, &current_state)? {
        check_cancelled(cancel)?;
        if !expected_paths.contains(&rel) {
            let abs = tree::from_slash(inst.root(), &rel);
            match fs::remove_file(&abs) {
                Ok(()) => removed_files += 1,
                Err(e) if e.kind() == io::ErrorKind::NotFound => {}
                Err(e) => return Err(Error::io(&abs, e)),
            }
        }
    }

    prune_empty_dirs(&inst.root().join("profiles"), "profiles", &keep_dirs);
    prune_empty_dirs(&inst.overwrite_dir(), "overwrite", &keep_dirs);
    match summary.scope {
        BackupScope::Full => {
            prune_empty_dirs(&inst.mods_dir(), "mods", &keep_dirs);
            prune_empty_dirs(&inst.root().join(".lyno/files"), ".lyno/files", &keep_dirs);
        }
        BackupScope::UserAndConfig => {
            for folder in inst.mod_folders()? {
                if !is_build_folder(&current_state, &folder) {
                    let rel = format!("mods/{folder}");
                    let abs = inst.mods_dir().join(&folder);
                    prune_empty_dirs(&abs, &rel, &keep_dirs);
                    if !keep_dirs.contains(&rel)
                        && fs::read_dir(&abs).ok().is_some_and(|mut it| it.next().is_none())
                    {
                        let _ = fs::remove_dir(&abs);
                    }
                }
            }
        }
        BackupScope::ConfigOnly => {}
    }

    if summary.scope != BackupScope::Full {
        let build_ctx = installed_manifest
            .filter(|_| {
                current_state.build_version.is_some()
                    && (summary.scope == BackupScope::ConfigOnly || summary.build_version != current_state.build_version)
            })
            .map(|m| (m, &current_state));
        for profile in restored_profiles {
            let path = inst.modlist_path(&profile);
            if let Ok(restored_list) = ModList::load(&path) {
                let reconciled = reconcile_modlist(inst, &restored_list, prev_modlists.get(&profile), build_ctx);
                reconciled.save(&path)?;
            }
        }
    }

    on_event(Event::Done);
    Ok(RestoreReport { restored_files, reused_files, removed_files })
}

pub fn delete(store: &Store, id: u64) -> Result<GcReport> {
    let meta = store.meta_path(id);
    if !meta.is_file() {
        return Err(Error::Manifest(format!("no backup {id}")));
    }
    fs::remove_file(&meta).map_err(|e| Error::io(&meta, e))?;
    let files = store.files_path(id);
    if files.exists() {
        fs::remove_file(&files).map_err(|e| Error::io(&files, e))?;
    }
    gc(store)
}

pub fn prune_auto(store: &Store, instance_dir: &Path, keep: usize) -> Result<GcReport> {
    let summaries = list_summaries(store)?;
    let mut removed = false;
    let mut seen = 0usize;
    for s in summaries {
        if !s.trigger.is_auto() || s.instance_dir != instance_dir {
            continue;
        }
        seen += 1;
        if seen > keep {
            let meta = store.meta_path(s.id);
            if meta.exists() {
                fs::remove_file(&meta).map_err(|e| Error::io(&meta, e))?;
            }
            let files = store.files_path(s.id);
            if files.exists() {
                fs::remove_file(&files).map_err(|e| Error::io(&files, e))?;
            }
            removed = true;
        }
    }
    if removed { gc(store) } else { Ok(GcReport { removed_blobs: 0, freed_bytes: 0 }) }
}

pub fn gc(store: &Store) -> Result<GcReport> {
    let tmp_dir = store.tmp_dir();
    if tmp_dir.is_dir() {
        let _ = fs::remove_dir_all(&tmp_dir);
    }

    let valid_ids: HashSet<u64> = list_summaries(store)?.into_iter().map(|s| s.id).collect();
    let snaps_dir = store.snapshots_dir();
    if snaps_dir.is_dir() {
        for entry in fs::read_dir(&snaps_dir).map_err(|e| Error::io(&snaps_dir, e))? {
            let entry = entry.map_err(|e| Error::io(&snaps_dir, e))?;
            let name = entry.file_name();
            let name = name.to_string_lossy();
            if name.ends_with(".tmp") {
                let _ = fs::remove_file(entry.path());
            } else if let Some(stem) = name.strip_suffix(FILES_SUFFIX) {
                let keep = stem.parse::<u64>().ok().is_some_and(|id| valid_ids.contains(&id));
                if !keep {
                    let _ = fs::remove_file(entry.path());
                }
            }
        }
    }

    let mut referenced: HashSet<String> = HashSet::new();
    for id in &valid_ids {
        if let Ok(payload) = read_payload(store, *id) {
            for f in payload.files {
                referenced.insert(f.hash);
            }
        }
    }

    let mut removed_blobs = 0usize;
    let mut freed_bytes = 0u64;
    let blobs_dir = store.blobs_dir();
    if blobs_dir.is_dir() {
        let mut subdirs = Vec::new();
        for entry in fs::read_dir(&blobs_dir).map_err(|e| Error::io(&blobs_dir, e))? {
            let entry = entry.map_err(|e| Error::io(&blobs_dir, e))?;
            if !entry.file_type().map_err(|e| Error::io(entry.path(), e))?.is_dir() {
                continue;
            }
            subdirs.push(entry.path());
        }
        for sub in subdirs {
            for entry in fs::read_dir(&sub).map_err(|e| Error::io(&sub, e))? {
                let entry = entry.map_err(|e| Error::io(&sub, e))?;
                let path = entry.path();
                if !entry.file_type().map_err(|e| Error::io(&path, e))?.is_file() {
                    continue;
                }
                let hash = entry.file_name().to_string_lossy().into_owned();
                if !referenced.contains(&hash) {
                    let len = entry.metadata().map_or(0, |m| m.len());
                    if fs::remove_file(&path).is_ok() {
                        removed_blobs += 1;
                        freed_bytes += len;
                    }
                }
            }
            if fs::read_dir(&sub).ok().is_some_and(|mut it| it.next().is_none()) {
                let _ = fs::remove_dir(&sub);
            }
        }
    }

    Ok(GcReport { removed_blobs, freed_bytes })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::manifest::tests::{manifest, spec};
    use crate::manifest::ModEntry;
    use crate::modlist::Entry;
    use crate::state::InstalledMod;

    fn write_file(root: &Path, rel: &str, data: &[u8]) {
        let p = crate::tree::from_slash(root, rel);
        std::fs::create_dir_all(p.parent().unwrap()).unwrap();
        std::fs::write(p, data).unwrap();
    }

    fn setup_build_instance() -> (tempfile::TempDir, Instance, Manifest) {
        let dir = tempfile::tempdir().unwrap();
        let inst = Instance::new(dir.path().join("inst"));
        write_file(inst.root(), "ModOrganizer.exe", b"mo2-binary");
        write_file(inst.root(), "portable.txt", b"");
        write_file(inst.root(), "ModOrganizer.ini", b"[General]\r\ngameName=Cyberpunk 2077\r\nselected_profile=@ByteArray(LYNO)\r\n");
        write_file(inst.root(), "categories.dat", b"cats");
        write_file(inst.root(), "downloads/big.zip", b"do-not-backup-downloads");
        write_file(inst.root(), "logs/mo_interface.log", b"do-not-backup-logs");
        write_file(inst.root(), "profiles/LYNO/modlist.txt", b"+PlayerMod\r\n-LYNO USER MODS_separator\r\n+OptMod\r\n+CoreMod\r\n");
        write_file(inst.root(), "profiles/LYNO/settings.ini", b"profile-setting=1");
        write_file(inst.root(), "profiles/LYNO/debug.log", b"ignore-profile-log");
        write_file(inst.root(), "overwrite/r6/config/user.json", b"{\"v\":1}");
        write_file(inst.root(), "overwrite/r6/logs/redscript_rCURRENT.log", b"ignore-generated");
        write_file(inst.root(), "mods/CoreMod/archive/pc/mod/core.archive", b"core-v1");
        write_file(inst.root(), "mods/CoreMod/bin/x64/plugins/cyber_engine_tweaks/bindings.json", b"{\"key\":\"f1\"}");
        write_file(inst.root(), "mods/CoreMod/r6/cache/final.redscripts", b"ignore-runtime-cache");
        write_file(inst.root(), "mods/OptMod/archive/pc/mod/opt.archive", b"opt-v1");
        write_file(inst.root(), "mods/PlayerMod/archive/pc/mod/player.archive", b"player-v1");
        write_file(inst.root(), "mods/PlayerMod/red4ext/plugins/mod_settings/user.ini", b"player-cfg=1");
        std::fs::create_dir_all(inst.mods_dir().join("LYNO USER MODS_separator")).unwrap();
        std::fs::create_dir_all(inst.mods_dir().join("MySep_separator")).unwrap();

        let mut opt = spec("opt", "h2");
        opt.optional = true;
        let m = manifest(vec![ModEntry::Mod(spec("core", "h1")), ModEntry::Mod(opt)]);
        let installed = |folder: &str, hash: &str| InstalledMod {
            folder: folder.into(),
            hash: hash.into(),
            damaged: false,
            reset_settings: false,
            fomod: None,
        };
        let state = State {
            build_version: Some("1.0.0".into()),
            mods: [("core".into(), installed("CoreMod", "h1")), ("opt".into(), installed("OptMod", "h2"))].into(),
            separators: ["LYNO USER MODS_separator".into()].into(),
            ..Default::default()
        };
        state.save(&crate::install::state_path(&inst)).unwrap();
        write_file(inst.root(), ".lyno/manifest.json", serde_json::to_string(&m).unwrap().as_bytes());
        write_file(inst.root(), ".lyno/files/core.json", b"{\"id\":\"core\"}");
        (dir, inst, m)
    }

    fn req(name: &str, scope: BackupScope, trigger: BackupTrigger) -> CreateRequest {
        CreateRequest {
            name: name.into(),
            game: "cyberpunk2077".into(),
            instance_name: "LYNO//HARDWIRED".into(),
            scope,
            trigger,
        }
    }

    #[test]
    fn full_backup_deduplicates_restores_exact_state_and_skips_runtime_files() {
        let (dir, inst, _) = setup_build_instance();
        let store = Store::new(dir.path().join("backups/cyberpunk2077"));
        let game = crate::games::cyberpunk();
        let cancel = AtomicBool::new(false);

        let first = create(&store, &inst, game, &req("Initial", BackupScope::Full, BackupTrigger::Manual), &cancel, &mut |_| {}).unwrap();
        assert_eq!(first.build_version.as_deref(), Some("1.0.0"));
        assert_eq!(first.mods_count, 3);
        assert!(first.stored_bytes > 0);
        assert_eq!(first.stored_bytes, first.total_bytes);

        let second = create(&store, &inst, game, &req("Repeat", BackupScope::Full, BackupTrigger::Manual), &cancel, &mut |_| {}).unwrap();
        assert_eq!(second.total_bytes, first.total_bytes);
        assert_eq!(second.stored_bytes, 0);
        assert!(second.id > first.id);

        write_file(inst.root(), "mods/CoreMod/archive/pc/mod/core.archive", b"core-v2-broken");
        std::fs::remove_dir_all(inst.mods_dir().join("PlayerMod")).unwrap();
        std::fs::remove_dir_all(inst.mods_dir().join("MySep_separator")).unwrap();
        write_file(inst.root(), "mods/AddedLater/a.archive", b"extra");
        write_file(inst.root(), "overwrite/r6/config/user.json", b"{\"v\":99}");
        write_file(inst.root(), "overwrite/r6/config/extra.json", b"extra");
        write_file(inst.root(), ".lyno/state.json", b"{\"buildVersion\":\"2.0.0\",\"mods\":{}}");
        write_file(inst.root(), "downloads/big.zip", b"new-download");

        let report = restore(&store, &inst, game, first.id, None, &cancel, &mut |_| {}).unwrap();
        assert!(report.restored_files > 0);
        assert!(report.reused_files > 0);
        assert!(report.removed_files > 0);

        assert_eq!(std::fs::read(inst.root().join("mods/CoreMod/archive/pc/mod/core.archive")).unwrap(), b"core-v1");
        assert_eq!(std::fs::read(inst.root().join("mods/PlayerMod/archive/pc/mod/player.archive")).unwrap(), b"player-v1");
        assert!(inst.mods_dir().join("MySep_separator").is_dir());
        assert!(!inst.mods_dir().join("AddedLater").exists());
        assert_eq!(std::fs::read(inst.root().join("overwrite/r6/config/user.json")).unwrap(), b"{\"v\":1}");
        assert!(!inst.root().join("overwrite/r6/config/extra.json").exists());
        assert_eq!(State::load(&crate::install::state_path(&inst)).unwrap().build_version.as_deref(), Some("1.0.0"));
        assert_eq!(std::fs::read(inst.root().join("downloads/big.zip")).unwrap(), b"new-download");
        assert_eq!(std::fs::read(inst.root().join("ModOrganizer.exe")).unwrap(), b"mo2-binary");
    }

    #[test]
    fn user_and_config_backup_preserves_build_files_and_restores_player_mods_and_settings() {
        let (dir, inst, m) = setup_build_instance();
        let store = Store::new(dir.path().join("backups/cyberpunk2077"));
        let game = crate::games::cyberpunk();
        let cancel = AtomicBool::new(false);

        let snap = create(&store, &inst, game, &req("User", BackupScope::UserAndConfig, BackupTrigger::Manual), &cancel, &mut |_| {}).unwrap();
        assert_eq!(snap.mods_count, 1);

        write_file(inst.root(), "mods/CoreMod/archive/pc/mod/core.archive", b"core-updated-in-v2");
        write_file(inst.root(), "mods/CoreMod/bin/x64/plugins/cyber_engine_tweaks/bindings.json", b"{\"key\":\"f9\"}");
        write_file(inst.root(), "mods/PlayerMod/archive/pc/mod/player.archive", b"player-broken");
        write_file(inst.root(), "mods/NewPlayerMod/x.archive", b"new-player");
        write_file(inst.root(), "overwrite/r6/config/user.json", b"{\"v\":2}");

        restore(&store, &inst, game, snap.id, Some(&m), &cancel, &mut |_| {}).unwrap();

        assert_eq!(std::fs::read(inst.root().join("mods/CoreMod/archive/pc/mod/core.archive")).unwrap(), b"core-updated-in-v2");
        assert_eq!(std::fs::read(inst.root().join("mods/CoreMod/bin/x64/plugins/cyber_engine_tweaks/bindings.json")).unwrap(), b"{\"key\":\"f1\"}");
        assert_eq!(std::fs::read(inst.root().join("mods/PlayerMod/archive/pc/mod/player.archive")).unwrap(), b"player-v1");
        assert!(!inst.mods_dir().join("NewPlayerMod").exists());
        assert_eq!(std::fs::read(inst.root().join("overwrite/r6/config/user.json")).unwrap(), b"{\"v\":1}");
    }

    #[test]
    fn config_only_backup_restores_settings_and_reconciles_modlist_without_touching_mod_archives() {
        let (dir, inst, _) = setup_build_instance();
        let store = Store::new(dir.path().join("backups/cyberpunk2077"));
        let game = crate::games::cyberpunk();
        let cancel = AtomicBool::new(false);

        let snap = create(&store, &inst, game, &req("Config", BackupScope::ConfigOnly, BackupTrigger::Manual), &cancel, &mut |_| {}).unwrap();
        assert_eq!(snap.mods_count, 0);

        write_file(inst.root(), "mods/PlayerMod/archive/pc/mod/player.archive", b"player-v2");
        write_file(inst.root(), "mods/PlayerMod/red4ext/plugins/mod_settings/user.ini", b"player-cfg=99");
        write_file(inst.root(), "mods/ExtraMod/x.archive", b"extra");
        ModList {
            entries: vec![
                Entry::enabled("CoreMod"),
                Entry::disabled("OptMod"),
                Entry::separator("LYNO USER MODS"),
                Entry::disabled("PlayerMod"),
                Entry::enabled("ExtraMod"),
            ],
        }
        .save(&inst.modlist_path("LYNO"))
        .unwrap();

        restore(&store, &inst, game, snap.id, None, &cancel, &mut |_| {}).unwrap();

        assert_eq!(std::fs::read(inst.root().join("mods/PlayerMod/archive/pc/mod/player.archive")).unwrap(), b"player-v2");
        assert_eq!(std::fs::read(inst.root().join("mods/PlayerMod/red4ext/plugins/mod_settings/user.ini")).unwrap(), b"player-cfg=1");
        assert!(inst.mods_dir().join("ExtraMod").is_dir());

        let restored_list = ModList::load(&inst.modlist_path("LYNO")).unwrap();
        assert_eq!(restored_list.get("PlayerMod").map(|e| e.state), Some(EntryState::Enabled));
        assert_eq!(restored_list.get("ExtraMod").map(|e| e.state), Some(EntryState::Disabled));
    }

    #[test]
    fn delete_and_gc_reclaim_only_unreferenced_blobs() {
        let (dir, inst, _) = setup_build_instance();
        let store = Store::new(dir.path().join("backups/cyberpunk2077"));
        let game = crate::games::cyberpunk();
        let cancel = AtomicBool::new(false);

        let s1 = create(&store, &inst, game, &req("One", BackupScope::Full, BackupTrigger::Manual), &cancel, &mut |_| {}).unwrap();
        write_file(inst.root(), "mods/PlayerMod/archive/pc/mod/player.archive", b"player-v2-unique-bytes");
        let s2 = create(&store, &inst, game, &req("Two", BackupScope::Full, BackupTrigger::Manual), &cancel, &mut |_| {}).unwrap();

        let before = list(&store).unwrap();
        assert_eq!(before.backups.len(), 2);
        assert_eq!(before.backups[0].id, s2.id);

        let gc_report = delete(&store, s1.id).unwrap();
        assert_eq!(gc_report.removed_blobs, 1);
        assert_eq!(gc_report.freed_bytes, b"player-v1".len() as u64);

        let after = list(&store).unwrap();
        assert_eq!(after.backups.len(), 1);
        assert_eq!(after.backups[0].id, s2.id);
        assert!(after.store_bytes < before.store_bytes);

        restore(&store, &inst, game, s2.id, None, &cancel, &mut |_| {}).unwrap();
        assert_eq!(std::fs::read(inst.root().join("mods/PlayerMod/archive/pc/mod/player.archive")).unwrap(), b"player-v2-unique-bytes");
    }

    #[test]
    fn prune_auto_keeps_newest_auto_backups_and_never_deletes_manual_or_other_instances() {
        let (dir, inst, _) = setup_build_instance();
        let store = Store::new(dir.path().join("backups/cyberpunk2077"));
        let game = crate::games::cyberpunk();
        let cancel = AtomicBool::new(false);

        let manual = create(&store, &inst, game, &req("Manual", BackupScope::ConfigOnly, BackupTrigger::Manual), &cancel, &mut |_| {}).unwrap();
        let a1 = create(&store, &inst, game, &req("Auto 1", BackupScope::ConfigOnly, BackupTrigger::AutoUpdate), &cancel, &mut |_| {}).unwrap();
        let a2 = create(&store, &inst, game, &req("Auto 2", BackupScope::ConfigOnly, BackupTrigger::AutoSwitch), &cancel, &mut |_| {}).unwrap();
        let a3 = create(&store, &inst, game, &req("Auto 3", BackupScope::ConfigOnly, BackupTrigger::AutoUpdate), &cancel, &mut |_| {}).unwrap();
        let safety = create(&store, &inst, game, &req("Before restore", BackupScope::ConfigOnly, BackupTrigger::AutoBeforeRestore), &cancel, &mut |_| {}).unwrap();

        prune_auto(&store, inst.root(), 2).unwrap();

        let ids: Vec<u64> = list(&store).unwrap().backups.into_iter().map(|b| b.id).collect();
        assert!(ids.contains(&manual.id));
        assert!(ids.contains(&safety.id));
        assert!(ids.contains(&a3.id));
        assert!(ids.contains(&a2.id));
        assert!(!ids.contains(&a1.id));
    }

    #[test]
    fn restore_aborts_before_touching_instance_when_blob_is_missing_or_corrupt() {
        let (dir, inst, _) = setup_build_instance();
        let store = Store::new(dir.path().join("backups/cyberpunk2077"));
        let game = crate::games::cyberpunk();
        let cancel = AtomicBool::new(false);

        let snap = create(&store, &inst, game, &req("Check", BackupScope::Full, BackupTrigger::Manual), &cancel, &mut |_| {}).unwrap();
        let player_hash = blake3::hash(b"player-v1").to_hex().to_string();
        std::fs::write(store.blob_path(&player_hash), b"corrupted").unwrap();
        write_file(inst.root(), "mods/PlayerMod/archive/pc/mod/player.archive", b"different");
        let corrupt_err = restore(&store, &inst, game, snap.id, None, &cancel, &mut |_| {}).unwrap_err();
        assert!(matches!(corrupt_err, crate::Error::Integrity(_)), "{corrupt_err:?}");
        assert_eq!(std::fs::read(inst.root().join("mods/PlayerMod/archive/pc/mod/player.archive")).unwrap(), b"different");

        std::fs::remove_file(store.blob_path(&player_hash)).unwrap();

        write_file(inst.root(), "mods/CoreMod/archive/pc/mod/core.archive", b"keep-me-untouched");
        let err = restore(&store, &inst, game, snap.id, None, &cancel, &mut |_| {}).unwrap_err();
        assert!(matches!(err, crate::Error::Integrity(_)), "{err:?}");
        assert_eq!(std::fs::read(inst.root().join("mods/CoreMod/archive/pc/mod/core.archive")).unwrap(), b"keep-me-untouched");
    }

    #[test]
    fn cancel_stops_create_without_leaving_visible_snapshot() {
        let (dir, inst, _) = setup_build_instance();
        let store = Store::new(dir.path().join("backups/cyberpunk2077"));
        let game = crate::games::cyberpunk();
        let cancel = AtomicBool::new(true);

        let err = create(&store, &inst, game, &req("Cancelled", BackupScope::Full, BackupTrigger::Manual), &cancel, &mut |_| {}).unwrap_err();
        assert!(matches!(err, crate::Error::Cancelled));
        assert!(list(&store).unwrap().backups.is_empty());
        cancel.store(false, Ordering::Relaxed);
    }
}
