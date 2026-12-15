use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use lyno_core::backup::BackupScope;
use lyno_core::games::Game;


/// A portable MO2 instance the launcher knows.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InstanceEntry {
    pub name: String,
    pub dir: PathBuf,
    /// Id of the game the instance's MO2 manages; launchers before 1.3 knew only Cyberpunk.
    #[serde(default = "legacy_game")]
    pub game: String,
    /// The release `manifest.json` of the build installed and updated here. None: the player's own MO2,
    /// the launcher never installs a build over it.
    #[serde(default)]
    pub modpack: Option<String>,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum AutoInstallMode {
    #[default]
    Off,
    NewOnly,
    ReplaceUpdates,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupSettings {
    #[serde(default = "default_auto_backup")]
    pub auto_before_update: bool,
    #[serde(default = "default_auto_scope")]
    pub auto_scope: BackupScope,
    #[serde(default = "default_auto_keep")]
    pub auto_keep: u32,
}

fn default_auto_backup() -> bool {
    true
}

fn default_auto_scope() -> BackupScope {
    BackupScope::Full
}

fn default_auto_keep() -> u32 {
    3
}

impl Default for BackupSettings {
    fn default() -> Self {
        Self {
            auto_before_update: default_auto_backup(),
            auto_scope: default_auto_scope(),
            auto_keep: default_auto_keep(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Settings {
    /// The game the launcher shows, by id.
    #[serde(default = "legacy_game")]
    pub active_game: String,
    /// The instance the launcher works with, one of `instances` of the active game; none of
    /// them until the player sets one up.
    pub instance_dir: PathBuf,
    #[serde(default)]
    pub instances: Vec<InstanceEntry>,
    #[serde(default)]
    pub games: Vec<String>,
    /// Each game's folder, by id; detected automatically when missing.
    #[serde(default)]
    pub game_dirs: BTreeMap<String, PathBuf>,
    /// Follow the beta channel: builds arrive here before they are released to everyone.
    #[serde(default)]
    pub beta: bool,
    /// The build author releases from this instance (see `lyno_core::author`):
    /// differences from the published build are their next release, so updates
    /// and repairs, which would undo them, are off.
    #[serde(default)]
    pub author_mode: bool,
    /// GitHub repository the author publishes a game's modpack to, by game id, when not the one its manifest is in.
    #[serde(default)]
    pub author_repos: BTreeMap<String, String>,
    /// Where builds are packed; `None`: `release-out` in the launcher's data
    /// folder, next to the default instance rather than inside it.
    #[serde(default)]
    pub author_out_dir: Option<PathBuf>,
    /// How often the launcher looks for new versions of the build, itself and
    /// Nexus mods while it runs; 0: only when asked.
    #[serde(default = "default_update_check_hours")]
    pub update_check_hours: u32,
    #[serde(default)]
    pub auto_install: BTreeMap<String, AutoInstallMode>,
    #[serde(default)]
    pub backup: BTreeMap<String, BackupSettings>,
    #[serde(default)]
    pub library_urls: Vec<String>,
}

/// The only game of launchers before 1.3.
const LEGACY_GAME: &str = "cyberpunk2077";

fn legacy_game() -> String {
    LEGACY_GAME.into()
}

const FORMER_MANIFEST: &str = "https://raw.githubusercontent.com/ItsLyno/LYNO-HARDWIRED/main/build/manifest.json";
const FORMER_REPO: &str = "ItsLyno/LYNO-HARDWIRED";

pub fn github_manifest_url(repo: &str) -> String {
    format!("https://raw.githubusercontent.com/{repo}/main/{}", lyno_core::release::PUBLISHED_MANIFEST)
}

/// Where a game's modpack is installed by default; Cyberpunk's where launchers before 0.8 had it.
pub fn build_dir(data_dir: &Path, game: &str) -> PathBuf {
    match game {
        LEGACY_GAME => data_dir.join("instance"),
        _ => data_dir.join("games").join(game).join("modpack"),
    }
}

/// Where an official portable MO2 for `game` is installed by default.
pub fn mo2_dir(data_dir: &Path, game: &str) -> PathBuf {
    data_dir.join("games").join(game).join("mo2")
}

pub fn backups_dir(data_dir: &Path, game: &str) -> PathBuf {
    data_dir.join("backups").join(game)
}

/// Normalizes an optional user-picked install folder, falling back to the default when empty.
pub fn resolve_install_dir(custom: Option<PathBuf>, fallback: PathBuf) -> Result<PathBuf, String> {
    let Some(dir) = custom else {
        return Ok(fallback);
    };
    let trimmed = dir.to_string_lossy().trim().to_owned();
    if trimmed.is_empty() {
        return Ok(fallback);
    }
    let path = PathBuf::from(trimmed);
    if !path.is_absolute() {
        return Err("Укажите полный путь к папке установки".into());
    }
    Ok(path)
}

fn is_built_in(game: &Game, manifest: &str) -> bool {
    game.modpack.as_ref().is_some_and(|m| m.manifest == manifest)
}

fn repo_of(manifest: &str) -> Option<String> {
    let mut parts = manifest.strip_prefix("https://raw.githubusercontent.com/")?.split('/');
    Some(format!("{}/{}", parts.next()?, parts.next()?))
}

/// The modpack URLs launchers before 2.8 kept per game, dropping the repository's former name.
fn chosen_modpacks(value: &serde_json::Value) -> BTreeMap<String, String> {
    let mut chosen: BTreeMap<String, String> =
        value.get("manifestUrls").and_then(|m| serde_json::from_value(m.clone()).ok()).unwrap_or_default();
    if let Some(url) = value.get("manifestUrl").and_then(|u| u.as_str()) {
        chosen.entry(LEGACY_GAME.into()).or_insert_with(|| url.to_owned());
    }
    chosen.retain(|_, url| url != FORMER_MANIFEST);
    chosen
}

fn default_update_check_hours() -> u32 {
    6
}

impl Settings {
    fn defaults(data_dir: &Path) -> Self {
        Self {
            active_game: legacy_game(),
            instance_dir: build_dir(data_dir, LEGACY_GAME),
            instances: Vec::new(),
            games: Vec::new(),
            game_dirs: BTreeMap::new(),
            beta: false,
            author_mode: false,
            author_repos: BTreeMap::new(),
            author_out_dir: None,
            update_check_hours: default_update_check_hours(),
            auto_install: BTreeMap::new(),
            backup: BTreeMap::new(),
            library_urls: Vec::new(),
        }
    }

    pub fn load_or_default(path: &Path, data_dir: &Path, built_in: impl Fn(&str) -> Option<String>) -> Self {
        std::fs::read_to_string(path).ok().and_then(|text| Self::parse(&text, built_in)).unwrap_or_else(|| Self::defaults(data_dir))
    }

    /// `built_in`: the manifest of a game's own modpack, by game id.
    fn parse(text: &str, built_in: impl Fn(&str) -> Option<String>) -> Option<Self> {
        let mut value: serde_json::Value = serde_json::from_str(text).ok()?;
        // Launchers before 1.3 had one game folder, Cyberpunk's.
        let legacy_dir = value.get("gameDir").and_then(|d| d.as_str()).map(PathBuf::from);
        let legacy_repo = value.get("authorRepo").and_then(|d| d.as_str()).map(str::to_owned);
        let listed = value.get("games").is_some();
        let chosen = chosen_modpacks(&value);
        let modpack = |game: &str| chosen.get(game).cloned().or_else(|| built_in(game));
        // Launchers before 2.8 had one build per game, flagged `build`, following the game's modpack.
        for entry in value.get_mut("instances").and_then(|i| i.as_array_mut()).into_iter().flatten() {
            let Some(entry) = entry.as_object_mut() else { continue };
            if entry.get("build").and_then(|b| b.as_bool()) == Some(true) && !entry.contains_key("modpack") {
                let game = entry.get("game").and_then(|g| g.as_str()).unwrap_or(LEGACY_GAME).to_owned();
                entry.insert("modpack".into(), serde_json::json!(modpack(&game)));
            }
        }
        let mut s: Self = serde_json::from_value(value).ok()?;
        if let Some(dir) = legacy_dir {
            s.game_dirs.entry(LEGACY_GAME.into()).or_insert(dir);
        }
        let cyberpunk = lyno_core::games::cyberpunk();
        if s.author_repos.get(LEGACY_GAME).is_some_and(|r| r.eq_ignore_ascii_case(FORMER_REPO)) {
            s.author_repos.remove(LEGACY_GAME);
        }
        if let Some(repo) = legacy_repo.filter(|r| !r.eq_ignore_ascii_case(FORMER_REPO) && s.author_repo(cyberpunk).as_ref() != Some(r)) {
            s.author_repos.entry(LEGACY_GAME.into()).or_insert(repo);
        }
        // Launchers before 0.8 knew only the build's instance.
        if s.instances.is_empty() {
            let name = cyberpunk.modpack.as_ref().map_or_else(|| cyberpunk.name.clone(), |m| m.name.clone());
            s.instances.push(InstanceEntry { name, dir: s.instance_dir.clone(), game: legacy_game(), modpack: modpack(LEGACY_GAME) });
        }
        if !listed {
            for game in s.instances.iter().map(|i| i.game.clone()).chain([s.active_game.clone()]).collect::<Vec<_>>() {
                s.add_game(&game);
            }
        }
        Some(s)
    }

    /// The active game's folder.
    pub fn game_dir(&self) -> Option<&Path> {
        self.game_dirs.get(&self.active_game).map(PathBuf::as_path)
    }

    pub fn auto_install(&self) -> AutoInstallMode {
        self.auto_install.get(&self.active_game).copied().unwrap_or_default()
    }

    pub fn backup_settings(&self) -> BackupSettings {
        self.backup.get(&self.active_game).cloned().unwrap_or_default()
    }

    /// Fills in the active game's folder when there is none and the game is installed.
    pub fn detect_game_dir(&mut self, game: &lyno_core::games::Game) {
        if self.game_dir().is_none() {
            if let Some(found) = game.detect.detect().into_iter().next() {
                self.game_dirs.insert(game.id.clone(), found.path);
            }
        }
    }

    /// Shows `game`: its first instance becomes the active one, or none when it has none yet.
    pub fn select_game(&mut self, game: &str) {
        self.add_game(game);
        self.active_game = game.to_owned();
        self.instance_dir = self.instances.iter().find(|i| i.game == game).map(|i| i.dir.clone()).unwrap_or_default();
    }

    pub fn forget_instance(&mut self, dir: &Path) {
        self.instances.retain(|i| i.dir != dir);
        if self.instance_dir == dir {
            self.select_game(&self.active_game.clone());
        }
    }

    fn add_game(&mut self, game: &str) {
        if !self.games.iter().any(|g| g == game) {
            self.games.push(game.to_owned());
        }
    }

    pub fn after_removing(&self, game: &str) -> Result<String, String> {
        if game != self.active_game {
            return Ok(self.active_game.clone());
        }
        self.games.iter().find(|g| *g != game).cloned().ok_or_else(|| "Это единственная игра: сначала добавьте другую".into())
    }

    /// The instance of `game` that installs the build of `manifest`.
    pub fn modpack_instance(&self, game: &str, manifest: &str) -> Option<&InstanceEntry> {
        self.instances.iter().find(|i| i.game == game && i.modpack.as_deref() == Some(manifest))
    }

    /// Where a new build of `game` goes: its own modpack where it always has, others into a folder of their name.
    pub fn new_build_dir(&self, data_dir: &Path, game: &Game, manifest: &str, name: &str) -> PathBuf {
        if is_built_in(game, manifest) {
            return build_dir(data_dir, &game.id);
        }
        let slug = name.split(|c: char| !c.is_alphanumeric()).filter(|w| !w.is_empty()).collect::<Vec<_>>().join("-").to_lowercase();
        let base = data_dir.join("games").join(&game.id).join("builds").join(if slug.is_empty() { "build".into() } else { slug });
        let taken = |dir: &Path| self.instances.iter().any(|i| i.dir == dir);
        (1..)
            .map(|n| if n == 1 { base.clone() } else { PathBuf::from(format!("{}-{n}", base.display())) })
            .find(|dir| !taken(dir))
            .expect("some suffix is free")
    }

    /// The `owner/repo` the author publishes `game`'s modpack to: set by hand, else the one its manifest is in.
    pub fn author_repo(&self, game: &Game) -> Option<String> {
        self.author_repos.get(&game.id).cloned().or_else(|| self.default_repo(game))
    }

    fn default_repo(&self, game: &Game) -> Option<String> {
        let shown = self.active().filter(|i| i.game == game.id).and_then(|i| i.modpack.clone());
        repo_of(&shown.or_else(|| game.modpack.as_ref().map(|m| m.manifest.clone()))?)
    }

    pub fn set_author_repo(&mut self, game: &Game, repo: Option<&str>) {
        let matches_default = repo.is_some_and(|r| self.default_repo(game).is_some_and(|d| d.eq_ignore_ascii_case(r)));
        match repo {
            Some(r) if !matches_default => {
                self.author_repos.insert(game.id.clone(), r.to_owned());
            }
            _ => {
                self.author_repos.remove(&game.id);
            }
        }
    }

    /// The active build's manifest. The author's repository replaces the game's own modpack only: the author
    /// releases it from there, a build of someone else's keeps its channel.
    fn active_manifest_url(&self, game: &Game) -> Option<String> {
        let url = self.active().filter(|i| i.game == game.id)?.modpack.clone()?;
        match self.author_repos.get(&game.id) {
            Some(repo) if self.author_mode && is_built_in(game, &url) => Some(github_manifest_url(repo)),
            _ => Some(url),
        }
    }

    /// Manifest of the channel the player follows: `manifest-beta.json` next to `manifest.json`.
    /// The author follows beta, where their releases land first.
    pub fn channel_url(&self, game: &Game) -> Option<String> {
        let url = self.active_manifest_url(game)?;
        Some(match url.strip_suffix("manifest.json") {
            Some(dir) if self.beta || self.author_mode => format!("{dir}manifest-beta.json"),
            _ => url,
        })
    }

    /// `channel_url`, then the release manifest: before the first beta there is no `manifest-beta.json`,
    /// and the release build is what is published then. Empty for a game without a modpack.
    pub fn channel_urls(&self, game: &Game) -> Vec<String> {
        let (Some(channel), Some(release)) = (self.channel_url(game), self.active_manifest_url(game)) else { return Vec::new() };
        if channel == release {
            vec![channel]
        } else {
            vec![channel, release]
        }
    }

    /// The active instance is the build's.
    pub fn build(&self) -> bool {
        self.active().is_some_and(|i| i.modpack.is_some())
    }

    pub fn active(&self) -> Option<&InstanceEntry> {
        self.instances.iter().find(|i| i.dir == self.instance_dir)
    }

    pub fn save(&self, path: &Path) -> std::io::Result<()> {
        if let Some(dir) = path.parent() {
            std::fs::create_dir_all(dir)?;
        }
        std::fs::write(path, serde_json::to_string_pretty(self).expect("settings serialize"))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const LYNO: &str = "https://raw.githubusercontent.com/ItsLyno/Tessera/main/build/manifest.json";

    const FARM: &str = "https://raw.githubusercontent.com/Me/Farm/main/build/manifest.json";

    fn cyberpunk() -> &'static Game {
        lyno_core::games::cyberpunk()
    }

    fn parse(text: &str) -> Option<Settings> {
        Settings::parse(text, |id| lyno_core::games::built_in_game(id)?.modpack.as_ref().map(|m| m.manifest.clone()))
    }

    fn entry(dir: &str, game: &str, modpack: Option<&str>) -> InstanceEntry {
        InstanceEntry { name: dir.into(), dir: dir.into(), game: game.into(), modpack: modpack.map(str::to_owned) }
    }

    fn with_build(manifest: &str) -> Settings {
        let mut s = Settings::defaults(Path::new("data"));
        s.instances.push(entry("cp", "cyberpunk2077", Some(manifest)));
        s.instance_dir = "cp".into();
        s
    }

    #[test]
    fn beta_reads_the_beta_manifest_next_to_the_release_one() {
        let mut s = with_build(LYNO);
        let cp = cyberpunk();
        assert_eq!(s.channel_url(cp).as_deref(), Some(LYNO));
        s.beta = true;
        let beta = LYNO.replace("manifest.json", "manifest-beta.json");
        assert_eq!(s.channel_url(cp), Some(beta.clone()));
        s.beta = false;
        s.author_mode = true;
        assert_eq!(s.channel_url(cp), Some(beta.clone()));
        s.beta = true;
        s.instances[0].modpack = Some("http://localhost/custom".into());
        assert_eq!(s.channel_url(cp).as_deref(), Some("http://localhost/custom"), "a custom URL has no channels");
        assert_eq!(s.channel_urls(cp), ["http://localhost/custom"]);
        s.instances[0].modpack = Some(LYNO.into());
        assert_eq!(s.channel_urls(cp), [beta, LYNO.to_owned()], "beta falls back to the release manifest");
        s.author_mode = false;
        s.beta = false;
        assert_eq!(s.channel_urls(cp), [LYNO]);
    }

    #[test]
    fn the_channel_is_the_active_builds() {
        let mut s = with_build(LYNO);
        s.instances.push(entry("farm", "cyberpunk2077", Some(FARM)));
        s.instances.push(entry("own", "cyberpunk2077", None));
        assert_eq!(s.channel_urls(cyberpunk()), [LYNO]);
        s.instance_dir = "farm".into();
        assert!(s.build());
        assert_eq!(s.channel_urls(cyberpunk()), [FARM]);
        s.instance_dir = "own".into();
        assert!(!s.build());
        assert!(s.channel_urls(cyberpunk()).is_empty(), "the player's own MO2 follows no build");
    }

    #[test]
    fn the_author_publishes_to_the_repository_of_the_active_build() {
        let mut s = Settings::defaults(Path::new("data"));
        let stardew = lyno_core::games::built_in_game("stardewvalley").unwrap();
        assert_eq!(s.author_repo(cyberpunk()).as_deref(), Some("ItsLyno/Tessera"), "the game's own modpack");
        assert_eq!(s.author_repo(stardew), None);
        s.instances.push(entry("farm", "stardewvalley", Some(FARM)));
        s.select_game("stardewvalley");
        assert_eq!(s.author_repo(stardew).as_deref(), Some("Me/Farm"));
        s.author_repos.insert("stardewvalley".into(), "Me/Other".into());
        assert_eq!(s.author_repo(stardew).as_deref(), Some("Me/Other"));
        let old = r#"{"instanceDir":"C:/L/instance","authorRepo":"Me/Fork"}"#;
        assert_eq!(parse(old).unwrap().author_repo(cyberpunk()).as_deref(), Some("Me/Fork"));
        let default = r#"{"instanceDir":"C:/L/instance","authorRepo":"ItsLyno/Tessera"}"#;
        assert!(parse(default).unwrap().author_repos.is_empty());

        let legacy_repo = r#"{"instanceDir":"C:/L/instance","authorRepo":"ItsLyno/LYNO-HARDWIRED","manifestUrl":"https://raw.githubusercontent.com/ItsLyno/LYNO-HARDWIRED/main/build/manifest.json"}"#;
        let parsed = parse(legacy_repo).unwrap();
        assert!(parsed.author_repos.is_empty());
        assert_eq!(parsed.author_repo(cyberpunk()).as_deref(), Some("ItsLyno/Tessera"));
        assert_eq!(parsed.channel_url(cyberpunk()).as_deref(), Some(LYNO));

        let per_game_former = r#"{"instanceDir":"C:/L/instance","authorRepos":{"cyberpunk2077":"itslyno/lyno-hardwired"},"manifestUrls":{"cyberpunk2077":"https://raw.githubusercontent.com/ItsLyno/LYNO-HARDWIRED/main/build/manifest.json"}}"#;
        let parsed = parse(per_game_former).unwrap();
        assert!(parsed.author_repos.is_empty());
        assert_eq!(parsed.author_repo(cyberpunk()).as_deref(), Some("ItsLyno/Tessera"));
        assert_eq!(parsed.channel_url(cyberpunk()).as_deref(), Some(LYNO));
    }

    #[test]
    fn author_mode_channel_follows_custom_author_repo_for_the_games_own_modpack_only() {
        let mut s = with_build(LYNO);
        let cp = cyberpunk();
        s.author_mode = true;
        s.set_author_repo(cp, Some("alice/my-cp-pack"));
        assert_eq!(s.author_repos.get("cyberpunk2077").map(String::as_str), Some("alice/my-cp-pack"));
        assert_eq!(
            s.channel_urls(cp),
            [
                "https://raw.githubusercontent.com/alice/my-cp-pack/main/build/manifest-beta.json",
                "https://raw.githubusercontent.com/alice/my-cp-pack/main/build/manifest.json",
            ]
        );
        s.author_mode = false;
        assert_eq!(s.channel_url(cp).as_deref(), Some(LYNO));

        s.author_mode = true;
        s.instances[0].modpack = Some(FARM.into());
        assert_eq!(s.channel_urls(cp), [FARM.replace("manifest.json", "manifest-beta.json"), FARM.into()], "someone else's build");
        s.instances[0].modpack = Some(LYNO.into());
        s.set_author_repo(cp, Some("itslyno/tessera"));
        assert!(!s.author_repos.contains_key("cyberpunk2077"));
    }

    #[test]
    fn resolve_install_dir_handles_default_absolute_and_relative() {
        let fallback = PathBuf::from("/fallback/instance");
        assert_eq!(resolve_install_dir(None, fallback.clone()).unwrap(), fallback);
        assert_eq!(resolve_install_dir(Some(PathBuf::from("   ")), fallback.clone()).unwrap(), fallback);
        let abs = std::env::temp_dir().join("lyno-custom");
        assert_eq!(resolve_install_dir(Some(abs.clone()), fallback.clone()).unwrap(), abs);
        assert!(resolve_install_dir(Some(PathBuf::from("relative/path")), fallback).is_err());
    }

    #[test]
    fn a_game_has_a_folder_per_build() {
        let mut s = with_build(LYNO);
        let data = Path::new("d");
        assert_eq!(s.modpack_instance("cyberpunk2077", LYNO).unwrap().dir, Path::new("cp"));
        assert!(s.modpack_instance("cyberpunk2077", FARM).is_none());
        assert!(s.modpack_instance("stardewvalley", LYNO).is_none());
        assert_eq!(s.new_build_dir(data, cyberpunk(), LYNO, "LYNO//HARDWIRED"), Path::new("d/instance"), "where it always was");
        let farm = s.new_build_dir(data, cyberpunk(), FARM, "Chrome Nights: Ultra!");
        assert_eq!(farm, Path::new("d/games/cyberpunk2077/builds/chrome-nights-ultra"));
        s.instances.push(entry(farm.to_str().unwrap(), "cyberpunk2077", Some("https://x/other/manifest.json")));
        assert_eq!(s.new_build_dir(data, cyberpunk(), FARM, "Chrome Nights: Ultra!"), Path::new("d/games/cyberpunk2077/builds/chrome-nights-ultra-2"));
        assert_eq!(s.new_build_dir(data, cyberpunk(), FARM, "//"), Path::new("d/games/cyberpunk2077/builds/build"));
        assert_eq!(build_dir(data, "stardewvalley"), Path::new("d/games/stardewvalley/modpack"));
    }

    #[test]
    fn settings_of_a_one_game_launcher_belong_to_cyberpunk() {
        let old = r#"{"instanceDir":"C:/L/instance","instances":[{"name":"LYNO//HARDWIRED","dir":"C:/L/instance","build":true},
            {"name":"Mine","dir":"D:/MO2"}],"gameDir":"D:/Games/Cyberpunk 2077","manifestUrl":"http://x/manifest.json"}"#;
        let s = parse(old).unwrap();
        assert_eq!(s.active_game, "cyberpunk2077");
        assert_eq!(s.instances[0].modpack.as_deref(), Some("http://x/manifest.json"));
        assert_eq!(s.instances[1].modpack, None);
        let default_url = old.replace("http://x/manifest.json", LYNO);
        assert_eq!(parse(&default_url).unwrap().instances[0].modpack.as_deref(), Some(LYNO));
        assert!(s.instances.iter().all(|i| i.game == "cyberpunk2077"));
        assert_eq!(s.game_dir(), Some(Path::new("D:/Games/Cyberpunk 2077")));
        let saved = serde_json::to_value(&s).unwrap();
        assert!(saved.get("gameDir").is_none());
        let again = parse(&saved.to_string()).unwrap();
        assert_eq!(again.game_dir(), Some(Path::new("D:/Games/Cyberpunk 2077")));
        assert_eq!(again.instances[0].modpack.as_deref(), Some("http://x/manifest.json"));
    }

    #[test]
    fn a_build_flagged_by_an_older_launcher_follows_its_games_modpack() {
        let old = r#"{"instanceDir":"C:/cp","manifestUrls":{"stardewvalley":"https://x/farm/manifest.json"},"instances":[
            {"name":"a","dir":"C:/cp","game":"cyberpunk2077","build":true},{"name":"b","dir":"D:/sv","game":"stardewvalley","build":true},
            {"name":"c","dir":"E:/w3","game":"witcher3","build":true}]}"#;
        let s = parse(old).unwrap();
        let modpacks: Vec<_> = s.instances.iter().map(|i| i.modpack.as_deref()).collect();
        assert_eq!(modpacks, [Some(LYNO), Some("https://x/farm/manifest.json"), None], "a game without a modpack has no build to follow");
    }

    #[test]
    fn settings_from_before_instances_get_the_build_instance() {
        let s = parse(r#"{"instanceDir":"C:/L/instance"}"#).unwrap();
        assert_eq!(s.instances.len(), 1);
        assert_eq!(s.instances[0].name, "LYNO//HARDWIRED");
        assert!(s.build() && s.instances[0].game == "cyberpunk2077");
    }

    #[test]
    fn games_of_older_settings_are_those_with_an_instance_and_the_active_one() {
        let old = r#"{"activeGame":"witcher3","instanceDir":"C:/cp","instances":[{"name":"a","dir":"C:/cp","game":"cyberpunk2077"},
            {"name":"b","dir":"D:/sv","game":"stardewvalley"},{"name":"c","dir":"E:/cp","game":"cyberpunk2077"}]}"#;
        assert_eq!(parse(old).unwrap().games, ["cyberpunk2077", "stardewvalley", "witcher3"]);
        let saved = r#"{"instanceDir":"C:/cp","games":["stardewvalley"],"instances":[{"name":"a","dir":"C:/cp","game":"cyberpunk2077"}]}"#;
        assert_eq!(parse(saved).unwrap().games, ["stardewvalley"], "a saved list is the player's");
    }

    #[test]
    fn selecting_a_game_adds_it_and_removing_the_active_one_selects_the_next() {
        let mut s = Settings::defaults(Path::new("data"));
        assert!(s.games.is_empty());
        s.select_game("stardewvalley");
        s.select_game("cyberpunk2077");
        s.select_game("stardewvalley");
        assert_eq!(s.games, ["stardewvalley", "cyberpunk2077"]);
        assert_eq!(s.after_removing("cyberpunk2077").as_deref(), Ok("stardewvalley"), "another game stays shown");
        assert_eq!(s.after_removing("stardewvalley").as_deref(), Ok("cyberpunk2077"));
        s.games.retain(|g| g == "stardewvalley");
        assert!(s.after_removing("stardewvalley").is_err(), "the only game");
    }

    #[test]
    fn forgetting_the_active_instance_moves_to_the_next_of_its_game() {
        let mut s = Settings::defaults(Path::new("data"));
        let entry = |dir: &str, game: &str| entry(dir, game, None);
        s.instances = vec![entry("a", "stardewvalley"), entry("cp", "cyberpunk2077"), entry("b", "stardewvalley")];
        s.select_game("stardewvalley");
        s.forget_instance(Path::new("b"));
        assert_eq!(s.instance_dir, Path::new("a"), "another instance stays active");
        s.forget_instance(Path::new("a"));
        assert_eq!(s.instance_dir, Path::new(""), "none of the game's left");
        assert_eq!(s.instances.len(), 1);
    }

    #[test]
    fn selecting_a_game_picks_its_instance_or_none() {
        let mut s = Settings::defaults(Path::new("data"));
        let entry = |dir: &str, game: &str| entry(dir, game, None);
        s.instances = vec![entry("cp", "cyberpunk2077"), entry("w3", "witcher3")];
        s.game_dirs.insert("witcher3".into(), "W:/Witcher 3".into());
        s.select_game("witcher3");
        assert_eq!((s.active_game.as_str(), s.instance_dir.as_path()), ("witcher3", Path::new("w3")));
        assert_eq!(s.game_dir(), Some(Path::new("W:/Witcher 3")));
        s.select_game("bg3");
        assert!(s.active().is_none() && s.game_dir().is_none());
    }

    #[test]
    fn auto_install_defaults_off_and_is_stored_per_game() {
        let mut s = Settings::defaults(Path::new("data"));
        assert_eq!(s.auto_install(), AutoInstallMode::Off);
        s.auto_install.insert("cyberpunk2077".into(), AutoInstallMode::ReplaceUpdates);
        s.auto_install.insert("stardewvalley".into(), AutoInstallMode::NewOnly);
        assert_eq!(s.auto_install(), AutoInstallMode::ReplaceUpdates);
        s.select_game("stardewvalley");
        assert_eq!(s.auto_install(), AutoInstallMode::NewOnly);
        s.select_game("witcher3");
        assert_eq!(s.auto_install(), AutoInstallMode::Off);
        let saved = serde_json::to_string(&s).unwrap();
        let loaded = parse(&saved).unwrap();
        assert_eq!(loaded.auto_install.get("cyberpunk2077"), Some(&AutoInstallMode::ReplaceUpdates));
        assert_eq!(loaded.auto_install.get("stardewvalley"), Some(&AutoInstallMode::NewOnly));
    }

    #[test]
    fn backup_settings_default_and_persist_per_game() {
        let mut s = Settings::defaults(Path::new("data"));
        assert_eq!(
            s.backup_settings(),
            BackupSettings { auto_before_update: true, auto_scope: BackupScope::Full, auto_keep: 3 }
        );
        assert_eq!(backups_dir(Path::new("d"), "cyberpunk2077"), Path::new("d/backups/cyberpunk2077"));
        assert_eq!(backups_dir(Path::new("d"), "witcher3"), Path::new("d/backups/witcher3"));

        s.backup.insert(
            "cyberpunk2077".into(),
            BackupSettings { auto_before_update: false, auto_scope: BackupScope::UserAndConfig, auto_keep: 5 },
        );
        assert!(!s.backup_settings().auto_before_update);
        assert_eq!(s.backup_settings().auto_scope, BackupScope::UserAndConfig);
        assert_eq!(s.backup_settings().auto_keep, 5);

        s.select_game("witcher3");
        assert_eq!(s.backup_settings(), BackupSettings::default());

        let saved = serde_json::to_string(&s).unwrap();
        let loaded = parse(&saved).unwrap();
        assert_eq!(loaded.backup.get("cyberpunk2077").unwrap().auto_keep, 5);
    }
}
