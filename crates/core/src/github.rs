//! [`Host`] over the GitHub REST API with a personal access token, so the
//! launcher can publish without `git` or `gh`. The manifest is committed to
//! `main` through the contents API with the blob `sha` read at the start of
//! the publish: if the channel's manifest changed in between (published from
//! somewhere else), GitHub refuses the commit instead of overwriting it.

use std::collections::HashMap;
use std::fs::File;
use std::io::Read;
use std::path::Path;
use std::time::Duration;

use base64::Engine;
use serde_json::{json, Value};

use crate::release::{Channel, Host, PUBLISHED_MANIFEST};
use crate::{Error, Result};

const API: &str = "https://api.github.com";
const UPLOADS: &str = "https://uploads.github.com";
const BRANCH: &str = "main";

pub struct GitHub {
    repo: String,
    token: String,
    api: String,
    uploads: String,
    agent: ureq::Agent,
    /// No overall timeout: a part is up to 1.9 GB on a home uplink.
    upload_agent: ureq::Agent,
    releases: HashMap<String, Release>,
    /// Blob sha of each channel's published manifest, from [`Host::published_manifest`].
    manifest_sha: HashMap<Channel, String>,
}

#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
pub struct PublishedBuild {
    pub version: String,
    /// Commit of `main` that published it.
    pub commit: String,
    /// Published to the beta channel only (as far as its commit tells): the manifest is `manifest-beta.json` at that commit.
    pub beta: bool,
}

struct Release {
    id: u64,
    /// Name → (asset id, size, fully uploaded).
    assets: HashMap<String, (u64, u64, bool)>,
}

impl GitHub {
    pub fn new(repo: &str, token: &str) -> Self {
        Self::with_roots(repo, token, API, UPLOADS)
    }

    pub fn with_roots(repo: &str, token: &str, api: &str, uploads: &str) -> Self {
        static AGENT: std::sync::OnceLock<ureq::Agent> = std::sync::OnceLock::new();
        static UPLOAD_AGENT: std::sync::OnceLock<ureq::Agent> = std::sync::OnceLock::new();
        let ua = concat!("tessera/", env!("CARGO_PKG_VERSION"));
        let agent = AGENT
            .get_or_init(|| {
                ureq::Agent::config_builder()
                    .http_status_as_error(false)
                    .timeout_global(Some(Duration::from_secs(60)))
                    .user_agent(ua)
                    .build()
                    .new_agent()
            })
            .clone();
        let upload_agent = UPLOAD_AGENT
            .get_or_init(|| {
                ureq::Agent::config_builder()
                    .http_status_as_error(false)
                    .timeout_connect(Some(Duration::from_secs(30)))
                    .timeout_recv_response(Some(Duration::from_secs(600)))
                    .user_agent(ua)
                    .build()
                    .new_agent()
            })
            .clone();
        Self {
            repo: repo.to_owned(),
            token: token.trim().to_owned(),
            api: api.trim_end_matches('/').to_owned(),
            uploads: uploads.trim_end_matches('/').to_owned(),
            agent,
            upload_agent,
            releases: HashMap::new(),
            manifest_sha: HashMap::new(),
        }
    }

    /// The token works and may push to the repository: publishing needs
    /// Contents read and write (releases are part of it).
    pub fn check_access(&self) -> Result<()> {
        let (status, body) = self.call("GET", &format!("/repos/{}", self.repo), None)?;
        let v = expect(status, &body, &[200], &format!("repository {}", self.repo))?;
        if v["permissions"]["push"].as_bool() != Some(true) {
            return Err(Error::Release(format!(
                "the token can read {} but not write to it: give it Contents: Read and write",
                self.repo
            )));
        }
        Ok(())
    }

    /// Builds released before, newest first, from the last 100 commits of
    /// the manifest on `main`: the launcher and `lyno-pack` both title them
    /// `Build <version>`. Their parts stay downloadable: old releases are never deleted.
    pub fn published_builds(&self) -> Result<Vec<PublishedBuild>> {
        Ok(self.commits(Channel::Release)?.into_iter().map(|(b, _)| b).collect())
    }

    /// [`Self::published_builds`] and the builds that only went to beta (`Beta <version>`), newest
    /// first, a version once: the author follows the beta channel, so what they went back from may be there.
    pub fn author_builds(&self) -> Result<Vec<PublishedBuild>> {
        let mut all = self.commits(Channel::Release)?;
        all.extend(self.commits(Channel::Beta)?);
        all.sort_by(|a, b| b.1.cmp(&a.1));
        let mut seen = std::collections::HashSet::new();
        Ok(all.into_iter().map(|(b, _)| b).filter(|b| seen.insert(b.version.clone())).collect())
    }

    /// Commits of one channel's manifest with their dates (ISO, so they sort as text).
    fn commits(&self, channel: Channel) -> Result<Vec<(PublishedBuild, String)>> {
        let file = channel.manifest_path();
        let path = format!("/repos/{}/commits?path={}&sha={BRANCH}&per_page=100", self.repo, encode(file));
        let (status, body) = self.call("GET", &path, None)?;
        if status == 404 || status == 409 {
            return Ok(Vec::new());
        }
        let list = expect(status, &body, &[200], &format!("history of {file}"))?;
        let prefix = channel.commit_title("");
        Ok(list
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|c| {
                let version = c["commit"]["message"].as_str()?.lines().next()?.strip_prefix(prefix.as_str())?.trim();
                let build = PublishedBuild { version: version.to_owned(), commit: c["sha"].as_str()?.to_owned(), beta: channel == Channel::Beta };
                Some((build, c["commit"]["committer"]["date"].as_str().unwrap_or_default().to_owned()))
            })
            .collect())
    }

    pub fn latest_manifest(&mut self) -> Result<Option<String>> {
        if let Some(beta) = self.published_manifest(Channel::Beta)? {
            return Ok(Some(beta));
        }
        self.published_manifest(Channel::Release)
    }

    /// The manifest of `channel` as commit `commit` published it.
    pub fn manifest_at(&self, commit: &str, channel: Channel) -> Result<String> {
        self.raw_manifest(&format!("/repos/{}/contents/{}?ref={}", self.repo, channel.manifest_path(), encode(commit)))
    }

    /// The JSON answer carries the content only up to 1 MB; the raw one always.
    fn raw_manifest(&self, path: &str) -> Result<String> {
        let url = format!("{}{path}", self.api);
        let mut resp = self
            .request("GET", &url)
            .header("Accept", "application/vnd.github.raw")
            .call()
            .map_err(|e| Error::Release(format!("GitHub {PUBLISHED_MANIFEST}: {e}")))?;
        let status = resp.status().as_u16();
        let text = resp.body_mut().read_to_string().map_err(|e| Error::Release(format!("GitHub {PUBLISHED_MANIFEST}: {e}")))?;
        expect_status(status, &text, &[200], PUBLISHED_MANIFEST)?;
        Ok(text)
    }

    fn request(&self, method: &str, url: &str) -> ureq::RequestBuilder<ureq::typestate::WithoutBody> {
        let req = match method {
            "GET" => self.agent.get(url),
            "DELETE" => self.agent.delete(url),
            _ => unreachable!("{method} has a body"),
        };
        // Without a token (a player reading the public history) GitHub would answer 401 to an empty bearer.
        let req = if self.token.is_empty() { req } else { req.header("Authorization", &format!("Bearer {}", self.token)) };
        req.header("Accept", "application/vnd.github+json").header("X-GitHub-Api-Version", "2022-11-28")
    }

    /// API call relative to the API root; status and body text.
    fn call(&self, method: &str, path: &str, body: Option<Value>) -> Result<(u16, String)> {
        let url = format!("{}{path}", self.api);
        let result = match body {
            None => self.request(method, &url).call(),
            Some(body) => {
                let req = match method {
                    "POST" => self.agent.post(&url),
                    "PUT" => self.agent.put(&url),
                    _ => unreachable!("{method} has no body"),
                };
                req.header("Authorization", &format!("Bearer {}", self.token))
                    .header("Accept", "application/vnd.github+json")
                    .header("X-GitHub-Api-Version", "2022-11-28")
                    .send_json(body)
            }
        };
        let mut resp = result.map_err(|e| Error::Release(format!("GitHub {method} {path}: {e}")))?;
        let status = resp.status().as_u16();
        let text = resp.body_mut().read_to_string().map_err(|e| Error::Release(format!("GitHub {method} {path}: {e}")))?;
        Ok((status, text))
    }

    fn release(&mut self, tag: &str) -> Result<Option<&mut Release>> {
        if !self.releases.contains_key(tag) {
            let (status, body) = self.call("GET", &format!("/repos/{}/releases/tags/{}", self.repo, encode(tag)), None)?;
            if status == 404 {
                return Ok(None);
            }
            let id = expect(status, &body, &[200], &format!("release {tag}"))?["id"]
                .as_u64()
                .ok_or_else(|| Error::Release(format!("release {tag}: no id in GitHub's answer")))?;
            let mut assets = HashMap::new();
            for page in 1.. {
                let path = format!("/repos/{}/releases/{id}/assets?per_page=100&page={page}", self.repo);
                let (status, body) = self.call("GET", &path, None)?;
                let list = expect(status, &body, &[200], &format!("assets of release {tag}"))?;
                let items = list.as_array().cloned().unwrap_or_default();
                for a in &items {
                    if let (Some(name), Some(aid), Some(size)) = (a["name"].as_str(), a["id"].as_u64(), a["size"].as_u64()) {
                        // "starter": an upload that never finished.
                        assets.insert(name.to_owned(), (aid, size, a["state"].as_str().is_none_or(|s| s == "uploaded")));
                    }
                }
                if items.len() < 100 {
                    break;
                }
            }
            self.releases.insert(tag.to_owned(), Release { id, assets });
        }
        Ok(self.releases.get_mut(tag))
    }
}

impl Host for GitHub {
    fn published_manifest(&mut self, channel: Channel) -> Result<Option<String>> {
        let file = channel.manifest_path();
        let path = format!("/repos/{}/contents/{file}?ref={BRANCH}", self.repo);
        let (status, body) = self.call("GET", &path, None)?;
        if status == 404 {
            self.manifest_sha.remove(&channel);
            return Ok(None);
        }
        let meta = expect(status, &body, &[200], file)?;
        match meta["sha"].as_str() {
            Some(sha) => self.manifest_sha.insert(channel, sha.into()),
            None => self.manifest_sha.remove(&channel),
        };
        self.raw_manifest(&path).map(Some)
    }

    fn release_assets(&mut self, tag: &str) -> Result<Option<HashMap<String, u64>>> {
        Ok(self
            .release(tag)?
            .map(|r| r.assets.iter().filter(|(_, (_, _, done))| *done).map(|(name, (_, size, _))| (name.clone(), *size)).collect()))
    }

    fn create_release(&mut self, tag: &str, title: &str, notes: &str) -> Result<()> {
        // "Latest release" stays the launcher installer, the page players download from.
        let body = json!({ "tag_name": tag, "target_commitish": BRANCH, "name": title, "body": notes, "make_latest": "false" });
        let (status, text) = self.call("POST", &format!("/repos/{}/releases", self.repo), Some(body))?;
        let v = expect(status, &text, &[201], &format!("creating release {tag}"))?;
        let id = v["id"].as_u64().ok_or_else(|| Error::Release(format!("release {tag}: no id in GitHub's answer")))?;
        self.releases.insert(tag.to_owned(), Release { id, assets: HashMap::new() });
        Ok(())
    }

    fn upload_asset(&mut self, tag: &str, path: &Path, progress: &dyn Fn(u64)) -> Result<()> {
        let name = path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
        let release = self.release(tag)?.ok_or_else(|| Error::Release(format!("release {tag} does not exist")))?;
        let (id, stale) = (release.id, release.assets.get(&name).map(|a| a.0));
        if let Some(asset) = stale {
            let (status, text) = self.call("DELETE", &format!("/repos/{}/releases/assets/{asset}", self.repo), None)?;
            expect_status(status, &text, &[204, 404], &format!("replacing {name}"))?;
        }

        let file = File::open(path).map_err(|e| Error::io(path, e))?;
        let size = file.metadata().map_err(|e| Error::io(path, e))?.len();
        let url = format!("{}/repos/{}/releases/{id}/assets?name={}", self.uploads, self.repo, encode(&name));
        let mut reader = Progress { inner: file, done: 0, report: progress };
        let resp = self
            .upload_agent
            .post(&url)
            .header("Authorization", &format!("Bearer {}", self.token))
            .header("Accept", "application/vnd.github+json")
            .header("Content-Type", "application/octet-stream")
            .header("Content-Length", &size.to_string())
            .send(ureq::SendBody::from_reader(&mut reader));
        let mut resp = resp.map_err(|e| Error::Release(format!("uploading {name}: {e}")))?;
        let status = resp.status().as_u16();
        let text = resp.body_mut().read_to_string().unwrap_or_default();
        let v = expect(status, &text, &[201], &format!("uploading {name}"))?;
        if v["size"].as_u64() != Some(size) {
            return Err(Error::Release(format!("uploading {name}: GitHub stored {} bytes of {size}", v["size"])));
        }
        let asset = v["id"].as_u64().unwrap_or_default();
        if let Some(r) = self.releases.get_mut(tag) {
            r.assets.insert(name, (asset, size, true));
        }
        Ok(())
    }

    fn push_manifest(&mut self, channel: Channel, version: &str, path: &Path) -> Result<()> {
        let file = channel.manifest_path();
        let bytes = std::fs::read(path).map_err(|e| Error::io(path, e))?;
        let mut body = json!({
            "message": channel.commit_title(version),
            "content": base64::engine::general_purpose::STANDARD.encode(bytes),
            "branch": BRANCH,
        });
        if let Some(sha) = self.manifest_sha.get(&channel) {
            body["sha"] = json!(sha);
        }
        let (status, text) = self.call("PUT", &format!("/repos/{}/contents/{file}", self.repo), Some(body))?;
        if status == 409 || (status == 422 && text.contains("sha")) {
            return Err(Error::Release(format!(
                "{file} changed on GitHub while publishing (published from somewhere else?): \
                 nothing was overwritten, publish again"
            )));
        }
        expect_status(status, &text, &[200, 201], &format!("committing {file}"))
    }
}

/// Counts what the upload has read from the file.
struct Progress<'a> {
    inner: File,
    done: u64,
    report: &'a dyn Fn(u64),
}

impl Read for Progress<'_> {
    fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
        let n = self.inner.read(buf)?;
        self.done += n as u64;
        (self.report)(self.done);
        Ok(n)
    }
}

fn expect(status: u16, body: &str, ok: &[u16], what: &str) -> Result<Value> {
    expect_status(status, body, ok, what)?;
    serde_json::from_str(body).map_err(|e| Error::Release(format!("{what}: unexpected answer from GitHub: {e}")))
}

fn expect_status(status: u16, body: &str, ok: &[u16], what: &str) -> Result<()> {
    if ok.contains(&status) {
        return Ok(());
    }
    let message = serde_json::from_str::<Value>(body)
        .ok()
        .and_then(|v| v["message"].as_str().map(str::to_owned))
        .unwrap_or_else(|| body.chars().take(200).collect());
    let hint = match status {
        401 => " (the token is wrong or expired)",
        403 | 404 => " (the token has no access: it needs Contents: Read and write on the repository)",
        _ => "",
    };
    Err(Error::Release(format!("{what}: GitHub answered {status}: {message}{hint}")))
}

/// Percent-encodes everything but unreserved characters (RFC 3986).
fn encode(s: &str) -> String {
    s.bytes()
        .map(|b| match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'.' | b'_' | b'~' => (b as char).to_string(),
            _ => format!("%{b:02X}"),
        })
        .collect()
}

pub fn normalize_repo(input: &str) -> Result<String> {
    let mut s = input.trim();
    let lower = s.to_ascii_lowercase();
    for prefix in ["https://github.com/", "http://github.com/", "github.com/"] {
        if lower.starts_with(prefix) {
            s = &s[prefix.len()..];
            break;
        }
    }
    s = s.trim_matches('/');
    if s.len() >= 4 && s[s.len() - 4..].eq_ignore_ascii_case(".git") {
        s = &s[..s.len() - 4];
    }
    s = s.trim_end_matches('/');
    let valid = |part: &str| {
        !part.is_empty()
            && part != "."
            && part != ".."
            && part.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.'))
    };
    let Some((owner, name)) = s.split_once('/') else {
        return Err(Error::Release("укажите репозиторий в формате владелец/репозиторий".into()));
    };
    if !valid(owner) || !valid(name) || name.contains('/') {
        return Err(Error::Release("укажите репозиторий в формате владелец/репозиторий".into()));
    }
    Ok(format!("{owner}/{name}"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{BufRead, BufReader, Write};
    use std::net::TcpListener;
    use std::sync::{Arc, Mutex};

    fn serve_github(
        handler: impl Fn(&str, &str, bool) -> (u16, Vec<u8>) + Send + Sync + 'static,
    ) -> String {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        std::thread::spawn(move || {
            for stream in listener.incoming() {
                let mut stream = stream.unwrap();
                let mut reader = BufReader::new(stream.try_clone().unwrap());
                let mut req = String::new();
                if reader.read_line(&mut req).unwrap_or(0) == 0 {
                    continue;
                }
                let mut raw = false;
                loop {
                    let mut line = String::new();
                    reader.read_line(&mut line).unwrap();
                    if line == "\r\n" || line.is_empty() {
                        break;
                    }
                    if line.to_ascii_lowercase().starts_with("accept:") && line.contains("raw") {
                        raw = true;
                    }
                }
                let target = req.split_whitespace().nth(1).unwrap_or("/");
                let (path, query) = target.split_once('?').unwrap_or((target, ""));
                let (status, body) = handler(path, query, raw);
                let reason = if status < 300 { "OK" } else { "Error" };
                let _ = write!(
                    stream,
                    "HTTP/1.1 {status} {reason}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                    body.len()
                );
                let _ = stream.write_all(&body);
            }
        });
        format!("http://{addr}")
    }

    #[test]
    fn encodes_names() {
        assert_eq!(encode("cet-0123.tar.zst.001"), "cet-0123.tar.zst.001");
        assert_eq!(encode("a b/с"), "a%20b%2F%D1%81");
    }

    #[test]
    fn normalizes_github_repo_names() {
        assert_eq!(normalize_repo("alice/my-pack").unwrap(), "alice/my-pack");
        assert_eq!(normalize_repo("  https://github.com/alice/my-pack.git/  ").unwrap(), "alice/my-pack");
        assert_eq!(normalize_repo("http://github.com/Alice_1/Pack-2.0").unwrap(), "Alice_1/Pack-2.0");
        assert_eq!(normalize_repo("github.com/alice/pack/").unwrap(), "alice/pack");
        for bad in ["", "alice", "alice/", "/pack", "alice/b/c", "alice/..", "alice/my pack"] {
            assert!(normalize_repo(bad).is_err(), "{bad:?} should fail");
        }
    }

    #[test]
    fn empty_repo_returns_no_manifest_and_empty_history() {
        let root = serve_github(|path, _, _| {
            if path.ends_with("/commits") {
                (409, br#"{"message":"Git Repository is empty."}"#.to_vec())
            } else {
                (404, br#"{"message":"Not Found"}"#.to_vec())
            }
        });
        let mut gh = GitHub::with_roots("alice/empty", "tok", &root, &root);
        assert_eq!(gh.latest_manifest().unwrap(), None);
        assert!(gh.author_builds().unwrap().is_empty());
    }

    #[test]
    fn latest_manifest_prefers_beta_and_falls_back_to_release() {
        let beta_live = Arc::new(Mutex::new(false));
        let flag = beta_live.clone();
        let root = serve_github(move |path, _, raw| {
            let has_beta = *flag.lock().unwrap();
            if path.ends_with("build/manifest-beta.json") {
                if !has_beta {
                    (404, br#"{"message":"Not Found"}"#.to_vec())
                } else if raw {
                    (200, b"beta-body".to_vec())
                } else {
                    (200, br#"{"sha":"b1"}"#.to_vec())
                }
            } else if path.ends_with("build/manifest.json") {
                if raw {
                    (200, b"release-body".to_vec())
                } else {
                    (200, br#"{"sha":"r1"}"#.to_vec())
                }
            } else {
                (404, br#"{"message":"Not Found"}"#.to_vec())
            }
        });
        let mut gh = GitHub::with_roots("alice/pack", "tok", &root, &root);
        assert_eq!(gh.latest_manifest().unwrap().as_deref(), Some("release-body"));
        *beta_live.lock().unwrap() = true;
        assert_eq!(gh.latest_manifest().unwrap().as_deref(), Some("beta-body"));
    }
}
