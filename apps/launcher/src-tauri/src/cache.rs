use std::collections::{BTreeMap, HashMap};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::SystemTime;

use lyno_core::manifest::Manifest;
use lyno_core::meta::ModMeta;
use lyno_core::mo2::Instance;
use lyno_core::modlist::ModList;
use lyno_core::state::State;
use lyno_core::tracking::Cache as NexusCache;
use lyno_core::{Error, Result};

type FileStamp = (u64, Option<SystemTime>);

fn file_stamp(path: &Path) -> Option<FileStamp> {
    let meta = std::fs::metadata(path).ok()?;
    meta.is_file().then(|| (meta.len(), meta.modified().ok()))
}

struct FileCache<T> {
    entries: Mutex<HashMap<PathBuf, (FileStamp, T)>>,
}

impl<T> Default for FileCache<T> {
    fn default() -> Self {
        Self { entries: Mutex::new(HashMap::new()) }
    }
}

impl<T: Clone> FileCache<T> {
    fn get_or_load(&self, path: &Path, load: impl FnOnce(&Path) -> Option<T>) -> Option<T> {
        let Some(stamp) = file_stamp(path) else {
            self.entries.lock().unwrap().remove(path);
            return None;
        };
        if let Some((cached_stamp, value)) = self.entries.lock().unwrap().get(path) {
            if *cached_stamp == stamp {
                return Some(value.clone());
            }
        }
        let value = load(path)?;
        self.entries.lock().unwrap().insert(path.to_owned(), (stamp, value.clone()));
        Some(value)
    }

    fn get_or_try_load<E>(&self, path: &Path, load: impl FnOnce(&Path) -> std::result::Result<T, E>) -> std::result::Result<T, E> {
        let stamp = file_stamp(path);
        if let Some(stamp) = stamp {
            if let Some((cached_stamp, value)) = self.entries.lock().unwrap().get(path) {
                if *cached_stamp == stamp {
                    return Ok(value.clone());
                }
            }
        } else {
            self.entries.lock().unwrap().remove(path);
        }
        let value = load(path)?;
        if let Some(stamp) = file_stamp(path) {
            self.entries.lock().unwrap().insert(path.to_owned(), (stamp, value.clone()));
        }
        Ok(value)
    }

    fn clear(&self) {
        self.entries.lock().unwrap().clear();
    }
}

#[derive(Default)]
struct MetaCache {
    entries: Mutex<HashMap<PathBuf, (FileStamp, ModMeta)>>,
}

impl MetaCache {
    fn load_one(&self, path: &Path) -> ModMeta {
        let Some(stamp) = file_stamp(path) else {
            self.entries.lock().unwrap().remove(path);
            return ModMeta::default();
        };
        if let Some((cached_stamp, value)) = self.entries.lock().unwrap().get(path) {
            if *cached_stamp == stamp {
                return value.clone();
            }
        }
        let Ok(meta) = ModMeta::load(path) else {
            return ModMeta::default();
        };
        self.entries.lock().unwrap().insert(path.to_owned(), (stamp, meta.clone()));
        meta
    }

    fn scan_mods(&self, inst: &Instance) -> Result<BTreeMap<String, ModMeta>> {
        let dir = inst.mods_dir();
        if !dir.exists() {
            return Ok(BTreeMap::new());
        }
        let mut dirs: Vec<(String, PathBuf)> = Vec::new();
        for entry in std::fs::read_dir(&dir).map_err(|source| Error::Io { path: dir.clone(), source })? {
            let entry = entry.map_err(|source| Error::Io { path: dir.clone(), source })?;
            if entry
                .file_type()
                .map_err(|source| Error::Io { path: entry.path(), source })?
                .is_dir()
            {
                dirs.push((entry.file_name().to_string_lossy().into_owned(), entry.path().join("meta.ini")));
            }
        }

        let mut out = BTreeMap::new();
        let mut misses: Vec<(String, PathBuf, FileStamp)> = Vec::new();
        {
            let cache = self.entries.lock().unwrap();
            for (name, path) in &dirs {
                match file_stamp(path) {
                    None => {
                        out.insert(name.clone(), ModMeta::default());
                    }
                    Some(stamp) => {
                        if let Some((cached_stamp, meta)) = cache.get(path) {
                            if *cached_stamp == stamp {
                                out.insert(name.clone(), meta.clone());
                                continue;
                            }
                        }
                        misses.push((name.clone(), path.clone(), stamp));
                    }
                }
            }
        }

        if !misses.is_empty() {
            let load_miss = |(name, path, stamp): &(String, PathBuf, FileStamp)| -> Result<(String, PathBuf, FileStamp, ModMeta)> {
                let meta = match std::fs::read_to_string(path) {
                    Ok(text) => ModMeta::parse(&text, path)?,
                    Err(e) if e.kind() == std::io::ErrorKind::NotFound => ModMeta::default(),
                    Err(source) => return Err(Error::Io { path: path.clone(), source }),
                };
                Ok((name.clone(), path.clone(), *stamp, meta))
            };
            let threads = std::thread::available_parallelism().map_or(1, |n| n.get()).min(8);
            let loaded: Vec<(String, PathBuf, FileStamp, ModMeta)> = if misses.len() < 32 || threads <= 1 {
                misses.iter().map(load_miss).collect::<Result<Vec<_>>>()?
            } else {
                let chunk_size = misses.len().div_ceil(threads);
                let chunks: Result<Vec<Vec<_>>> = std::thread::scope(|s| {
                    let handles: Vec<_> = misses
                        .chunks(chunk_size)
                        .map(|chunk| s.spawn(move || chunk.iter().map(load_miss).collect::<Result<Vec<_>>>()))
                        .collect();
                    handles.into_iter().map(|h| h.join().unwrap()).collect()
                });
                chunks?.into_iter().flatten().collect()
            };
            let mut cache = self.entries.lock().unwrap();
            for (name, path, stamp, meta) in loaded {
                cache.insert(path, (stamp, meta.clone()));
                out.insert(name, meta);
            }
        }

        Ok(out)
    }
}

#[derive(Default)]
pub struct DiskCache {
    manifests: FileCache<Arc<Manifest>>,
    states: FileCache<Arc<State>>,
    modlists: FileCache<Arc<ModList>>,
    nexus_caches: FileCache<Arc<NexusCache>>,
    metas: MetaCache,
}

impl DiskCache {
    pub fn installed_manifest(&self, inst: &Instance) -> Option<Arc<Manifest>> {
        let path = lyno_core::install::installed_manifest_path(inst);
        self.manifests.get_or_load(&path, |p| {
            let text = std::fs::read_to_string(p).ok()?;
            Manifest::from_json(&text).ok().map(Arc::new)
        })
    }

    pub fn state(&self, inst: &Instance) -> Result<Arc<State>> {
        let path = lyno_core::install::state_path(inst);
        self.states.get_or_try_load(&path, |p| State::load(p).map(Arc::new))
    }

    pub fn modlist(&self, path: &Path) -> Result<Arc<ModList>> {
        self.modlists.get_or_try_load(path, |p| ModList::load(p).map(Arc::new))
    }

    pub fn nexus_cache(&self, inst: &Instance) -> Arc<NexusCache> {
        let path = NexusCache::path(inst);
        self.nexus_caches
            .get_or_load(&path, |p| Some(Arc::new(NexusCache::load(p))))
            .unwrap_or_else(|| Arc::new(NexusCache::load(&path)))
    }

    pub fn meta(&self, path: &Path) -> ModMeta {
        self.metas.load_one(path)
    }

    pub fn scan_mods(&self, inst: &Instance) -> Result<BTreeMap<String, ModMeta>> {
        self.metas.scan_mods(inst)
    }

    pub fn clear(&self) {
        self.manifests.clear();
        self.states.clear();
        self.modlists.clear();
        self.nexus_caches.clear();
        self.metas.entries.lock().unwrap().clear();
    }
}

pub fn disk() -> &'static DiskCache {
    static CACHE: OnceLock<DiskCache> = OnceLock::new();
    CACHE.get_or_init(DiskCache::default)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};

    struct TempDir(PathBuf);

    impl TempDir {
        fn new(label: &str) -> Self {
            let nanos = SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos();
            let dir = std::env::temp_dir().join(format!("tessera-cache-{label}-{nanos}"));
            std::fs::create_dir_all(&dir).unwrap();
            Self(dir)
        }
    }

    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn file_cache_hits_on_unchanged_file_and_reloads_on_change() {
        let tmp = TempDir::new("file");
        let path = tmp.0.join("data.txt");
        std::fs::write(&path, "v1").unwrap();

        let cache = FileCache::<String>::default();
        let loads = AtomicUsize::new(0);
        let load = |p: &Path| {
            loads.fetch_add(1, Ordering::SeqCst);
            std::fs::read_to_string(p).ok()
        };

        assert_eq!(cache.get_or_load(&path, load).as_deref(), Some("v1"));
        assert_eq!(cache.get_or_load(&path, load).as_deref(), Some("v1"));
        assert_eq!(loads.load(Ordering::SeqCst), 1);

        std::fs::write(&path, "version-2").unwrap();
        assert_eq!(cache.get_or_load(&path, load).as_deref(), Some("version-2"));
        assert_eq!(loads.load(Ordering::SeqCst), 2);

        std::fs::remove_file(&path).unwrap();
        assert_eq!(cache.get_or_load(&path, load), None);
    }

    #[test]
    fn meta_cache_reuses_unchanged_mods_and_detects_edits() {
        let tmp = TempDir::new("meta");
        let inst = Instance::new(&tmp.0);
        let mod_a = inst.mods_dir().join("ModA");
        std::fs::create_dir_all(&mod_a).unwrap();
        std::fs::write(mod_a.join("meta.ini"), "[General]\nversion=1.0\n").unwrap();

        let cache = MetaCache::default();
        let first = cache.scan_mods(&inst).unwrap();
        assert_eq!(first["ModA"].version.as_deref(), Some("1.0"));

        let second = cache.scan_mods(&inst).unwrap();
        assert_eq!(second["ModA"].version.as_deref(), Some("1.0"));

        std::fs::write(mod_a.join("meta.ini"), "[General]\nversion=2.34\n").unwrap();
        let third = cache.scan_mods(&inst).unwrap();
        assert_eq!(third["ModA"].version.as_deref(), Some("2.34"));
    }

    #[test]
    fn disk_cache_clear_forces_reload() {
        let tmp = TempDir::new("clear");
        let inst = Instance::new(&tmp.0);
        std::fs::create_dir_all(inst.profile_dir("P")).unwrap();
        let p = inst.modlist_path("P");
        std::fs::write(&p, "+A\r\n").unwrap();

        let cache = DiskCache::default();
        assert_eq!(cache.modlist(&p).unwrap().entries.len(), 1);
        cache.clear();
        assert!(cache.modlists.entries.lock().unwrap().is_empty());
        assert_eq!(cache.modlist(&p).unwrap().entries.len(), 1);
    }
}
