mod glob;

use std::path::{Path, PathBuf};
use std::sync::OnceLock;

use serde::{Deserialize, Serialize};

pub use glob::Glob;

use crate::archive::Checker;
use crate::game::Detect;
use crate::mo2::GameSupport;
use crate::rules::Rules;

/// The `game.toml` format this launcher reads.
pub const API: u32 = 1;
const GAME_FILE: &str = "game.toml";

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Game {
    api: u32,
    pub id: String,
    pub name: String,
    /// The game's domain on Nexus Mods: what MO2 writes as `gameName` of a download.
    pub nexus: String,
    /// `#rrggbb`, lowercase: the launcher's accent while the game is active; none: the launcher's own.
    #[serde(default)]
    pub accent: Option<String>,
    pub detect: Detect,
    pub mo2: GameSupport,
    pub archive: Checker,
    pub rules: Rules,
    #[serde(default)]
    pub modpack: Option<Modpack>,
    #[serde(default)]
    pub requires: Vec<crate::requires::Require>,
    #[serde(default)]
    pub benchmark: Option<Benchmark>,
    /// The folder of `plugins/` the game came from; none for a built-in one.
    #[serde(skip)]
    pub plugin_dir: Option<PathBuf>,
    /// The `basic_games` plugin `mo2.basic_games` names.
    #[serde(skip)]
    pub basic_games_plugin: Option<&'static [u8]>,
    /// `cover.<ext>` next to `game.toml`, 3:4: (MIME type, bytes).
    #[serde(skip)]
    pub cover: Option<(&'static str, &'static [u8])>,
}

/// A modpack the launcher installs and updates for the game: `[modpack]` of `game.toml`.
#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Modpack {
    pub name: String,
    /// The release channel's `manifest.json`; the beta one is `manifest-beta.json` next to it.
    pub manifest: String,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Benchmark {
    pub results: String,
    pub summary: String,
    pub fps: String,
}

impl Benchmark {
    pub fn results_dir(&self, known: impl Fn(&str) -> Option<PathBuf>) -> Option<PathBuf> {
        crate::game::known_path(&self.results, known)
    }
}

const COVERS: &[(&str, &str)] = &[("cover.jpg", "image/jpeg"), ("cover.png", "image/png"), ("cover.webp", "image/webp")];

impl Game {
    pub fn parse(text: &str) -> Result<Self, String> {
        let mut game: Self = toml::from_str(text).map_err(|e| e.to_string())?;
        if game.api != API {
            return Err(format!("api = {}: this launcher reads api = {API}", game.api));
        }
        let valid_id = |c: char| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '_' || c == '-';
        if game.id.is_empty() || !game.id.chars().all(valid_id) {
            return Err(format!("id {:?}: only a-z, 0-9, _ and -", game.id));
        }
        if let Some(color) = &mut game.accent {
            let hex = color.strip_prefix('#').unwrap_or_default();
            if hex.len() != 6 || !hex.chars().all(|c| c.is_ascii_hexdigit()) {
                return Err(format!("accent {color:?}: a color as #rrggbb"));
            }
            color.make_ascii_lowercase();
        }
        Ok(game)
    }

    /// A game from its folder: `game.toml` and the files it names.
    fn load(dir: &Path) -> Result<Self, String> {
        let path = dir.join(GAME_FILE);
        let text = std::fs::read_to_string(&path).map_err(|e| e.to_string())?;
        let mut game = Self::parse(&text)?;
        if let Some(name) = &game.mo2.basic_games {
            if !crate::archive::is_safe(name) || name.contains('/') {
                return Err(format!("mo2.basic_games {name:?}: a file name next to game.toml"));
            }
            let bytes = std::fs::read(dir.join(name)).map_err(|e| format!("mo2.basic_games {name:?}: {e}"))?;
            game.basic_games_plugin = Some(Box::leak(bytes.into_boxed_slice()));
        }
        game.cover = COVERS.iter().find_map(|(file, mime)| Some((*mime, &*Box::leak(std::fs::read(dir.join(file)).ok()?.into_boxed_slice()))));
        Ok(game)
    }

    /// The cover as a `data:` URL for the UI.
    pub fn cover_url(&self) -> Option<String> {
        use base64::Engine;
        self.cover.map(|(mime, bytes)| format!("data:{mime};base64,{}", base64::engine::general_purpose::STANDARD.encode(bytes)))
    }
}

/// A built-in game's folder: `game.toml`, the `basic_games` plugin it names, its cover (Steam's library capsule).
struct BuiltIn {
    toml: &'static str,
    basic_games: Option<&'static [u8]>,
    cover: Option<&'static [u8]>,
}

const BUILT_IN: &[BuiltIn] = &[
    BuiltIn {
        toml: include_str!("../../games/cyberpunk2077/game.toml"),
        basic_games: Some(include_bytes!("../../games/cyberpunk2077/game_cyberpunk2077.py")),
        cover: Some(include_bytes!("../../games/cyberpunk2077/cover.jpg")),
    },
    BuiltIn {
        toml: include_str!("../../games/stardewvalley/game.toml"),
        basic_games: None,
        cover: Some(include_bytes!("../../games/stardewvalley/cover.jpg")),
    },
    BuiltIn {
        toml: include_str!("../../games/witcher3/game.toml"),
        basic_games: Some(include_bytes!("../../games/witcher3/game_witcher3.py")),
        cover: Some(include_bytes!("../../games/witcher3/cover.jpg")),
    },
    BuiltIn {
        toml: include_str!("../../games/noita/game.toml"),
        basic_games: Some(include_bytes!("../../games/noita/game_noita.py")),
        cover: None,
    },
];

pub fn built_in() -> &'static [Game] {
    static GAMES: OnceLock<Vec<Game>> = OnceLock::new();
    GAMES.get_or_init(|| {
        BUILT_IN
            .iter()
            .map(|b| {
                let mut game = Game::parse(b.toml).unwrap_or_else(|e| panic!("built-in game.toml: {e}"));
                game.basic_games_plugin = b.basic_games;
                game.cover = b.cover.map(|bytes| ("image/jpeg", bytes));
                game
            })
            .collect()
    })
}

pub fn built_in_game(id: &str) -> Option<&'static Game> {
    built_in().iter().find(|g| g.id == id)
}

/// The first game, with Rust extensions of its own: REDmod, CD Projekt's patch names, Coop.
pub const CYBERPUNK: &str = "cyberpunk2077";

pub fn cyberpunk() -> &'static Game {
    built_in_game(CYBERPUNK).expect("Cyberpunk is built in")
}

#[cfg(test)]
pub(crate) fn witcher3() -> &'static Game {
    built_in_game("witcher3").unwrap()
}

#[cfg(test)]
pub(crate) fn stardew() -> &'static Game {
    built_in_game("stardewvalley").unwrap()
}

/// A game folder of `plugins/` the launcher could not take.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PluginError {
    pub dir: PathBuf,
    pub message: String,
}

/// The games the launcher knows: built in, then one per folder of `plugins/`.
/// Games live as long as the process: a loaded plugin is never unloaded.
#[derive(Debug)]
pub struct Catalog {
    pub games: Vec<&'static Game>,
    pub errors: Vec<PluginError>,
}

impl Catalog {
    pub fn load(plugins: &Path) -> Self {
        let mut games: Vec<&'static Game> = built_in().iter().collect();
        let mut errors = Vec::new();
        let mut dirs: Vec<PathBuf> = std::fs::read_dir(plugins)
            .map(|entries| entries.flatten().map(|e| e.path()).filter(|p| p.is_dir()).collect())
            .unwrap_or_default();
        dirs.sort();
        for dir in dirs {
            let game = Game::load(&dir).and_then(|game| match games.iter().any(|g| g.id == game.id) {
                true => Err(format!("id {:?} is already taken", game.id)),
                false => Ok(game),
            });
            match game {
                Ok(game) => games.push(Box::leak(Box::new(Game { plugin_dir: Some(dir), ..game }))),
                Err(message) => errors.push(PluginError { dir, message }),
            }
        }
        Self { games, errors }
    }

    pub fn get(&self, id: &str) -> Option<&'static Game> {
        self.games.iter().copied().find(|g| g.id == id)
    }
}

/// Copies the game folder `source` into `plugins/<id>`; the launcher loads it on its next start.
pub fn install_plugin(plugins: &Path, source: &Path) -> Result<PathBuf, String> {
    let game = Game::load(source)?;
    if Catalog::load(plugins).get(&game.id).is_some() {
        return Err(format!("id {:?} is already taken", game.id));
    }
    let to = plugins.join(&game.id);
    let part = plugins.join(format!("{}.part", game.id));
    let _ = std::fs::remove_dir_all(&part);
    crate::profiles::copy_dir(source, &part).map_err(|e| e.to_string())?;
    std::fs::rename(&part, &to).map_err(|e| format!("{}: {e}", to.display()))?;
    Ok(to)
}

/// Deletes a plugin's folder; its game stays loaded until the launcher restarts.
pub fn remove_plugin(plugins: &Path, dir: &Path) -> Result<(), String> {
    if dir.parent() != Some(plugins) || dir.file_name().is_none() {
        return Err(format!("{}: not a folder of {}", dir.display(), plugins.display()));
    }
    std::fs::remove_dir_all(dir).map_err(|e| format!("{}: {e}", dir.display()))
}

#[cfg(test)]
mod tests {
    use super::*;

    const MINIMAL: &str = r#"api = 1
id = "witcher2"
name = "The Witcher 2"
nexus = "witcher2"
[detect]
exe = "bin/x64/witcher2.exe"
[mo2]
game_name = "The Witcher 2"
executable = "The Witcher 2"
[archive]
data_dirs = ["mods", "dlc", "bin"]
[rules]
runtime = []
settings = []
private_profile_files = []
"#;

    fn plugin(plugins: &Path, dir: &str, files: &[(&str, &str)]) {
        let dir = plugins.join(dir);
        std::fs::create_dir_all(&dir).unwrap();
        for (name, text) in files {
            std::fs::write(dir.join(name), text).unwrap();
        }
    }

    #[test]
    fn built_in_games_parse() {
        assert_eq!(cyberpunk().id, "cyberpunk2077");
        assert!(cyberpunk().basic_games_plugin.is_some());
        assert_eq!(stardew().mo2.executable, "SMAPI");
        assert!(stardew().basic_games_plugin.is_none());
        assert_eq!(witcher3().mo2.executable, "The Witcher 3: Wild Hunt");
        let plugin = std::str::from_utf8(witcher3().basic_games_plugin.unwrap()).unwrap();
        assert!(plugin.contains(&format!("GameName = \"{}\"", witcher3().mo2.game_name)), "MO2 knows the game by this name");
        assert!(plugin.contains("GameDataPath = \"%GAME_PATH%\""), "mods/, dlc/ and bin/ are all mod data");
        assert!(witcher3().cover.is_some());
    }

    #[test]
    fn a_game_may_have_a_modpack_to_follow() {
        let lyno = cyberpunk().modpack.as_ref().unwrap();
        assert_eq!(lyno.name, "LYNO//HARDWIRED");
        assert!(lyno.manifest.ends_with("/build/manifest.json"));
        assert!(stardew().modpack.is_none());
        let text = format!("{MINIMAL}[modpack]\nname = \"W\"\nmanifest = \"https://x/manifest.json\"\n");
        assert_eq!(Game::parse(&text).unwrap().modpack.unwrap().manifest, "https://x/manifest.json");
    }

    #[test]
    fn plugins_install_from_a_folder_and_remove() {
        let dir = tempfile::tempdir().unwrap();
        let plugins = dir.path().join("plugins");
        plugin(dir.path(), "Witcher Plugin v1", &[("game.toml", MINIMAL), ("cover.png", "png")]);
        let source = dir.path().join("Witcher Plugin v1");
        let installed = install_plugin(&plugins, &source).unwrap();
        assert_eq!(installed, plugins.join("witcher2"));
        assert!(installed.join("cover.png").is_file());
        let c = Catalog::load(&plugins);
        assert_eq!(c.get("witcher2").unwrap().plugin_dir.as_deref(), Some(installed.as_path()));
        assert_eq!(cyberpunk().plugin_dir, None);

        assert!(install_plugin(&plugins, &source).unwrap_err().contains("witcher2"), "taken by the installed one");
        plugin(dir.path(), "twin", &[("game.toml", &MINIMAL.replace("id = \"witcher2\"", "id = \"stardewvalley\""))]);
        assert!(install_plugin(&plugins, &dir.path().join("twin")).is_err(), "a built-in id");
        plugin(dir.path(), "broken", &[("game.toml", "api = 1")]);
        assert!(install_plugin(&plugins, &dir.path().join("broken")).is_err());

        remove_plugin(&plugins, &installed).unwrap();
        assert!(!installed.exists());
        assert!(remove_plugin(&plugins, dir.path()).is_err(), "only folders of plugins/");
    }

    #[test]
    fn a_game_may_have_a_benchmark() {
        let bench = cyberpunk().benchmark.as_ref().unwrap();
        assert_eq!((bench.summary.as_str(), bench.fps.as_str()), ("summary.json", "averageFps"));
        let documents = |name: &str| (name == "documents").then(|| PathBuf::from("C:/Users/V/Documents"));
        assert_eq!(bench.results_dir(documents), Some(PathBuf::from("C:/Users/V/Documents/CD Projekt Red/Cyberpunk 2077/benchmarkResults")));
        assert!(stardew().benchmark.is_none());
    }

    #[test]
    fn a_game_may_have_its_accent_color() {
        assert_eq!(cyberpunk().accent.as_deref(), Some("#f3e600"));
        assert_eq!(Game::parse(MINIMAL).unwrap().accent, None);
        let with = |color: &str| Game::parse(&MINIMAL.replace("[detect]", &format!("accent = \"{color}\"\n[detect]")));
        assert_eq!(with("#8FD14F").unwrap().accent.as_deref(), Some("#8fd14f"));
        assert!(with("green").unwrap_err().contains("accent"));
        assert!(with("#8fd14").unwrap_err().contains("accent"));
    }

    #[test]
    fn unknown_fields_are_errors() {
        let text = MINIMAL.replace("[detect]", "exe = \"x.exe\"\n[detect]");
        assert!(Game::parse(&text).unwrap_err().contains("exe"));
    }

    #[test]
    fn other_api_versions_and_bad_ids_are_errors() {
        assert!(Game::parse(&MINIMAL.replace("api = 1", "api = 2")).unwrap_err().contains("api = 2"));
        assert!(Game::parse(&MINIMAL.replace("id = \"witcher2\"", "id = \"../x\"")).unwrap_err().contains("id"));
    }

    #[test]
    fn catalog_has_built_ins_and_good_plugins_and_reports_bad_ones() {
        let dir = tempfile::tempdir().unwrap();
        let plugins = dir.path().join("plugins");
        let with_plugin = MINIMAL.replace("executable = \"The Witcher 2\"", "executable = \"The Witcher 2\"\nbasic_games = \"game_witcher2.py\"");
        plugin(&plugins, "witcher2", &[("game.toml", &with_plugin), ("game_witcher2.py", "plugin"), ("cover.png", "png")]);
        plugin(&plugins, "broken", &[("game.toml", "api = 1\nid = ")]);
        plugin(&plugins, "empty", &[]);
        plugin(&plugins, "twin", &[("game.toml", &MINIMAL.replace("id = \"witcher2\"", "id = \"cyberpunk2077\""))]);
        plugin(&plugins, "no-py", &[("game.toml", &with_plugin.replace("witcher2", "w3"))]);
        std::fs::write(plugins.join("stray.toml"), MINIMAL).unwrap();

        let c = Catalog::load(&plugins);
        let ids: Vec<&str> = c.games.iter().map(|g| g.id.as_str()).collect();
        assert_eq!(ids, ["cyberpunk2077", "stardewvalley", "witcher3", "noita", "witcher2"]);
        assert_eq!(c.get("witcher2").unwrap().basic_games_plugin, Some(&b"plugin"[..]));
        assert_eq!(c.get("witcher2").unwrap().cover_url().as_deref(), Some("data:image/png;base64,cG5n"));
        assert!(cyberpunk().cover_url().unwrap().starts_with("data:image/jpeg;base64,/9j/"), "a JPEG");
        assert!(stardew().cover.is_some());
        let failed: Vec<&str> = c.errors.iter().map(|e| e.dir.file_name().unwrap().to_str().unwrap()).collect();
        assert_eq!(failed, ["broken", "empty", "no-py", "twin"]);
        assert!(c.errors[3].message.contains("already taken"), "{:?}", c.errors[3]);
        assert!(c.errors[2].message.contains("game_w3.py"), "{:?}", c.errors[2]);
    }

    #[test]
    fn no_plugins_folder_is_just_the_built_ins() {
        let c = Catalog::load(Path::new("/nonexistent/plugins"));
        assert_eq!(c.games.len(), built_in().len());
        assert!(c.errors.is_empty());
    }
}
