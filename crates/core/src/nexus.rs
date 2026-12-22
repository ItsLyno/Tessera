//! The Nexus Mods API.
//!
//! [`Nexus`]: mod authors and titles (`/v1/games/{game}/mods/{id}.json`) for
//! [`crate::publish::build`]. Optional: without a key the build keeps what the
//! previous manifest had for the same Nexus page.
//!
//! [`NexusApi`]: the player's account, for version tracking
//! ([`crate::tracking`]) and downloads from nxm links ([`crate::nxm`]).

use std::collections::HashMap;
use std::sync::Mutex;
use std::time::Duration;

use serde::{Deserialize, Serialize};

use crate::library::{LibraryBuild, LibraryPage};
use crate::meta::ModMeta;
use crate::publish::ModInfo;
use crate::{Error, Result};

pub const API_URL: &str = "https://api.nexusmods.com";

/// ureq has no overall timeout by default: one stalled request would hold the whole build.
const TIMEOUT: Duration = Duration::from_secs(15);
const MAX_FAILURES: u32 = 3;

pub struct Nexus {
    key: Option<String>,
    /// Lookups that failed in a row; the build gives up on Nexus after a few
    /// instead of waiting on an unreachable API for every mod.
    failures: u32,
    agent: ureq::Agent,
    cache: HashMap<(String, u64), ModInfo>,
    /// Failed lookups, for the author to read after the build.
    pub warnings: Vec<String>,
}

impl Nexus {
    pub fn new(key: Option<String>) -> Self {
        let agent = ureq::Agent::config_builder().timeout_global(Some(TIMEOUT)).build().new_agent();
        Self { key: key.filter(|k| !k.trim().is_empty()), failures: 0, agent, cache: HashMap::new(), warnings: Vec::new() }
    }

    pub fn has_key(&self) -> bool {
        self.key.is_some()
    }

    pub fn info(&mut self, game: &crate::games::Game, meta: &ModMeta) -> ModInfo {
        if self.failures >= MAX_FAILURES {
            return ModInfo::default();
        }
        let (Some(key), Some(mod_id)) = (&self.key, meta.mod_id) else { return ModInfo::default() };
        let game = meta.nexus_game(game);
        if let Some(hit) = self.cache.get(&(game.clone(), mod_id)) {
            return hit.clone();
        }
        let url = format!("https://api.nexusmods.com/v1/games/{game}/mods/{mod_id}.json");
        let result = self
            .agent
            .get(&url)
            .header("apikey", key)
            .call()
            .and_then(|mut resp| resp.body_mut().read_json::<serde_json::Value>());
        let info = match result {
            Ok(v) => {
                self.failures = 0;
                ModInfo {
                    author: v["author"].as_str().filter(|s| !s.is_empty()).map(Into::into),
                    title: v["name"].as_str().filter(|s| !s.is_empty()).map(Into::into),
                }
            }
            Err(e) => {
                self.warnings.push(format!("Nexus {mod_id}: {e}"));
                // A hidden or deleted mod answers 404: Nexus itself is fine.
                let reachable = matches!(e, ureq::Error::StatusCode(code) if code != 429);
                self.failures = if reachable { 0 } else { self.failures + 1 };
                if self.failures == MAX_FAILURES {
                    self.warnings.push(format!("Nexus failed {MAX_FAILURES} times in a row, authors of the remaining mods are kept from the previous build"));
                }
                ModInfo::default()
            }
        };
        self.cache.insert((game, mod_id), info.clone());
        info
    }
}

/// The account behind an API key (`/v1/users/validate.json`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct User {
    pub name: String,
    /// Premium accounts get download links from the API; free ones only for
    /// a file the player clicked on the site (an nxm link with a key).
    pub premium: bool,
}

/// One file of a mod page (`/files.json`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct FileInfo {
    pub file_id: u64,
    /// Display name on the files tab ("Main File").
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub version: Option<String>,
    /// MAIN, UPDATE, OPTIONAL, OLD_VERSION, MISCELLANEOUS, ARCHIVED; null on
    /// some removed files.
    #[serde(default)]
    pub category_name: Option<String>,
    /// Archive name, which MO2 records as `installationFile`.
    #[serde(default)]
    pub file_name: String,
    #[serde(default)]
    pub size_in_bytes: Option<u64>,
    /// Kilobytes; the only size older files have.
    #[serde(default)]
    pub size_kb: Option<u64>,
    #[serde(default)]
    pub uploaded_timestamp: u64,
}

impl FileInfo {
    /// Old versions and archived files stay on the page but are no update target.
    pub fn is_current(&self) -> bool {
        !matches!(self.category_name.as_deref(), None | Some("OLD_VERSION" | "ARCHIVED" | "DELETED" | "REMOVED"))
    }

    pub fn size(&self) -> Option<u64> {
        self.size_in_bytes.or(self.size_kb.map(|kb| kb * 1024))
    }
}

/// The author marked `new_file_id` as the next version of `old_file_id`:
/// how Nexus tells which file replaces which when a page has several.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct FileUpdate {
    pub old_file_id: u64,
    pub new_file_id: u64,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct ModFiles {
    #[serde(default)]
    pub files: Vec<FileInfo>,
    #[serde(default)]
    pub file_updates: Vec<FileUpdate>,
}

impl ModFiles {
    pub fn downloadable(&self) -> Vec<FileInfo> {
        let mut files: Vec<_> = self.files.iter().filter(|f| f.is_current()).cloned().collect();
        files.sort_by_key(|f| (f.category_name.as_deref() != Some("MAIN"), std::cmp::Reverse(f.uploaded_timestamp)));
        files
    }
}

/// The parts of `/mods/{id}.json` version tracking needs.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct ModPage {
    #[serde(default)]
    pub name: Option<String>,
    #[serde(default)]
    pub version: Option<String>,
    #[serde(default)]
    pub author: Option<String>,
    /// False for hidden, removed or under-moderation pages.
    #[serde(default = "yes")]
    pub available: bool,
}

fn yes() -> bool {
    true
}

/// `/mods/updated.json`: a mod whose files changed within the period.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
pub struct Updated {
    pub mod_id: u64,
    pub latest_file_update: u64,
}

/// Periods `/mods/updated.json` accepts.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Period {
    Day,
    Week,
    Month,
}

impl Period {
    pub const fn secs(self) -> u64 {
        match self {
            Period::Day => 86_400,
            Period::Week => 7 * 86_400,
            Period::Month => 28 * 86_400,
        }
    }

    fn param(self) -> &'static str {
        match self {
            Period::Day => "1d",
            Period::Week => "1w",
            Period::Month => "1m",
        }
    }

    /// The shortest period that covers `secs`, if any does.
    pub fn covering(secs: u64) -> Option<Self> {
        [Period::Day, Period::Week, Period::Month].into_iter().find(|p| secs <= p.secs())
    }
}

/// Requests left, from the `x-rl-*` headers of the last answer. Nexus counts
/// per account: a daily allowance, then an hourly one once it is spent.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RateLimit {
    pub daily: Option<u64>,
    pub hourly: Option<u64>,
    /// Allowances (`x-rl-*-limit`): 20 000 a day, 500 an hour at the time of writing.
    #[serde(default)]
    pub daily_limit: Option<u64>,
    #[serde(default)]
    pub hourly_limit: Option<u64>,
}

/// The Nexus Mods API with the player's key.
pub struct NexusApi {
    base: String,
    key: String,
    agent: ureq::Agent,
    limit: Mutex<RateLimit>,
}

impl NexusApi {
    pub fn new(key: &str) -> Self {
        Self::with_base(API_URL, key)
    }

    pub fn with_base(base: &str, key: &str) -> Self {
        static AGENT: std::sync::OnceLock<ureq::Agent> = std::sync::OnceLock::new();
        let agent = AGENT
            .get_or_init(|| {
                ureq::Agent::config_builder()
                    .http_status_as_error(false)
                    .timeout_global(Some(TIMEOUT))
                    .user_agent(concat!("Tessera/", env!("CARGO_PKG_VERSION")))
                    .build()
                    .new_agent()
            })
            .clone();
        Self { base: base.trim_end_matches('/').to_owned(), key: key.trim().to_owned(), agent, limit: Mutex::default() }
    }

    pub fn has_key(&self) -> bool {
        !self.key.is_empty()
    }

    pub fn rate_limit(&self) -> RateLimit {
        *self.limit.lock().unwrap()
    }

    /// Nexus asks API clients to name themselves.
    fn named<B>(&self, req: ureq::RequestBuilder<B>) -> ureq::RequestBuilder<B> {
        req.header("Application-Name", "Tessera").header("Application-Version", env!("CARGO_PKG_VERSION"))
    }

    fn get<T: serde::de::DeserializeOwned>(&self, path: &str) -> Result<T> {
        let resp = self.named(self.agent.get(format!("{}{path}", self.base))).header("apikey", &self.key).call();
        self.read(resp, path)
    }

    /// GraphQL needs no key for public data: the player may not have logged in.
    fn graphql(&self, query: &str, variables: serde_json::Value) -> Result<serde_json::Value> {
        let mut req = self.named(self.agent.post(format!("{}/v2/graphql", self.base)));
        if !self.key.is_empty() {
            req = req.header("apikey", &self.key);
        }
        let v: serde_json::Value = self.read(req.send_json(serde_json::json!({ "query": query, "variables": variables })), "/v2/graphql")?;
        match v["errors"][0]["message"].as_str() {
            Some(message) => Err(Error::Download(format!("Nexus: {message}"))),
            None => Ok(v),
        }
    }

    fn read<T: serde::de::DeserializeOwned>(
        &self,
        resp: std::result::Result<ureq::http::Response<ureq::Body>, ureq::Error>,
        path: &str,
    ) -> Result<T> {
        let mut resp = resp.map_err(|e| Error::Download(format!("Nexus: {e}")))?;
        let header = |name: &str| resp.headers().get(name).and_then(|v| v.to_str().ok()).and_then(|v| v.trim().parse().ok());
        let limit = RateLimit {
            daily: header("x-rl-daily-remaining"),
            hourly: header("x-rl-hourly-remaining"),
            daily_limit: header("x-rl-daily-limit"),
            hourly_limit: header("x-rl-hourly-limit"),
        };
        if limit != RateLimit::default() {
            *self.limit.lock().unwrap() = limit;
        }
        let status = resp.status().as_u16();
        if !(200..300).contains(&status) {
            // Nexus explains refusals in `{"message": …}`.
            let message = resp
                .body_mut()
                .read_json::<serde_json::Value>()
                .ok()
                .and_then(|v| v["message"].as_str().map(str::to_owned))
                .unwrap_or_default();
            return Err(Error::Nexus { status, message });
        }
        resp.body_mut().read_json::<T>().map_err(|e| Error::Download(format!("Nexus {path}: {e}")))
    }

    pub fn validate(&self) -> Result<User> {
        let v: serde_json::Value = self.get("/v1/users/validate.json")?;
        // Older answers spell it `is_premium?`.
        let flag = |k: &str| v[k].as_bool().unwrap_or(false);
        Ok(User {
            name: v["name"].as_str().unwrap_or_default().to_owned(),
            premium: flag("is_premium") || flag("is_premium?"),
        })
    }

    pub fn mod_page(&self, game: &str, mod_id: u64) -> Result<ModPage> {
        self.get(&format!("/v1/games/{game}/mods/{mod_id}.json"))
    }

    pub fn files(&self, game: &str, mod_id: u64) -> Result<ModFiles> {
        self.get(&format!("/v1/games/{game}/mods/{mod_id}/files.json"))
    }

    pub fn updated(&self, game: &str, period: Period) -> Result<Vec<Updated>> {
        self.get(&format!("/v1/games/{game}/mods/updated.json?period={}", period.param()))
    }

    /// CDN addresses of a file, best first. `permit` is the key and expiry of
    /// an nxm link; without one only a Premium account gets an answer.
    pub fn download_links(&self, game: &str, mod_id: u64, file_id: u64, permit: Option<(&str, u64)>) -> Result<Vec<String>> {
        let mut path = format!("/v1/games/{game}/mods/{mod_id}/files/{file_id}/download_link.json");
        if let Some((key, expires)) = permit {
            path.push_str(&format!("?key={key}&expires={expires}"));
        }
        let links: Vec<serde_json::Value> = self.get(&path)?;
        Ok(links.iter().filter_map(|l| l["URI"].as_str().map(str::to_owned)).collect())
    }

    /// What the pages of `mod_ids` list as requirements: only GraphQL v2 has
    /// them. Pages Nexus doesn't return (hidden, removed) are missing from the map.
    pub fn requirements(&self, game: &str, mod_ids: &[u64]) -> Result<HashMap<u64, Vec<Requirement>>> {
        const QUERY: &str = "query($ids: [CompositeDomainWithIdInput!]!) { legacyModsByDomain(ids: $ids, count: 40) { nodes { \
            modId gameId modRequirements { nexusRequirements(count: 30) { nodes { modId gameId modName notes url externalRequirement } } } } } }";
        let mut out = HashMap::new();
        // 40 pages × 30 requirements stays under the API's query complexity limit.
        for chunk in mod_ids.chunks(40) {
            let ids: Vec<_> = chunk.iter().map(|id| serde_json::json!({ "gameDomain": game, "modId": id })).collect();
            let v = self.graphql(QUERY, serde_json::json!({ "ids": ids }))?;
            for node in v["data"]["legacyModsByDomain"]["nodes"].as_array().into_iter().flatten() {
                if let Some(mod_id) = node["modId"].as_u64() {
                    out.insert(mod_id, requirements(node, game));
                }
            }
        }
        Ok(out)
    }
}

pub const CATALOG_PAGE: u64 = 30;

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum CatalogSort {
    #[default]
    Endorsements,
    Updated,
    Created,
}

impl CatalogSort {
    fn field(self) -> &'static str {
        match self {
            CatalogSort::Endorsements => "endorsements",
            CatalogSort::Updated => "updatedAt",
            CatalogSort::Created => "createdAt",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum CatalogPeriod {
    Day,
    Week,
    Month,
    Year,
}

impl CatalogPeriod {
    const fn secs(self) -> u64 {
        match self {
            CatalogPeriod::Day => 86_400,
            CatalogPeriod::Week => 7 * 86_400,
            CatalogPeriod::Month => 30 * 86_400,
            CatalogPeriod::Year => 365 * 86_400,
        }
    }
}

const AI_TAGS: [&str; 3] = ["AI-Generated Content", "AI Media", "AI Assisted"];
const TRANSLATION_TAG: &str = "Translation";

#[derive(Debug, Clone, Default, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct CatalogQuery {
    pub text: String,
    pub sort: CatalogSort,
    pub adult: bool,
    pub offset: u64,
    pub category: Option<String>,
    pub author: Option<String>,
    pub tags: Vec<String>,
    pub period: Option<CatalogPeriod>,
    pub hide_ai: bool,
    pub hide_translations: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Facet {
    pub name: String,
    pub count: u64,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CatalogFacets {
    pub categories: Vec<Facet>,
    pub tags: Vec<Facet>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CatalogMod {
    pub mod_id: u64,
    pub name: String,
    pub summary: String,
    pub version: Option<String>,
    pub category: Option<String>,
    pub author: String,
    pub downloads: u64,
    pub endorsements: u64,
    pub created_at: String,
    pub updated_at: String,
    pub adult: bool,
    pub thumbnail: Option<String>,
    pub picture: Option<String>,
    pub page_url: String,
    pub files_url: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CatalogPage {
    pub game: String,
    pub total: u64,
    pub mods: Vec<CatalogMod>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct ModDetails {
    pub mod_info: Option<CatalogMod>,
    pub game_id: Option<u64>,
    pub description: String,
    pub requirements: Vec<Requirement>,
}

impl NexusApi {
    pub fn catalog(&self, game: &str, query: &CatalogQuery) -> Result<CatalogPage> {
        const QUERY: &str = "query($filter: ModsFilter, $sort: [ModsSort!], $offset: Int, $count: Int) { \
            mods(filter: $filter, sort: $sort, offset: $offset, count: $count) { totalCount nodes { \
            modId name summary version category downloads endorsements createdAt updatedAt adultContent thumbnailLargeUrl thumbnailUrl pictureUrl uploader { name } } } }";
        let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_secs());
        Ok(catalog_page(&self.graphql(QUERY, catalog_variables(game, query, now))?, game))
    }

    pub fn catalog_facets(&self, game: &str, adult: bool) -> Result<CatalogFacets> {
        const QUERY: &str = "query($filter: ModsFilter) { mods(filter: $filter, count: 0, facets: { categoryName: [], tag: [] }) { facetsData } }";
        let query = CatalogQuery { adult, ..CatalogQuery::default() };
        let variables = serde_json::json!({ "filter": catalog_variables(game, &query, 0)["filter"] });
        Ok(catalog_facets(&self.graphql(QUERY, variables)?))
    }

    pub fn mod_details(&self, game: &str, mod_id: u64) -> Result<ModDetails> {
        const QUERY: &str = "query($ids: [CompositeDomainWithIdInput!]!) { legacyModsByDomain(ids: $ids) { nodes { \
            modId gameId name summary version category downloads endorsements createdAt updatedAt adultContent thumbnailLargeUrl thumbnailUrl pictureUrl uploader { name } \
            description modRequirements { nexusRequirements(count: 30) { nodes { modId gameId modName notes url externalRequirement } } } } } }";
        let v = self.graphql(QUERY, serde_json::json!({ "ids": [{ "gameDomain": game, "modId": mod_id }] }))?;
        Ok(parse_mod_details(&v, game))
    }

    pub fn mod_cards(&self, game: &str, mod_ids: &[u64]) -> Result<Vec<CatalogMod>> {
        const QUERY: &str = "query($ids: [CompositeDomainWithIdInput!]!) { legacyModsByDomain(ids: $ids, count: 40) { nodes { \
            modId name summary version category downloads endorsements createdAt updatedAt adultContent thumbnailLargeUrl thumbnailUrl pictureUrl uploader { name } } } }";
        let mut cards = Vec::new();
        for chunk in mod_ids.chunks(40) {
            let ids: Vec<_> = chunk.iter().map(|id| serde_json::json!({ "gameDomain": game, "modId": id })).collect();
            cards.extend(parse_mod_cards(&self.graphql(QUERY, serde_json::json!({ "ids": ids }))?, game));
        }
        Ok(cards)
    }

    pub fn catalog_files(&self, game: &str, mod_id: u64, game_id: Option<u64>) -> Result<Vec<FileInfo>> {
        if self.has_key() {
            return Ok(self.files(game, mod_id)?.downloadable());
        }
        let Some(game_id) = game_id else {
            return Ok(Vec::new());
        };
        const QUERY: &str = "query($modId: ID!, $gameId: ID!) { modFiles(modId: $modId, gameId: $gameId) { \
            fileId name version category uri size sizeInBytes date } }";
        let v = self.graphql(QUERY, serde_json::json!({ "modId": mod_id.to_string(), "gameId": game_id.to_string() }))?;
        Ok(parse_graphql_files(&v).downloadable())
    }
}

fn catalog_variables(game: &str, query: &CatalogQuery, now: u64) -> serde_json::Value {
    let mut filter = serde_json::json!({ "gameDomainName": [{ "value": game, "op": "EQUALS" }] });
    let text = query.text.trim();
    if !text.is_empty() {
        filter["nameStemmed"] = serde_json::json!([{ "value": text, "op": "MATCHES" }]);
    }
    if !query.adult {
        filter["adultContent"] = serde_json::json!([{ "value": false, "op": "EQUALS" }]);
    }
    if let Some(category) = &query.category {
        filter["categoryName"] = serde_json::json!([{ "value": category, "op": "EQUALS" }]);
    }
    if let Some(author) = query.author.as_deref().map(str::trim).filter(|a| !a.is_empty()) {
        filter["uploader"] = serde_json::json!([{ "value": author, "op": "EQUALS" }]);
    }
    let shown = query.tags.iter().map(|t| serde_json::json!({ "value": t, "op": "EQUALS" }));
    let hidden_ai = AI_TAGS.iter().filter(|_| query.hide_ai).map(|t| serde_json::json!({ "value": t, "op": "NOT_EQUALS" }));
    let hidden_tr = query.hide_translations.then(|| serde_json::json!({ "value": TRANSLATION_TAG, "op": "NOT_EQUALS" }));
    let tags: Vec<_> = shown.chain(hidden_ai).chain(hidden_tr).collect();
    if !tags.is_empty() {
        filter["tag"] = serde_json::Value::Array(tags);
    }
    if let Some(period) = query.period {
        let field = if query.sort == CatalogSort::Updated { "updatedAt" } else { "createdAt" };
        filter[field] = serde_json::json!([{ "value": now.saturating_sub(period.secs()).to_string(), "op": "GTE" }]);
    }
    serde_json::json!({
        "filter": filter,
        "sort": [{ query.sort.field(): { "direction": "DESC" } }],
        "offset": query.offset,
        "count": CATALOG_PAGE,
    })
}

fn catalog_mod(n: &serde_json::Value, game: &str) -> Option<CatalogMod> {
    let text = |n: &serde_json::Value, k: &str| unescape(n[k].as_str().unwrap_or_default().trim());
    let image = |n: &serde_json::Value, k: &str| n[k].as_str().filter(|u| u.starts_with("https://")).map(str::to_owned);
    let mod_id = n["modId"].as_u64()?;
    Some(CatalogMod {
        mod_id,
        name: text(n, "name"),
        summary: text(n, "summary"),
        version: Some(text(n, "version")).filter(|v| !v.is_empty()),
        category: Some(text(n, "category")).filter(|c| !c.is_empty()),
        author: text(&n["uploader"], "name"),
        downloads: n["downloads"].as_u64().unwrap_or_default(),
        endorsements: n["endorsements"].as_u64().unwrap_or_default(),
        created_at: text(n, "createdAt"),
        updated_at: text(n, "updatedAt"),
        adult: n["adultContent"].as_bool().unwrap_or_default(),
        thumbnail: image(n, "thumbnailLargeUrl").or_else(|| image(n, "thumbnailUrl")),
        picture: image(n, "pictureUrl"),
        page_url: format!("https://www.nexusmods.com/{game}/mods/{mod_id}"),
        files_url: crate::nxm::file_page(game, mod_id),
    })
}

fn catalog_page(v: &serde_json::Value, game: &str) -> CatalogPage {
    let mods = &v["data"]["mods"];
    let mods_of_page = mods["nodes"].as_array().into_iter().flatten().filter_map(|n| catalog_mod(n, game)).collect();
    CatalogPage { game: game.to_owned(), total: mods["totalCount"].as_u64().unwrap_or_default(), mods: mods_of_page }
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum CollectionSort {
    #[default]
    Downloads,
    Endorsements,
    Updated,
}

impl CollectionSort {
    fn field(self) -> &'static str {
        match self {
            CollectionSort::Downloads => "downloads",
            CollectionSort::Endorsements => "endorsements",
            CollectionSort::Updated => "updatedAt",
        }
    }
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct CollectionQuery {
    pub text: String,
    pub sort: CollectionSort,
    pub adult: bool,
    pub offset: u64,
}

impl NexusApi {
    pub fn collections(&self, game: &str, query: &CollectionQuery) -> Result<LibraryPage> {
        const QUERY: &str = "query($filter: CollectionsSearchFilter, $sort: [CollectionsSearchSort!], $offset: Int, $count: Int) { \
            collectionsV2(filter: $filter, sort: $sort, offset: $offset, count: $count) { totalCount nodes { \
            slug name summary endorsements totalDownloads updatedAt adultContent user { name } category { name } \
            latestPublishedRevision { revisionNumber modCount totalSize adultContent gameVersions { reference } } \
            tileImage { url thumbnailUrl(size: med) } } } }";
        Ok(collections_page(&self.graphql(QUERY, collection_variables(game, query))?, game))
    }
}

fn collection_variables(game: &str, query: &CollectionQuery) -> serde_json::Value {
    let mut filter = serde_json::json!({ "gameDomain": [{ "value": game, "op": "EQUALS" }] });
    let text = query.text.trim();
    if !text.is_empty() {
        filter["generalSearch"] = serde_json::json!([{ "value": text, "op": "WILDCARD" }]);
    }
    if !query.adult {
        filter["adultContent"] = serde_json::json!([{ "value": false, "op": "EQUALS" }]);
    }
    serde_json::json!({
        "filter": filter,
        "sort": [{ query.sort.field(): { "direction": "DESC" } }],
        "offset": query.offset,
        "count": CATALOG_PAGE,
    })
}

fn collection(n: &serde_json::Value, game: &str) -> Option<LibraryBuild> {
    let text = |v: &serde_json::Value| unescape(v.as_str().unwrap_or_default().trim());
    let https = |v: &serde_json::Value| v.as_str().filter(|u| u.starts_with("https://")).map(str::to_owned);
    let slug = n["slug"].as_str().filter(|s| !s.is_empty())?;
    let revision = &n["latestPublishedRevision"];
    let flag = |v: &serde_json::Value| v.as_bool().unwrap_or(false);
    Some(LibraryBuild {
        id: slug.to_owned(),
        name: text(&n["name"]),
        author: text(&n["user"]["name"]),
        summary: text(&n["summary"]),
        image: https(&n["tileImage"]["thumbnailUrl"]).or_else(|| https(&n["tileImage"]["url"])),
        version: revision["revisionNumber"].as_u64().map(|r| r.to_string()),
        game_version: revision["gameVersions"][0]["reference"].as_str().map(str::to_owned),
        mods: parse_u64(&revision["modCount"]),
        size: parse_u64(&revision["totalSize"]),
        adult: flag(&n["adultContent"]) || flag(&revision["adultContent"]),
        endorsements: parse_u64(&n["endorsements"]),
        downloads: parse_u64(&n["totalDownloads"]),
        updated_at: text(&n["updatedAt"]),
        url: format!("https://www.nexusmods.com/games/{game}/collections/{slug}"),
        tags: n["category"]["name"].as_str().map(|c| vec![unescape(c.trim())]).unwrap_or_default(),
    })
}

fn collections_page(v: &serde_json::Value, game: &str) -> LibraryPage {
    let found = &v["data"]["collectionsV2"];
    LibraryPage {
        total: found["totalCount"].as_u64().unwrap_or_default(),
        builds: found["nodes"].as_array().into_iter().flatten().filter_map(|n| collection(n, game)).collect(),
    }
}

fn parse_mod_details(v: &serde_json::Value, game: &str) -> ModDetails {
    let node = &v["data"]["legacyModsByDomain"]["nodes"][0];
    if node.is_null() {
        return ModDetails::default();
    }
    ModDetails {
        mod_info: catalog_mod(node, game),
        game_id: node["gameId"].as_u64(),
        description: description_text(node["description"].as_str().unwrap_or_default()),
        requirements: requirements(node, game),
    }
}

fn parse_mod_cards(v: &serde_json::Value, game: &str) -> Vec<CatalogMod> {
    v["data"]["legacyModsByDomain"]["nodes"].as_array().into_iter().flatten().filter_map(|n| catalog_mod(n, game)).collect()
}

fn parse_u64(v: &serde_json::Value) -> Option<u64> {
    v.as_u64().or_else(|| v.as_str().and_then(|s| s.parse().ok()))
}

fn parse_graphql_files(v: &serde_json::Value) -> ModFiles {
    let files = v["data"]["modFiles"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|f| {
            let file_id = parse_u64(&f["fileId"])?;
            let text = |k: &str| unescape(f[k].as_str().unwrap_or_default().trim());
            Some(FileInfo {
                file_id,
                name: text("name"),
                version: Some(text("version")).filter(|v| !v.is_empty()),
                category_name: f["category"].as_str().map(str::to_owned),
                file_name: text("uri"),
                size_in_bytes: parse_u64(&f["sizeInBytes"]),
                size_kb: parse_u64(&f["size"]),
                uploaded_timestamp: parse_u64(&f["date"]).unwrap_or_default(),
            })
        })
        .collect();
    ModFiles { files, file_updates: Vec::new() }
}

fn catalog_facets(v: &serde_json::Value) -> CatalogFacets {
    let facets = &v["data"]["mods"]["facetsData"];
    let list = |key: &str| {
        let mut list: Vec<_> = facets[key]
            .as_object()
            .into_iter()
            .flatten()
            .filter_map(|(name, count)| Some(Facet { name: unescape(name), count: count.as_u64()? }))
            .collect();
        list.sort_by(|a, b| b.count.cmp(&a.count).then_with(|| a.name.cmp(&b.name)));
        list
    };
    CatalogFacets { categories: list("categoryName"), tags: list("tag") }
}

/// Nexus stores descriptions as BBCode with HTML line breaks and entities; the launcher renders the BBCode itself.
fn description_text(bbcode: &str) -> String {
    let s = bbcode.replace("\r\n", "\n").replace("\n<br />", "\n").replace("<br />", "\n").replace("<br>", "\n");
    let mut text = String::new();
    let mut blank = 0;
    for line in unescape(&s).lines().map(str::trim_end) {
        blank = if line.is_empty() { blank + 1 } else { 0 };
        if blank < 2 {
            text.push_str(line);
            text.push('\n');
        }
    }
    text.trim().to_owned()
}

/// One entry of a mod page's requirements.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Requirement {
    /// A mod of the same game on Nexus; `None`: a tool, another site, another game's mod.
    #[serde(default)]
    pub mod_id: Option<u64>,
    pub name: String,
    #[serde(default)]
    pub url: String,
    #[serde(default)]
    pub notes: String,
}

/// Requirements of a `legacyModsByDomain` node. Authors often add a Nexus mod
/// as an "external" link to its page: those count as the mod.
fn requirements(node: &serde_json::Value, game: &str) -> Vec<Requirement> {
    let game_id = node["gameId"].to_string();
    let list = node["modRequirements"]["nexusRequirements"]["nodes"].as_array();
    list.into_iter()
        .flatten()
        .map(|r| {
            let text = |k: &str| unescape(r[k].as_str().unwrap_or_default().trim());
            // Any author writes these, and the launcher opens them: web links only.
            let url = Some(text("url")).filter(|u| u.to_lowercase().starts_with("https://") || u.to_lowercase().starts_with("http://")).unwrap_or_default();
            let mod_id = match r["externalRequirement"].as_bool() {
                Some(false) if r["gameId"].as_str() == Some(&game_id) => r["modId"].as_str().and_then(|s| s.parse().ok()),
                _ => page_mod_id(&url, game),
            };
            let url = mod_id.map_or(url, |id| format!("https://www.nexusmods.com/{game}/mods/{id}"));
            Requirement { mod_id, name: text("modName"), url, notes: text("notes") }
        })
        .collect()
}

/// `https://www.nexusmods.com/cyberpunk2077/mods/107?tab=files` → 107.
fn page_mod_id(url: &str, game: &str) -> Option<u64> {
    let url = url.to_lowercase();
    let rest = &url[url.find(&format!("nexusmods.com/{game}/mods/"))? + game.len() + 20..];
    let digits: String = rest.chars().take_while(char::is_ascii_digit).collect();
    digits.parse().ok().filter(|&id| id > 0)
}

/// Nexus returns names and notes HTML-escaped (`&#92;` for `\`).
fn unescape(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut rest = s;
    while let Some(i) = rest.find('&') {
        out.push_str(&rest[..i]);
        rest = &rest[i..];
        let end = rest.find(';').filter(|&e| e <= 8);
        let ch = end.and_then(|e| match &rest[1..e] {
            "amp" => Some('&'),
            "lt" => Some('<'),
            "gt" => Some('>'),
            "quot" => Some('"'),
            "apos" => Some('\''),
            n => n.strip_prefix('#').and_then(|d| d.parse().ok()).and_then(char::from_u32),
        });
        match (ch, end) {
            (Some(c), Some(e)) => {
                out.push(c);
                rest = &rest[e + 1..];
            }
            _ => {
                out.push('&');
                rest = &rest[1..];
            }
        }
    }
    out.push_str(rest);
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_requirements() {
        let node = serde_json::json!({ "modId": 712, "gameId": 3333, "modRequirements": { "nexusRequirements": { "nodes": [
            { "modId": "3051", "gameId": "3333", "modName": "Nulled", "notes": "", "url": "", "externalRequirement": false },
            { "modId": "0", "gameId": "0", "modName": "CET", "notes": "a&#92;b &amp; c", "url": "https://www.nexusmods.com/Cyberpunk2077/mods/107?tab=files", "externalRequirement": true },
            { "modId": "0", "gameId": "0", "modName": "ReShade", "notes": "", "url": "https://reshade.me/", "externalRequirement": true },
            { "modId": "5", "gameId": "1704", "modName": "Other game", "notes": "", "url": "", "externalRequirement": false },
            { "modId": "0", "gameId": "0", "modName": "Trap", "notes": "", "url": "file:///C:/Windows/evil.exe", "externalRequirement": true },
        ] } } });
        let r = requirements(&node, "cyberpunk2077");
        assert_eq!(r.iter().map(|r| r.mod_id).collect::<Vec<_>>(), [Some(3051), Some(107), None, None, None]);
        assert_eq!(r[4].url, "");
        assert_eq!(r[0].url, "https://www.nexusmods.com/cyberpunk2077/mods/3051");
        assert_eq!(r[1].notes, "a\\b & c");
        assert_eq!(r[2].url, "https://reshade.me/");
        assert_eq!(unescape("&broken &#99999999; &lt;"), "&broken &#99999999; <");
    }

    #[test]
    fn downloadable_files_put_main_first_and_drop_old_versions() {
        let file = |file_id, category: Option<&str>, uploaded_timestamp| FileInfo {
            file_id,
            name: String::new(),
            version: None,
            category_name: category.map(str::to_owned),
            file_name: String::new(),
            size_in_bytes: None,
            size_kb: None,
            uploaded_timestamp,
        };
        let files = ModFiles {
            files: vec![
                file(1, Some("OPTIONAL"), 30),
                file(2, Some("OLD_VERSION"), 40),
                file(3, Some("MAIN"), 10),
                file(4, Some("MAIN"), 20),
                file(5, None, 50),
                file(6, Some("UPDATE"), 60),
            ],
            file_updates: Vec::new(),
        };
        assert_eq!(files.downloadable().iter().map(|f| f.file_id).collect::<Vec<_>>(), [4, 3, 6, 1]);
    }

    #[test]
    fn catalog_query_filters_by_game_text_and_adult_content() {
        let query = CatalogQuery { text: "  vehicle ".into(), sort: CatalogSort::Updated, offset: 40, ..CatalogQuery::default() };
        let v = catalog_variables("cyberpunk2077", &query, 0);
        assert_eq!(v["filter"]["gameDomainName"], serde_json::json!([{ "value": "cyberpunk2077", "op": "EQUALS" }]));
        assert_eq!(v["filter"]["nameStemmed"], serde_json::json!([{ "value": "vehicle", "op": "MATCHES" }]));
        assert_eq!(v["filter"]["adultContent"], serde_json::json!([{ "value": false, "op": "EQUALS" }]));
        assert_eq!(v["sort"], serde_json::json!([{ "updatedAt": { "direction": "DESC" } }]));
        assert_eq!((v["offset"].as_u64(), v["count"].as_u64()), (Some(40), Some(30)));

        let all = CatalogQuery { text: " ".into(), adult: true, ..CatalogQuery::default() };
        let v = catalog_variables("cyberpunk2077", &all, 0);
        assert_eq!(v["filter"].as_object().unwrap().keys().collect::<Vec<_>>(), ["gameDomainName"]);
        assert_eq!(v["sort"], serde_json::json!([{ "endorsements": { "direction": "DESC" } }]));
    }

    #[test]
    fn catalog_query_narrows_by_category_tags_period_and_ai_content() {
        let now = 1_800_000_000;
        let query = CatalogQuery {
            category: Some("Vehicles".into()),
            tags: vec!["Quality of Life".into()],
            period: Some(CatalogPeriod::Week),
            hide_ai: true,
            hide_translations: true,
            author: Some("  yamashi ".into()),
            ..CatalogQuery::default()
        };
        let v = catalog_variables("cyberpunk2077", &query, now);
        assert_eq!(v["filter"]["categoryName"], serde_json::json!([{ "value": "Vehicles", "op": "EQUALS" }]));
        assert_eq!(v["filter"]["uploader"], serde_json::json!([{ "value": "yamashi", "op": "EQUALS" }]));
        assert_eq!(
            v["filter"]["tag"],
            serde_json::json!([
                { "value": "Quality of Life", "op": "EQUALS" },
                { "value": "AI-Generated Content", "op": "NOT_EQUALS" },
                { "value": "AI Media", "op": "NOT_EQUALS" },
                { "value": "AI Assisted", "op": "NOT_EQUALS" },
                { "value": "Translation", "op": "NOT_EQUALS" },
            ])
        );
        assert_eq!(v["filter"]["createdAt"], serde_json::json!([{ "value": (now - 7 * 86_400).to_string(), "op": "GTE" }]));
        assert!(v["filter"].get("updatedAt").is_none(), "{v}");

        let updated = CatalogQuery { sort: CatalogSort::Updated, period: Some(CatalogPeriod::Day), ..CatalogQuery::default() };
        let v = catalog_variables("cyberpunk2077", &updated, now);
        assert_eq!(v["filter"]["updatedAt"], serde_json::json!([{ "value": (now - 86_400).to_string(), "op": "GTE" }]));
        assert!(v["filter"].get("createdAt").is_none() && v["filter"].get("tag").is_none(), "{v}");
    }

    #[test]
    fn reads_catalog_facets_most_used_first() {
        let v = serde_json::json!({ "data": { "mods": { "facetsData": {
            "categoryName": { "Audio": 10, "Gameplay": 50, "Odd": "x" },
            "tag": { "Rare": 1, "Common": 3 },
        } } } });
        let facets = catalog_facets(&v);
        let names = |list: &[Facet]| list.iter().map(|f| (f.name.clone(), f.count)).collect::<Vec<_>>();
        assert_eq!(names(&facets.categories), [("Gameplay".into(), 50), ("Audio".into(), 10)]);
        assert_eq!(names(&facets.tags), [("Common".into(), 3), ("Rare".into(), 1)]);
    }

    #[test]
    fn reads_catalog_page() {
        let v = serde_json::json!({ "data": { "mods": { "totalCount": 362, "nodes": [
            { "modId": 210, "name": "Better &amp; Faster", "summary": "A .ini &#92; file", "version": "v1.2", "category": "Gameplay",
              "downloads": 2106387, "endorsements": 45136, "createdAt": "2023-05-10T10:00:00Z", "updatedAt": "2024-09-21T18:23:42Z", "adultContent": false,
              "thumbnailUrl": "https://staticdelivery.nexusmods.com/t.jpeg", "thumbnailLargeUrl": "https://staticdelivery.nexusmods.com/tl.jpeg",
              "pictureUrl": "https://staticdelivery.nexusmods.com/p.jpeg",
              "uploader": { "name": "CalinZ2" } },
            { "modId": 5, "name": "Bare", "thumbnailUrl": "javascript:alert(1)", "pictureUrl": null, "uploader": null },
            { "name": "No id" },
        ] } } });
        let page = catalog_page(&v, "cyberpunk2077");
        assert_eq!((page.game.as_str(), page.total), ("cyberpunk2077", 362));
        assert_eq!(page.mods.len(), 2);
        let m = &page.mods[0];
        assert_eq!((m.mod_id, m.name.as_str(), m.summary.as_str()), (210, "Better & Faster", "A .ini \\ file"));
        assert_eq!((m.category.as_deref(), m.created_at.as_str()), (Some("Gameplay"), "2023-05-10T10:00:00Z"));
        assert_eq!((m.version.as_deref(), m.author.as_str(), m.downloads, m.endorsements), (Some("v1.2"), "CalinZ2", 2106387, 45136));
        assert_eq!(m.thumbnail.as_deref(), Some("https://staticdelivery.nexusmods.com/tl.jpeg"));
        assert_eq!(m.page_url, "https://www.nexusmods.com/cyberpunk2077/mods/210");
        assert_eq!(m.files_url, "https://www.nexusmods.com/cyberpunk2077/mods/210?tab=files");
        assert_eq!((page.mods[1].thumbnail.as_deref(), page.mods[1].version.as_deref()), (None, None));
    }

    #[test]
    fn description_keeps_bbcode_with_plain_line_breaks() {
        let bbcode = "[b]non intrusive[/b] &amp; safe.\r\n<br />\n<br />[list][*]one<br>[*]two[/list]\n<br />\n<br />\n<br />\n<br />[url=https://x/?a=1&amp;b=2]link[/url]  ";
        assert_eq!(description_text(bbcode), "[b]non intrusive[/b] & safe.\n\n[list][*]one\n[*]two[/list]\n\n[url=https://x/?a=1&b=2]link[/url]");
    }

    #[test]
    fn reads_mod_details_with_requirements_and_catalog_info() {
        let v = serde_json::json!({ "data": { "legacyModsByDomain": { "nodes": [{
            "modId": 107,
            "gameId": 3333,
            "name": "Cyber Engine Tweaks",
            "summary": "Scripting &amp; tweaks",
            "version": "1.35.0",
            "downloads": 5000000,
            "endorsements": 120000,
            "updatedAt": "2026-01-10T12:00:00Z",
            "adultContent": false,
            "thumbnailUrl": "https://staticdelivery.nexusmods.com/t.jpg",
            "pictureUrl": "https://staticdelivery.nexusmods.com/p.jpg",
            "uploader": { "name": "yamashi" },
            "description": "[b]CET[/b]<br />Line two",
            "modRequirements": { "nexusRequirements": { "nodes": [
                { "modId": "2380", "gameId": "3333", "modName": "RED4ext", "notes": "Required", "url": "", "externalRequirement": false }
            ] } }
        }] } } });
        let details = parse_mod_details(&v, "cyberpunk2077");
        assert_eq!(details.game_id, Some(3333));
        assert_eq!(details.description, "[b]CET[/b]\nLine two");
        assert_eq!(details.requirements.len(), 1);
        assert_eq!(details.requirements[0].mod_id, Some(2380));
        let info = details.mod_info.unwrap();
        assert_eq!((info.mod_id, info.name.as_str(), info.author.as_str()), (107, "Cyber Engine Tweaks", "yamashi"));
    }

    #[test]
    fn reads_cards_of_several_mods_and_skips_broken_nodes() {
        let v = serde_json::json!({ "data": { "legacyModsByDomain": { "nodes": [
            { "modId": 107, "name": "CET", "summary": "Scripting &amp; tweaks", "thumbnailUrl": "https://staticdelivery.nexusmods.com/t.jpg" },
            null,
            { "modId": 5, "name": "Bare", "summary": "", "thumbnailUrl": "javascript:alert(1)" },
        ] } } });
        let cards = parse_mod_cards(&v, "cyberpunk2077");
        assert_eq!(cards.iter().map(|c| c.mod_id).collect::<Vec<_>>(), [107, 5]);
        assert_eq!(cards[0].summary, "Scripting & tweaks");
        assert_eq!(cards[0].thumbnail.as_deref(), Some("https://staticdelivery.nexusmods.com/t.jpg"));
        assert_eq!(cards[1].thumbnail, None);
    }

    #[test]
    fn reads_graphql_mod_files_and_filters_old_versions() {
        let v = serde_json::json!({ "data": { "modFiles": [
            { "fileId": 10, "name": "Old Build", "version": "1.0", "category": "OLD_VERSION", "uri": "old.zip", "size": 50, "sizeInBytes": "51200", "date": 100 },
            { "fileId": 20, "name": "Optional Patch", "version": "1.2", "category": "OPTIONAL", "uri": "patch.zip", "size": 100, "sizeInBytes": 102400, "date": 300 },
            { "fileId": 30, "name": "Main Archive", "version": "1.2", "category": "MAIN", "uri": "main.zip", "size": 2048, "sizeInBytes": "2147483648", "date": 200 }
        ] } });
        let files = parse_graphql_files(&v).downloadable();
        assert_eq!(files.iter().map(|f| f.file_id).collect::<Vec<_>>(), [30, 20]);
        assert_eq!(files[0].file_name, "main.zip");
        assert_eq!(files[0].size_in_bytes, Some(2_147_483_648));
        assert_eq!(files[1].size_in_bytes, Some(102_400));
    }

    #[test]
    fn collection_query_filters_by_game_text_and_adult_content() {
        let query = CollectionQuery { text: " night city ".into(), sort: CollectionSort::Updated, offset: 30, ..CollectionQuery::default() };
        let v = collection_variables("cyberpunk2077", &query);
        assert_eq!(v["filter"]["gameDomain"], serde_json::json!([{ "value": "cyberpunk2077", "op": "EQUALS" }]));
        assert_eq!(v["filter"]["generalSearch"], serde_json::json!([{ "value": "night city", "op": "WILDCARD" }]));
        assert_eq!(v["filter"]["adultContent"], serde_json::json!([{ "value": false, "op": "EQUALS" }]));
        assert_eq!(v["sort"], serde_json::json!([{ "updatedAt": { "direction": "DESC" } }]));
        assert_eq!((v["offset"].as_u64(), v["count"].as_u64()), (Some(30), Some(30)));

        let all = CollectionQuery { adult: true, ..CollectionQuery::default() };
        let v = collection_variables("cyberpunk2077", &all);
        assert_eq!(v["filter"].as_object().unwrap().keys().collect::<Vec<_>>(), ["gameDomain"]);
        assert_eq!(v["sort"], serde_json::json!([{ "downloads": { "direction": "DESC" } }]));
    }

    #[test]
    fn reads_a_page_of_collections() {
        let v = serde_json::json!({ "data": { "collectionsV2": { "totalCount": 1472, "nodes": [
            { "slug": "rcuccp", "name": "NCR - CORE 2.5", "summary": "300+ Mods &amp; more", "endorsements": 4012, "totalDownloads": 644282,
              "updatedAt": "2026-12-15T06:05:38Z", "adultContent": false, "user": { "name": "rVeinz" }, "category": { "name": "Total Overhaul" },
              "latestPublishedRevision": { "revisionNumber": 196, "modCount": 445, "totalSize": "655974422", "adultContent": true,
                                           "gameVersions": [{ "reference": "2.5.0.0" }] },
              "tileImage": { "url": "https://media.nexusmods.com/f/a/full.webp", "thumbnailUrl": "https://media.nexusmods.com/f/a/t/med/full.webp" } },
            { "slug": "empty", "name": "Draft", "user": { "name": "x" }, "latestPublishedRevision": null, "tileImage": null },
            { "name": "No slug" }
        ] } } });
        let page = collections_page(&v, "cyberpunk2077");
        assert_eq!(page.total, 1472);
        assert_eq!(page.builds.len(), 2);
        let ncr = &page.builds[0];
        assert_eq!((ncr.id.as_str(), ncr.name.as_str(), ncr.author.as_str()), ("rcuccp", "NCR - CORE 2.5", "rVeinz"));
        assert_eq!(ncr.summary, "300+ Mods & more");
        assert_eq!(ncr.url, "https://www.nexusmods.com/games/cyberpunk2077/collections/rcuccp");
        assert_eq!(ncr.image.as_deref(), Some("https://media.nexusmods.com/f/a/t/med/full.webp"));
        assert_eq!((ncr.version.as_deref(), ncr.game_version.as_deref()), (Some("196"), Some("2.5.0.0")));
        assert_eq!((ncr.mods, ncr.size), (Some(445), Some(655_974_422)));
        assert_eq!((ncr.endorsements, ncr.downloads), (Some(4012), Some(644_282)));
        assert_eq!(ncr.tags, ["Total Overhaul"]);
        assert!(ncr.adult);
        let draft = &page.builds[1];
        assert_eq!((draft.mods, draft.size, draft.image.as_ref()), (None, None, None));
    }
}
