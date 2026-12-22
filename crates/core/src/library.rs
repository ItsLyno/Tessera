use std::sync::Mutex;

use serde::Serialize;

use crate::download::Downloader;
use crate::manifest::Manifest;
use crate::{Error, Result};

pub const TESSERA_LIBRARY: &str = "https://raw.githubusercontent.com/ItsLyno/Tessera/main/library/builds.json";
pub const LINK_SCHEME: &str = "tessera";
pub const WABBAJACK_REPOSITORIES: &str = "https://raw.githubusercontent.com/wabbajack-tools/mod-lists/master/repositories.json";
pub const WABBAJACK_SITE: &str = "https://www.wabbajack.org/";
const WABBAJACK_UNLISTED: &str = "wj-unlisted";
const PARALLEL_FETCHES: usize = 16;

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LibraryBuild {
    pub id: String,
    pub name: String,
    pub author: String,
    pub summary: String,
    pub image: Option<String>,
    pub version: Option<String>,
    pub game_version: Option<String>,
    pub mods: Option<u64>,
    pub size: Option<u64>,
    pub adult: bool,
    pub endorsements: Option<u64>,
    pub downloads: Option<u64>,
    pub updated_at: String,
    pub url: String,
    pub tags: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LibraryPage {
    pub total: u64,
    pub builds: Vec<LibraryBuild>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WabbajackList {
    pub game: String,
    pub build: LibraryBuild,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TesseraBuild {
    #[serde(flatten)]
    pub card: LibraryBuild,
    pub manifest: String,
    pub game: String,
    pub verified: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FailedBuild {
    pub manifest: String,
    pub verified: bool,
    pub error: String,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TesseraLibrary {
    pub builds: Vec<TesseraBuild>,
    pub failed: Vec<FailedBuild>,
    pub registry_error: Option<String>,
}

pub fn verified(dl: &Downloader) -> Result<Vec<String>> {
    parse_registry(&dl.get_text(TESSERA_LIBRARY)?)
}

pub fn tessera_library(dl: &Downloader, own: &[String]) -> TesseraLibrary {
    let (verified, registry_error) = match verified(dl) {
        Ok(v) => (v, None),
        Err(e) => (Vec::new(), Some(e.to_string())),
    };
    let mut urls: Vec<(String, bool)> = verified.iter().map(|u| (u.clone(), true)).collect();
    urls.extend(own.iter().filter(|u| !verified.contains(u)).map(|u| (u.clone(), false)));
    let found = parallel(&urls, |(url, verified)| (url.clone(), *verified, dl.get_text(url).and_then(|t| Manifest::from_json(&t))));
    let mut library = TesseraLibrary { registry_error, ..TesseraLibrary::default() };
    for (manifest, verified, result) in found {
        match result {
            Ok(m) => library.builds.push(TesseraBuild { card: tessera_card(&manifest, &m), game: m.game, manifest, verified }),
            Err(e) => library.failed.push(FailedBuild { manifest, verified, error: e.to_string() }),
        }
    }
    library.builds.sort_by(|a, b| b.verified.cmp(&a.verified).then_with(|| a.card.name.to_lowercase().cmp(&b.card.name.to_lowercase())));
    library
}

pub fn tessera_build(dl: &Downloader, url: &str, verified: bool) -> Result<TesseraBuild> {
    let m = Manifest::from_json(&dl.get_text(url)?)?;
    Ok(TesseraBuild { card: tessera_card(url, &m), game: m.game, manifest: url.to_owned(), verified })
}

pub fn tessera_card(manifest_url: &str, m: &Manifest) -> LibraryBuild {
    let about = m.about.clone().unwrap_or_default();
    let repo = github_repo(manifest_url);
    LibraryBuild {
        id: manifest_url.to_owned(),
        name: m.name.clone(),
        author: about.author.or_else(|| repo.as_ref().map(|(owner, _)| owner.clone())).unwrap_or_default(),
        summary: about.description.unwrap_or_default(),
        image: about.cover.filter(|u| u.starts_with("https://")),
        version: Some(m.build_version.clone()),
        game_version: Some(m.game_version.clone()).filter(|v| !v.is_empty()),
        mods: Some(m.mod_specs().count() as u64),
        size: Some(default_download_size(m)),
        adult: false,
        endorsements: None,
        downloads: None,
        updated_at: m.changelog.first().and_then(|c| c.date.clone()).unwrap_or_default(),
        url: repo.map_or_else(|| manifest_url.to_owned(), |(owner, name)| format!("https://github.com/{owner}/{name}")),
        tags: Vec::new(),
    }
}

pub fn default_download_size(m: &Manifest) -> u64 {
    let mut state = crate::state::State::default();
    let mut list = crate::modlist::ModList::default();
    if m.setup.is_some() {
        let _ = crate::wizard::apply(m, &mut state, &mut list, &crate::wizard::Answers::default());
    }
    crate::plan::plan(m, &state, &list).download_size
}

fn github_repo(manifest_url: &str) -> Option<(String, String)> {
    let mut parts = manifest_url.strip_prefix("https://raw.githubusercontent.com/")?.split('/');
    Some((parts.next()?.to_owned(), parts.next()?.to_owned()))
}

pub fn manifest_url(input: &str) -> Result<String> {
    let input = input.trim();
    if input.to_ascii_lowercase().starts_with(&format!("{LINK_SCHEME}://")) {
        return parse_link(input);
    }
    let lower = input.to_ascii_lowercase();
    if lower.starts_with("https://") && lower.ends_with(".json") {
        return Ok(input.to_owned());
    }
    if lower.starts_with("http://") && lower.ends_with(".json") {
        return Err(Error::Download("нужна ссылка https".into()));
    }
    let repo = crate::github::normalize_repo(input)
        .map_err(|_| Error::Download("нужна ссылка на manifest.json или репозиторий GitHub (владелец/репозиторий)".into()))?;
    Ok(format!("https://raw.githubusercontent.com/{repo}/main/{}", crate::release::PUBLISHED_MANIFEST))
}

pub fn parse_link(link: &str) -> Result<String> {
    let bad = || Error::Download(format!("не ссылка на сборку Tessera: {link}"));
    let (scheme, rest) = link.trim().split_once("://").ok_or_else(bad)?;
    if !scheme.eq_ignore_ascii_case(LINK_SCHEME) {
        return Err(bad());
    }
    let (action, query) = rest.split_once('?').ok_or_else(bad)?;
    if !action.trim_end_matches('/').eq_ignore_ascii_case("install") {
        return Err(bad());
    }
    let value = query.split('&').find_map(|pair| pair.strip_prefix("manifest=")).ok_or_else(bad)?;
    manifest_url(&percent_decode(value))
}

fn percent_decode(s: &str) -> String {
    let bytes = s.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        let hex = bytes.get(i + 1..i + 3).and_then(|h| std::str::from_utf8(h).ok()).and_then(|h| u8::from_str_radix(h, 16).ok());
        match (bytes[i], hex) {
            (b'%', Some(b)) => {
                out.push(b);
                i += 3;
            }
            (b'+', _) => {
                out.push(b' ');
                i += 1;
            }
            (b, _) => {
                out.push(b);
                i += 1;
            }
        }
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn parse_registry(text: &str) -> Result<Vec<String>> {
    let v: serde_json::Value = serde_json::from_str(text).map_err(|e| Error::Download(format!("{TESSERA_LIBRARY}: {e}")))?;
    let builds = v["builds"].as_array().ok_or_else(|| Error::Download(format!("{TESSERA_LIBRARY}: no builds")))?;
    Ok(builds.iter().filter_map(|b| b["manifest"].as_str()).map(str::trim).filter(|u| !u.is_empty()).map(str::to_owned).collect())
}

fn parallel<T: Sync, R: Send>(items: &[T], work: impl Fn(&T) -> R + Sync) -> Vec<R> {
    let queue = Mutex::new(items.iter());
    let found = Mutex::new(Vec::new());
    std::thread::scope(|s| {
        for _ in 0..PARALLEL_FETCHES.min(items.len()) {
            s.spawn(|| loop {
                let Some(item) = queue.lock().unwrap().next() else { break };
                let result = work(item);
                found.lock().unwrap().push(result);
            });
        }
    });
    found.into_inner().unwrap()
}

#[cfg(windows)]
pub fn register_link_handler(exe: &std::path::Path) -> Result<()> {
    use winreg::enums::HKEY_CURRENT_USER;
    use winreg::RegKey;
    let key_path = format!(r"Software\Classes\{LINK_SCHEME}");
    let err = |e: std::io::Error| Error::io(std::path::PathBuf::from(format!(r"HKCU\{key_path}")), e);
    let (key, _) = RegKey::predef(HKEY_CURRENT_USER).create_subkey(&key_path).map_err(err)?;
    key.set_value("", &"URL:Tessera build").map_err(err)?;
    key.set_value("URL Protocol", &"").map_err(err)?;
    let (command, _) = key.create_subkey(r"shell\open\command").map_err(err)?;
    command.set_value("", &crate::nxm::handler_command(exe)).map_err(err)
}

#[cfg(not(windows))]
pub fn register_link_handler(_exe: &std::path::Path) -> Result<()> {
    Ok(())
}

pub fn wabbajack_lists(dl: &Downloader) -> Result<Vec<WabbajackList>> {
    let repositories = parse_repositories(&dl.get_text(WABBAJACK_REPOSITORIES)?)?;
    let found = parallel(&repositories, |(repo, url)| dl.get_text(url).map(|text| parse_wabbajack(repo, &text)).unwrap_or_default());
    Ok(found.into_iter().flatten().collect())
}

pub fn wabbajack_builds(lists: &[WabbajackList], game: &str) -> Vec<LibraryBuild> {
    let mut builds: Vec<LibraryBuild> =
        lists.iter().filter(|l| l.game.eq_ignore_ascii_case(game)).map(|l| l.build.clone()).collect();
    builds.sort_by(|a, b| b.updated_at.cmp(&a.updated_at));
    builds
}

fn parse_repositories(text: &str) -> Result<Vec<(String, String)>> {
    let map: std::collections::BTreeMap<String, String> =
        serde_json::from_str(text).map_err(|e| Error::Download(format!("{WABBAJACK_REPOSITORIES}: {e}")))?;
    Ok(map.into_iter().collect())
}

fn parse_wabbajack(repo: &str, text: &str) -> Vec<WabbajackList> {
    if repo == WABBAJACK_UNLISTED {
        return Vec::new();
    }
    let Ok(serde_json::Value::Array(lists)) = serde_json::from_str(text) else { return Vec::new() };
    lists.iter().filter_map(|l| wabbajack_list(repo, l)).collect()
}

fn wabbajack_list(repo: &str, l: &serde_json::Value) -> Option<WabbajackList> {
    let flag = |k: &str| l[k].as_bool().unwrap_or(false);
    if flag("utility_list") || flag("force_down") {
        return None;
    }
    let text = |v: &serde_json::Value| v.as_str().map(str::trim).filter(|s| !s.is_empty()).map(str::to_owned);
    let links = &l["links"];
    let machine_url = text(&links["machineURL"])?;
    let meta = &l["download_metadata"];
    let build = LibraryBuild {
        id: format!("{repo}/{machine_url}"),
        name: text(&l["title"]).unwrap_or_else(|| machine_url.clone()),
        author: text(&l["author"]).unwrap_or_default(),
        summary: text(&l["description"]).unwrap_or_default(),
        image: text(&links["image"]).filter(|u| u.starts_with("https://")),
        version: text(&l["version"]),
        game_version: None,
        mods: meta["NumberOfArchives"].as_u64(),
        size: meta["SizeOfArchives"].as_u64(),
        adult: flag("nsfw"),
        endorsements: None,
        downloads: None,
        updated_at: text(&l["dateUpdated"]).unwrap_or_default(),
        url: [&links["readme"], &links["websiteURL"]]
            .into_iter()
            .filter_map(text)
            .find(|u| u.starts_with("https://"))
            .unwrap_or_else(|| WABBAJACK_SITE.to_owned()),
        tags: l["tags"].as_array().into_iter().flatten().filter_map(text).collect(),
    };
    Some(WabbajackList { game: text(&l["game"])?, build })
}

#[cfg(test)]
mod tests {
    use super::*;

    const LISTS: &str = r#"[
      {
        "title": "PunkCity", "description": "Night City doesn't respect you.", "author": "ReiiXz",
        "game": "cyberpunk2077", "tags": ["Hardcore", "DLC Required"], "nsfw": false, "utility_list": false, "force_down": false,
        "links": { "image": "https://raw.githubusercontent.com/a/PunkCity.webp", "readme": "https://arisuzea.github.io/PunkCity",
                   "machineURL": "PunkCity", "websiteURL": "https://punkcity.vercel.app/" },
        "download_metadata": { "NumberOfArchives": 1302, "SizeOfArchives": 22210751330, "SizeOfInstalledFiles": 24014822353 },
        "version": "3.1.3", "dateUpdated": "2026-11-25T03:50:26.0097743Z"
      },
      { "title": "Ultraviolence", "author": "x", "game": "Cyberpunk2077", "nsfw": true, "links": { "machineURL": "uv", "image": "http://insecure/uv.png" },
        "version": "3.62", "dateUpdated": "2026-12-01T00:00:00Z" },
      { "title": "Down", "author": "x", "game": "cyberpunk2077", "force_down": true, "links": { "machineURL": "down" } },
      { "title": "Helper", "author": "x", "game": "cyberpunk2077", "utility_list": true, "links": { "machineURL": "helper" } },
      { "title": "Skyrim list", "author": "x", "game": "skyrimspecialedition", "links": { "machineURL": "sky" } },
      { "title": "No machine url", "game": "cyberpunk2077", "links": {} }
    ]"#;

    #[test]
    fn wabbajack_lists_of_a_game_skip_utility_and_down_lists() {
        let lists = parse_wabbajack("Arisuzea", LISTS);
        let builds = wabbajack_builds(&lists, "cyberpunk2077");
        assert_eq!(builds.iter().map(|b| b.name.as_str()).collect::<Vec<_>>(), ["Ultraviolence", "PunkCity"]);

        let punk = &builds[1];
        assert_eq!(punk.id, "Arisuzea/PunkCity");
        assert_eq!(punk.author, "ReiiXz");
        assert_eq!(punk.summary, "Night City doesn't respect you.");
        assert_eq!(punk.image.as_deref(), Some("https://raw.githubusercontent.com/a/PunkCity.webp"));
        assert_eq!(punk.version.as_deref(), Some("3.1.3"));
        assert_eq!((punk.mods, punk.size), (Some(1302), Some(22_210_751_330)));
        assert_eq!(punk.url, "https://arisuzea.github.io/PunkCity");
        assert_eq!(punk.tags, ["Hardcore", "DLC Required"]);
        assert!(!punk.adult);

        let uv = &builds[0];
        assert!(uv.adult);
        assert_eq!(uv.image, None);
        assert_eq!(uv.url, WABBAJACK_SITE);
    }

    #[test]
    fn unlisted_wabbajack_lists_and_broken_files_give_nothing() {
        assert!(parse_wabbajack(WABBAJACK_UNLISTED, LISTS).is_empty());
        assert!(parse_wabbajack("Arisuzea", "<html>404</html>").is_empty());
    }

    #[test]
    fn repositories_are_the_wabbajack_list_files() {
        let text = r#"{ "wj-unlisted": "https://x/unlisted.json", "Keizaal": "https://x/k.json" }"#;
        assert_eq!(
            parse_repositories(text).unwrap(),
            [("Keizaal".to_owned(), "https://x/k.json".to_owned()), ("wj-unlisted".to_owned(), "https://x/unlisted.json".to_owned())]
        );
        assert!(parse_repositories("[]").is_err());
    }

    #[test]
    fn registry_lists_manifest_urls() {
        let text = r#"{ "builds": [ { "manifest": "https://raw.githubusercontent.com/ItsLyno/Tessera/main/build/manifest.json" }, { "manifest": " " } ] }"#;
        assert_eq!(parse_registry(text).unwrap(), ["https://raw.githubusercontent.com/ItsLyno/Tessera/main/build/manifest.json"]);
        assert!(parse_registry("[]").is_err());
    }

    #[test]
    fn a_link_to_a_build_is_its_manifest_or_its_repository() {
        let raw = "https://raw.githubusercontent.com/Me/Farm/main/build/manifest.json";
        assert_eq!(manifest_url(raw).unwrap(), raw);
        assert_eq!(manifest_url(" https://github.com/Me/Farm/ ").unwrap(), raw);
        assert_eq!(manifest_url("Me/Farm").unwrap(), raw);
        assert_eq!(manifest_url("https://cdn.example.com/packs/manifest-beta.json").unwrap(), "https://cdn.example.com/packs/manifest-beta.json");
        assert!(manifest_url("http://example.com/manifest.json").is_err());
        assert!(manifest_url("not a link").is_err());
        assert_eq!(manifest_url("tessera://install?manifest=Me%2FFarm").unwrap(), raw);
    }

    #[test]
    fn tessera_links_carry_the_manifest_url() {
        let raw = "https://raw.githubusercontent.com/Me/Farm/main/build/manifest.json";
        let link = "tessera://install?manifest=https%3A%2F%2Fraw.githubusercontent.com%2FMe%2FFarm%2Fmain%2Fbuild%2Fmanifest.json";
        assert_eq!(parse_link(link).unwrap(), raw);
        assert_eq!(parse_link("TESSERA://install/?manifest=Me%2FFarm").unwrap(), raw);
        assert!(parse_link("tessera://uninstall?manifest=Me%2FFarm").is_err());
        assert!(parse_link("tessera://install").is_err());
        assert!(parse_link("nxm://cyberpunk2077/mods/1").is_err());
    }

    #[test]
    fn a_tessera_build_card_comes_from_its_manifest() {
        let mut m = crate::manifest::tests::manifest(vec![crate::manifest::ModEntry::Mod(crate::manifest::tests::spec("cet", "h1"))]);
        m.name = "Farm".into();
        m.build_version = "1.2.0".into();
        m.changelog = vec![crate::manifest::ChangelogEntry { version: "1.2.0".into(), date: Some("2026-12-01".into()), notes: vec![] }];
        let url = "https://raw.githubusercontent.com/Me/Farm/main/build/manifest.json";
        let card = tessera_card(url, &m);
        assert_eq!((card.id.as_str(), card.name.as_str(), card.author.as_str()), (url, "Farm", "Me"));
        assert_eq!((card.version.as_deref(), card.game_version.as_deref()), (Some("1.2.0"), Some("2.31")));
        assert_eq!(card.mods, Some(1));
        assert_eq!(card.size, Some(m.packages().map(|p| p.download_size()).sum()));
        assert_eq!(card.updated_at, "2026-12-01");
        assert_eq!(card.url, "https://github.com/Me/Farm");
        assert_eq!((card.summary.as_str(), card.image.as_ref()), ("", None));

        m.about = Some(crate::manifest::About {
            description: Some("Cosy".into()),
            author: Some("Farmer".into()),
            cover: Some("http://insecure/cover.png".into()),
        });
        let card = tessera_card("https://cdn.example.com/manifest.json", &m);
        assert_eq!((card.author.as_str(), card.summary.as_str(), card.image.as_ref()), ("Farmer", "Cosy", None));
        assert_eq!(card.url, "https://cdn.example.com/manifest.json");
    }
}
