use std::collections::{BTreeMap, HashMap};
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde::{Deserialize, Serialize};

use crate::nexus::CatalogMod;
use crate::{Error, Result};

const STALE_AFTER_SECS: u64 = 7 * 24 * 3600;
const FORGET_AFTER_SECS: u64 = 90 * 24 * 3600;

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ModCard {
    pub mod_id: u64,
    pub summary: Option<String>,
    pub cover_tag: Option<String>,
}

#[derive(Debug, Default, PartialEq, Eq)]
pub struct Known {
    pub cards: Vec<ModCard>,
    pub missing: Vec<u64>,
    pub stale: Vec<u64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct Entry {
    summary: Option<String>,
    cover_url: Option<String>,
    fetched: u64,
}

type Entries = BTreeMap<u64, Entry>;

pub struct ModCards {
    root: PathBuf,
    writing: Mutex<()>,
}

impl ModCards {
    pub fn new(root: PathBuf) -> Self {
        Self { root, writing: Mutex::new(()) }
    }

    pub fn known(&self, game: &str, mod_ids: &[u64], now: u64) -> Result<Known> {
        let entries = load(&self.game_dir(game)?);
        let mut known = Known::default();
        for &mod_id in mod_ids {
            let Some(entry) = entries.get(&mod_id) else {
                known.missing.push(mod_id);
                continue;
            };
            if now.saturating_sub(entry.fetched) >= STALE_AFTER_SECS {
                known.stale.push(mod_id);
            }
            known.cards.push(ModCard {
                mod_id,
                summary: entry.summary.clone(),
                cover_tag: entry.cover_url.as_deref().map(cover_tag),
            });
        }
        Ok(known)
    }

    pub fn remember(&self, game: &str, asked: &[u64], found: Vec<CatalogMod>, now: u64) -> Result<()> {
        let dir = self.game_dir(game)?;
        let mut found: HashMap<u64, CatalogMod> = found.into_iter().map(|m| (m.mod_id, m)).collect();
        let _writing = self.writing.lock().unwrap();
        let mut entries = load(&dir);
        for &mod_id in asked {
            let page = found.remove(&mod_id);
            let entry = Entry {
                summary: page.as_ref().map(|m| m.summary.clone()).filter(|s| !s.is_empty()),
                cover_url: page.filter(|m| !m.adult).and_then(|m| m.thumbnail),
                fetched: now,
            };
            if let Some(old) = entries.insert(mod_id, entry) {
                if old.cover_url != entries[&mod_id].cover_url {
                    remove_cover(&dir, mod_id, &old);
                }
            }
        }
        entries.retain(|&mod_id, entry| {
            let keep = now.saturating_sub(entry.fetched) < FORGET_AFTER_SECS;
            if !keep {
                remove_cover(&dir, mod_id, entry);
            }
            keep
        });
        write_atomic(&dir.join("cards.json"), &serde_json::to_vec(&entries)?)
    }

    pub fn cover(&self, game: &str, mod_id: u64, download: impl FnOnce(&str) -> Result<Vec<u8>>) -> Result<Option<Vec<u8>>> {
        let dir = self.game_dir(game)?;
        let Some(url) = load(&dir).remove(&mod_id).and_then(|e| e.cover_url) else { return Ok(None) };
        let path = cover_path(&dir, mod_id, &url);
        if let Ok(bytes) = std::fs::read(&path) {
            return Ok(Some(bytes));
        }
        let bytes = download(&url)?;
        if image_mime(&bytes).is_none() {
            return Err(Error::Download(format!("{url}: not an image")));
        }
        write_atomic(&path, &bytes)?;
        Ok(Some(bytes))
    }

    fn game_dir(&self, game: &str) -> Result<PathBuf> {
        let safe = !game.is_empty() && game.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_');
        if !safe {
            return Err(Error::Download(format!("{game:?} is not a Nexus game")));
        }
        Ok(self.root.join(game.to_ascii_lowercase()))
    }
}

pub fn image_mime(bytes: &[u8]) -> Option<&'static str> {
    match bytes {
        [0xFF, 0xD8, 0xFF, ..] => Some("image/jpeg"),
        [0x89, b'P', b'N', b'G', ..] => Some("image/png"),
        [b'G', b'I', b'F', b'8', ..] => Some("image/gif"),
        [b'R', b'I', b'F', b'F', _, _, _, _, b'W', b'E', b'B', b'P', ..] => Some("image/webp"),
        [_, _, _, _, b'f', b't', b'y', b'p', b'a', b'v', b'i', b'f', ..] => Some("image/avif"),
        _ => None,
    }
}

fn cover_tag(url: &str) -> String {
    blake3::hash(url.as_bytes()).to_hex()[..12].to_owned()
}

fn cover_path(dir: &Path, mod_id: u64, url: &str) -> PathBuf {
    dir.join(format!("{mod_id}-{}.img", cover_tag(url)))
}

fn remove_cover(dir: &Path, mod_id: u64, entry: &Entry) {
    if let Some(url) = &entry.cover_url {
        let _ = std::fs::remove_file(cover_path(dir, mod_id, url));
    }
}

fn load(dir: &Path) -> Entries {
    std::fs::read(dir.join("cards.json")).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default()
}

fn write_atomic(path: &Path, bytes: &[u8]) -> Result<()> {
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(|e| Error::io(dir, e))?;
    }
    let part = path.with_extension("part");
    std::fs::write(&part, bytes).map_err(|e| Error::io(&part, e))?;
    std::fs::rename(&part, path).map_err(|e| Error::io(path, e))
}

#[cfg(test)]
mod tests {
    use super::*;

    const GAME: &str = "cyberpunk2077";
    const JPEG: &[u8] = &[0xFF, 0xD8, 0xFF, 0xE0, 1];
    const DAY: u64 = 24 * 3600;

    fn page(mod_id: u64, thumbnail: &str) -> CatalogMod {
        CatalogMod {
            mod_id,
            name: format!("Mod {mod_id}"),
            summary: format!("About {mod_id}"),
            version: None,
            category: None,
            author: String::new(),
            downloads: 0,
            endorsements: 0,
            created_at: String::new(),
            updated_at: String::new(),
            adult: false,
            thumbnail: Some(thumbnail.to_owned()),
            picture: None,
            page_url: String::new(),
            files_url: String::new(),
        }
    }

    fn store() -> (tempfile::TempDir, ModCards) {
        let dir = tempfile::tempdir().unwrap();
        let cards = ModCards::new(dir.path().join("nexus"));
        (dir, cards)
    }

    fn no_network(_: &str) -> Result<Vec<u8>> {
        panic!("the cover is on disk already")
    }

    #[test]
    fn cards_survive_a_restart_and_go_stale_after_a_week() {
        let (dir, cards) = store();
        assert_eq!(cards.known(GAME, &[1, 2], 0).unwrap().missing, [1, 2]);
        cards.remember(GAME, &[1, 2], vec![page(1, "https://n/1.jpg")], 0).unwrap();

        let reopened = ModCards::new(dir.path().join("nexus"));
        let known = reopened.known(GAME, &[1, 2, 3], DAY).unwrap();
        assert_eq!(known.cards.iter().map(|c| (c.mod_id, c.summary.as_deref())).collect::<Vec<_>>(), [(1, Some("About 1")), (2, None)]);
        assert_eq!((known.missing, known.stale), (vec![3], vec![]));
        assert_eq!(reopened.known(GAME, &[1], 8 * DAY).unwrap().stale, [1]);
        assert_eq!(reopened.known(GAME, &[1], 8 * DAY).unwrap().cards.len(), 1, "a stale card is still shown");
    }

    #[test]
    fn a_cover_is_downloaded_once() {
        let (_dir, cards) = store();
        cards.remember(GAME, &[1], vec![page(1, "https://n/1.jpg")], 0).unwrap();
        let first = cards.cover(GAME, 1, |url| {
            assert_eq!(url, "https://n/1.jpg");
            Ok(JPEG.to_vec())
        });
        assert_eq!(first.unwrap().as_deref(), Some(JPEG));
        assert_eq!(cards.cover(GAME, 1, no_network).unwrap().as_deref(), Some(JPEG));
        assert_eq!(cards.cover(GAME, 2, no_network).unwrap(), None);
    }

    #[test]
    fn a_new_cover_replaces_the_old_file() {
        let (dir, cards) = store();
        cards.remember(GAME, &[1], vec![page(1, "https://n/old.jpg")], 0).unwrap();
        cards.cover(GAME, 1, |_| Ok(JPEG.to_vec())).unwrap();
        let old = cards.known(GAME, &[1], 0).unwrap().cards[0].cover_tag.clone();
        cards.remember(GAME, &[1], vec![page(1, "https://n/new.jpg")], DAY).unwrap();
        assert_ne!(cards.known(GAME, &[1], DAY).unwrap().cards[0].cover_tag, old);
        let covers = std::fs::read_dir(dir.path().join("nexus").join(GAME)).unwrap().flatten().filter(|e| e.path().extension().is_some_and(|x| x == "img"));
        assert_eq!(covers.count(), 0);
    }

    #[test]
    fn an_error_page_is_not_kept_as_a_cover() {
        let (_dir, cards) = store();
        cards.remember(GAME, &[1], vec![page(1, "https://n/1.jpg")], 0).unwrap();
        assert!(cards.cover(GAME, 1, |_| Ok(b"<html>".to_vec())).is_err());
        assert_eq!(cards.cover(GAME, 1, |_| Ok(JPEG.to_vec())).unwrap().as_deref(), Some(JPEG));
    }

    #[test]
    fn adult_mods_have_no_cover() {
        let (_dir, cards) = store();
        cards.remember(GAME, &[1], vec![CatalogMod { adult: true, ..page(1, "https://n/1.jpg") }], 0).unwrap();
        assert_eq!(cards.known(GAME, &[1], 0).unwrap().cards[0].cover_tag, None);
        assert_eq!(cards.cover(GAME, 1, no_network).unwrap(), None);
    }

    #[test]
    fn mods_not_seen_for_months_are_forgotten() {
        let (_dir, cards) = store();
        cards.remember(GAME, &[1], vec![page(1, "https://n/1.jpg")], 0).unwrap();
        cards.remember(GAME, &[2], vec![page(2, "https://n/2.jpg")], 100 * DAY).unwrap();
        assert_eq!(cards.known(GAME, &[1, 2], 100 * DAY).unwrap().missing, [1]);
    }

    #[test]
    fn a_game_name_never_leaves_the_folder() {
        let (_dir, cards) = store();
        assert!(cards.known("../settings", &[1], 0).is_err());
        assert!(cards.cover("", 1, no_network).is_err());
    }
}
