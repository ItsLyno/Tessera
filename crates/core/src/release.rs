//! Publishing a build made by [`crate::publish::build`]: uploads its parts and
//! makes the manifest live, in the only safe order. Launchers start downloading
//! as soon as the published manifest changes, so it goes last and only after
//! every part it points at, older releases included, answers over HTTP.
//!
//! Where releases and the manifest live is a [`Host`]; `lyno-pack` drives `gh`
//! and `git`. The order and the checks stay here, so no front end can skip them.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};

use crate::download::Downloader;
use crate::manifest::Manifest;
use crate::publish::check_published;
use crate::{Error, Result};

/// Where launchers read the build from, on the repository's `main`.
pub const PUBLISHED_MANIFEST: &str = "build/manifest.json";
/// The same for players who opted into beta.
pub const BETA_MANIFEST: &str = "build/manifest-beta.json";

/// A build goes to `Beta` first and reaches everyone by [`promote`]: both
/// channels point at the same release assets, so nothing is uploaded twice.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum Channel {
    Beta,
    Release,
}

impl Channel {
    pub fn manifest_path(self) -> &'static str {
        match self {
            Channel::Beta => BETA_MANIFEST,
            Channel::Release => PUBLISHED_MANIFEST,
        }
    }

    /// `GitHub::published_builds` reads the release ones back as `Build <version>`.
    pub fn commit_title(self, version: &str) -> String {
        match self {
            Channel::Beta => format!("Beta {version}"),
            Channel::Release => format!("Build {version}"),
        }
    }
}

/// GitHub release that holds the parts packed for `version`.
pub fn release_tag(version: &str) -> String {
    format!("build-{version}")
}

/// Root of release download URLs: `<root>/<tag>/<asset>`.
pub fn github_download_root(repo: &str) -> String {
    format!("https://github.com/{repo}/releases/download")
}

/// Where releases and the published manifest live.
pub trait Host {
    /// The manifest players of `channel` see now, read past any cache; `None`
    /// before the first release.
    fn published_manifest(&mut self, channel: Channel) -> Result<Option<String>>;
    /// Names and sizes of the fully uploaded assets of `tag`; `None` when the
    /// release does not exist yet.
    fn release_assets(&mut self, tag: &str) -> Result<Option<HashMap<String, u64>>>;
    fn create_release(&mut self, tag: &str, title: &str, notes: &str) -> Result<()>;
    /// Must replace an asset of the same name: an interrupted run may have left
    /// it half-uploaded. `progress` gets the bytes of this file sent so far.
    fn upload_asset(&mut self, tag: &str, path: &Path, progress: &dyn Fn(u64)) -> Result<()>;
    /// Makes the manifest at `path` the published one of `channel`.
    fn push_manifest(&mut self, channel: Channel, version: &str, path: &Path) -> Result<()>;
}

pub struct PublishOptions<'a> {
    /// Output folder of `build`: `manifest.json` and the new parts.
    pub out: &'a Path,
    /// See [`github_download_root`].
    pub download_root: &'a str,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Event {
    /// Build players have now.
    Current(Option<String>),
    ReleaseCreated { tag: String },
    /// Before uploading: `uploaded` of `total` new assets are already on the
    /// release (an earlier, interrupted run), `bytes` remain.
    Uploads { uploaded: usize, total: usize, bytes: u64 },
    Uploading { index: usize, count: usize, name: String, size: u64 },
    /// Bytes of all uploads of this run; hosts that can't tell send none.
    UploadBytes { done: u64, total: u64 },
    /// HTTP check of every part; `done: 0` when it starts.
    Checking { done: usize, total: usize },
    Live { version: String },
}

/// Uploads what is missing, checks every part over HTTP, asks `confirm`, then
/// pushes the manifest to the beta channel. Safe to re-run after any failure: uploaded assets are
/// skipped. `cancel` is honored between uploads and before the push.
pub fn publish(
    host: &mut dyn Host,
    opts: &PublishOptions,
    downloader: &Downloader,
    cancel: &AtomicBool,
    confirm: &mut dyn FnMut(&Manifest) -> bool,
    log: &(dyn Fn(Event) + Sync),
) -> Result<Manifest> {
    let manifest_path = opts.out.join("manifest.json");
    let text = std::fs::read_to_string(&manifest_path).map_err(|e| Error::io(&manifest_path, e))?;
    let manifest = Manifest::from_json(&text).map_err(|e| Error::Parse { path: manifest_path.clone(), message: e.to_string() })?;
    let version = &manifest.build_version;
    let tag = release_tag(version);
    let assets = new_assets(&manifest, opts.out, opts.download_root, &tag)?;

    let current = match host.published_manifest(Channel::Beta)? {
        // An unreadable published manifest is replaced like a missing one.
        Some(text) => Manifest::from_json(&text).ok().map(|m| m.build_version),
        None => None,
    };
    if current.as_ref() == Some(version) {
        return Err(Error::Release(format!("build {version} is already in beta")));
    }
    log(Event::Current(current));

    if assets.is_empty() {
        // Only the manifest changes (mods reordered or switched, changelog).
        log(Event::Uploads { uploaded: 0, total: 0, bytes: 0 });
    } else {
        upload(host, &tag, &manifest, &assets, cancel, log)?;
    }

    check_parts(&manifest, downloader, log)?;

    if cancel.load(Ordering::Relaxed) || !confirm(&manifest) {
        return Err(Error::Cancelled);
    }
    host.push_manifest(Channel::Beta, version, &manifest_path)?;
    log(Event::Live { version: version.clone() });
    Ok(manifest)
}

/// Makes the beta build the release one: copies the manifest, the parts stay
/// where they are. Parts are checked again, an old release may have changed since.
pub fn promote(host: &mut dyn Host, downloader: &Downloader, log: &(dyn Fn(Event) + Sync)) -> Result<Manifest> {
    let text = host.published_manifest(Channel::Beta)?.ok_or_else(|| Error::Release("nothing is published to beta yet".into()))?;
    let manifest = Manifest::from_json(&text).map_err(|e| Error::Release(format!("beta manifest: {e}")))?;
    let released = host.published_manifest(Channel::Release)?.and_then(|t| Manifest::from_json(&t).ok()).map(|m| m.build_version);
    if released.as_ref() == Some(&manifest.build_version) {
        return Err(Error::Release(format!("build {} is already released", manifest.build_version)));
    }
    log(Event::Current(released));
    check_parts(&manifest, downloader, log)?;

    let path = std::env::temp_dir().join("lyno-promote-manifest.json");
    std::fs::write(&path, &text).map_err(|e| Error::io(&path, e))?;
    let pushed = host.push_manifest(Channel::Release, &manifest.build_version, &path);
    let _ = std::fs::remove_file(&path);
    pushed?;
    log(Event::Live { version: manifest.build_version.clone() });
    Ok(manifest)
}

fn check_parts(manifest: &Manifest, downloader: &Downloader, log: &(dyn Fn(Event) + Sync)) -> Result<()> {
    let parts = manifest.packages().map(|p| p.parts.len()).sum::<usize>() + usize::from(manifest.mo2.is_some());
    log(Event::Checking { done: 0, total: parts });
    let broken = check_published(manifest, downloader, &|done, total| log(Event::Checking { done, total }));
    if broken.is_empty() {
        return Ok(());
    }
    Err(Error::Release(format!(
        "{} part(s) are not downloadable, the manifest was not published:\n  {}\n\
         Publish again: uploaded assets are skipped. A timeout or connection error is the network, \
         not the file; HTTP 404 or a wrong size in an older release means that release was changed or deleted",
        broken.len(),
        broken.join("\n  ")
    )))
}

/// A new part of this build, written by `build` into `out`.
struct Asset {
    name: String,
    path: PathBuf,
    size: u64,
}

/// Parts that point at this version's release, i.e. the files `build` wrote.
/// Reused packages point at older releases and are only checked.
fn new_assets(manifest: &Manifest, out: &Path, root: &str, tag: &str) -> Result<Vec<Asset>> {
    let root = root.trim_end_matches('/');
    let ours = format!("{root}/{tag}/");
    let mut assets = Vec::new();
    for part in manifest.packages().flat_map(|p| &p.parts) {
        if let Some(name) = part.url.strip_prefix(&ours) {
            if name.is_empty() || name.contains('/') {
                return Err(Error::Release(format!("{}: not a release asset under {root}", part.url)));
            }
            let path = out.join(name);
            let size = std::fs::metadata(&path).map_err(|e| Error::io(&path, e))?.len();
            if size != part.size {
                return Err(Error::Release(format!("{}: {size} bytes, the manifest says {} (rebuild)", path.display(), part.size)));
            }
            assets.push(Asset { name: name.to_owned(), path, size });
            continue;
        }
        if !part.url.starts_with("https://") && !part.url.starts_with("http://") {
            return Err(Error::Release(format!("{}: not an HTTP(S) URL", part.url)));
        }
        if url_tag(&part.url) == Some(tag) {
            return Err(Error::Release(format!("{}: not a release asset under {root} (rebuild)", part.url)));
        }
    }
    Ok(assets)
}

fn url_tag(url: &str) -> Option<&str> {
    let (dir, name) = url.rsplit_once('/')?;
    if name.is_empty() {
        return None;
    }
    dir.rsplit_once('/').map(|(_, tag)| tag)
}

fn upload(
    host: &mut dyn Host,
    tag: &str,
    manifest: &Manifest,
    assets: &[Asset],
    cancel: &AtomicBool,
    log: &(dyn Fn(Event) + Sync),
) -> Result<()> {
    let existing = match host.release_assets(tag)? {
        Some(existing) => existing,
        None => {
            let notes = manifest
                .changelog
                .iter()
                .find(|c| c.version == manifest.build_version)
                .map(|c| c.notes.iter().map(|n| format!("- {n}\n")).collect::<String>())
                .unwrap_or_default();
            host.create_release(tag, &format!("Build {}", manifest.build_version), &notes)?;
            log(Event::ReleaseCreated { tag: tag.to_owned() });
            HashMap::new()
        }
    };
    let todo: Vec<&Asset> = assets.iter().filter(|a| existing.get(&a.name) != Some(&a.size)).collect();
    let total = todo.iter().map(|a| a.size).sum();
    log(Event::Uploads { uploaded: assets.len() - todo.len(), total: assets.len(), bytes: total });
    let mut done = 0;
    for (i, asset) in todo.iter().enumerate() {
        if cancel.load(Ordering::Relaxed) {
            return Err(Error::Cancelled);
        }
        log(Event::Uploading { index: i + 1, count: todo.len(), name: asset.name.clone(), size: asset.size });
        host.upload_asset(tag, &asset.path, &|n| log(Event::UploadBytes { done: done + n, total }))?;
        done += asset.size;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::manifest::tests::{manifest, spec};
    use crate::manifest::{ModEntry, Package, Part};

    fn with_part(url: &str, size: u64) -> Manifest {
        let mut m = manifest(vec![ModEntry::Mod(spec("cet", "h1"))]);
        m.base = Package { hash: "base".into(), size, parts: vec![Part { url: url.into(), size, blake3: "x".into() }] };
        m.mods = vec![ModEntry::Mod({
            let mut s = spec("cet", "h1");
            s.package = Package {
                hash: "h1".into(),
                size: 4,
                parts: vec![Part { url: "https://github.com/ItsLyno/Tessera/releases/download/build-1.4.3/cet-h1.tar.zst.001".into(), size: 4, blake3: "y".into() }],
            };
            s
        })];
        m
    }

    #[test]
    fn new_assets_handles_reused_roots_and_invalid_urls() {
        let tmp = tempfile::tempdir().unwrap();
        std::fs::write(tmp.path().join("cet-h1.tar.zst.001"), b"1234").unwrap();
        let root = "https://github.com/ItsLyno/Tessera/releases/download";

        let reused = with_part("https://github.com/ItsLyno/LYNO-HARDWIRED/releases/download/build-1.4.30/base-1.tar.zst.001", 3);
        let assets = new_assets(&reused, tmp.path(), root, "build-1.4.3").unwrap();
        assert_eq!(assets.iter().map(|a| a.name.as_str()).collect::<Vec<_>>(), ["cet-h1.tar.zst.001"]);

        let assets = new_assets(&reused, tmp.path(), &format!("{root}/"), "build-1.4.3").unwrap();
        assert_eq!(assets.iter().map(|a| a.name.as_str()).collect::<Vec<_>>(), ["cet-h1.tar.zst.001"]);

        let wrong_repo = with_part("https://github.com/ItsLyno/LYNO-HARDWIRED/releases/download/build-1.4.3/base-1.tar.zst.001", 3);
        let err = new_assets(&wrong_repo, tmp.path(), root, "build-1.4.3").err().unwrap().to_string();
        assert!(err.contains("not a release asset under"), "{err}");

        let non_http = with_part("file:///tmp/a.tar.zst.001", 3);
        let err = new_assets(&non_http, tmp.path(), root, "build-1.4.3").err().unwrap().to_string();
        assert!(err.contains("not an HTTP(S) URL"), "{err}");

        std::fs::create_dir_all(tmp.path().join("sub")).unwrap();
        std::fs::write(tmp.path().join("sub/a.tar.zst.001"), b"123").unwrap();
        let nested = with_part("https://github.com/ItsLyno/Tessera/releases/download/build-1.4.3/sub/a.tar.zst.001", 3);
        let err = new_assets(&nested, tmp.path(), root, "build-1.4.3").err().unwrap().to_string();
        assert!(err.contains("not a release asset under"), "{err}");
    }

    #[test]
    fn new_assets_includes_setup_images_and_fomod_config() {
        let tmp = tempfile::tempdir().unwrap();
        std::fs::write(tmp.path().join("cet-h1.tar.zst.001"), b"1234").unwrap();
        std::fs::write(tmp.path().join("cet.fomod-f1.tar.zst.001"), b"12345").unwrap();
        std::fs::write(tmp.path().join("setup-images-i1.tar.zst.001"), b"123456").unwrap();
        let root = "https://github.com/ItsLyno/Tessera/releases/download";

        let mut m = with_part("https://github.com/ItsLyno/Tessera/releases/download/build-1.4.2/base-1.tar.zst.001", 3);
        if let ModEntry::Mod(spec) = &mut m.mods[0] {
            spec.fomod = Some(crate::manifest::FomodSpec {
                config: Package {
                    hash: "f1".into(),
                    size: 5,
                    parts: vec![Part { url: format!("{root}/build-1.4.3/cet.fomod-f1.tar.zst.001"), size: 5, blake3: "z".into() }],
                },
                default: None,
            });
        }
        m.setup = Some(crate::wizard::Setup {
            pages: vec![],
            presets: vec![],
            images: Some(Package {
                hash: "i1".into(),
                size: 6,
                parts: vec![Part { url: format!("{root}/build-1.4.3/setup-images-i1.tar.zst.001"), size: 6, blake3: "w".into() }],
            }),
        });

        let assets = new_assets(&m, tmp.path(), root, "build-1.4.3").unwrap();
        let names: Vec<&str> = assets.iter().map(|a| a.name.as_str()).collect();
        assert_eq!(names, ["cet-h1.tar.zst.001", "cet.fomod-f1.tar.zst.001", "setup-images-i1.tar.zst.001"]);
    }
}
