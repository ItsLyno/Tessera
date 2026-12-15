# Adding a game

Step by step. The format of `game.toml` is in [Multi-game](multigame.md#writing-a-game-plugin); this is the
order to work in and what to check. Most games need only a `game.toml`.

## 0. Can MO2 do it at all

Tessera is an MO2 front end: one MO2 instance holds one game, and MO2 must have a game plugin for it.

1. Look for the game in MO2's `plugins/basic_games/games/game_<name>.py` (a portable MO2 ships them), or
   a native plugin (Bethesda games, Witcher 3, BG3...). No plugin: stop, there is nothing to launch through.
2. Open that `.py` and copy from it: `GameName` (becomes `[mo2] game_name`), the titles of `executables`
   (`[mo2] executable`), `GameDataPath` (where mods land in the game folder), and the `ModDataChecker`
   if there is one (becomes `[archive]`).
3. The plugin MO2 ships is too old or broken for the game: put a newer `.py` next to `game.toml` and name it in
   `[mo2] basic_games` (Cyberpunk does this, `crates/core/games/cyberpunk2077/`). Keep its licence file. The same
   when it maps too little: MO2's Witcher 3 plugin maps only `Mods/`, so `witcher3/game_witcher3.py` is a modified
   copy with the game folder as mod data and a data checker of its own. Mirror that checker in `[archive]`.

## 1. Collect what the toml needs

| Need | Where to get it |
|---|---|
| `id` | Lowercase, `a-z0-9_-`. Use the Nexus domain when it fits |
| `nexus` | The domain in the game's Nexus URL (`nexusmods.com/<domain>/mods/...`) |
| `[detect] exe` | The game's exe from its folder, `/`-separated (`bin/x64/Cyberpunk2077.exe`); a list when versions of the game put it elsewhere |
| `steam_dir`, `steam_id` | `steamapps/common/<steam_dir>`, the app id from the store URL |
| `gog` | GOG product id (the registry key `HKLM\SOFTWARE\WOW6432Node\GOG.com\Games\<id>`); a list when editions have their own (`GameGogId` of MO2's plugin) |
| `epic_name` | Start of `DisplayName` in `ProgramData/Epic/EpicGamesLauncher/Data/Manifests/*.item` |
| `saves` | Where the game saves, from `{home}`, `{appdata}`, `{localappdata}`, `{documents}` |
| `process` | Only when another exe runs the game (a loader): its process name |
| Mod layout | Unpack three or four popular Nexus mods of the game and see where their files go |

## 2. Write `game.toml`

Start from the closest example, `crates/core/games/stardewvalley/game.toml` (a game with a mod loader),
`cyberpunk2077/game.toml` (a game with many frameworks) or `witcher3/game.toml` (a mod in parts across several game
folders, its own MO2 plugin, several exes; its comments walk through each decision). Unknown fields are errors, so typos show up at once.

Decisions that matter:

- **`[archive]`.** `data_dirs` are the top folders of a valid mod. A game whose mods are folders with a marker
  file (SMAPI's `manifest.json`) uses `folder_with` and an empty `data_dirs`. `drop` and `moves` only
  if MO2's checker for the game does them; `folder_moves` when archives hold bare mod folders that belong in a data
  folder (Witcher 3's `modX/` → `mods/`). The launcher uses this to decide how an archive installs and
  when to ask the player to pick the mod folder, so mirror MO2's checker, not what looks tidy.
- **`[rules]`.** `runtime`: files the game or its frameworks generate (logs, caches). They never ship in a modpack
  and are not damage in verify. Run the game with a few mods under MO2, then look in `overwrite/` and in the
  mods' folders for what changed. `settings`: files a player edits (configs), kept on update and repair.
  `private_profile_files`: profile files tied to the author's machine. Globs are lowercase, `**` crosses folders.
  When unsure, leave `runtime` short: shipping a stray log is a nuisance, dropping a real config silently is a bug.
- **A loader the game needs** (script extender, SMAPI) goes into `[[requires]]` when it has GitHub releases:
  `installer` when it installs into the game folder, plain `asset` when it is a mod. `game_file` lets a player's
  hand install count. Without GitHub releases the launcher cannot fetch it: say so in the game's notes instead.
- **`[modpack]`** only when there is a build to follow. Without it the game is plain MO2 management.
- **`accent`** a readable colour on the dark UI.

## 3. Cover

`cover.jpg` (or `.png`, `.webp`) next to `game.toml`, 3:4, around 600x900. Without it the launcher takes Steam's
library capsule by `steam_id` once, and keeps it in `covers/`. Add one for games without a Steam id.

## 4. Try it as a plugin (no rebuild)

1. Put the folder in `%LOCALAPPDATA%\dev.lyno.hardwired\plugins\<id>\`, or use Settings → Игры → add from a folder.
   Restart the launcher: plugins are read at start.
2. A bad `game.toml` is listed as a broken plugin with the reason; read it in Settings → Игры.
3. Add the game to the sidebar there, and set the game folder. Check by hand, in this order:
   - the game is found (or the folder dialog accepts it);
   - "Download MO2" creates a portable instance that knows the game (open its `ModOrganizer.ini`:
     `gameName` matches);
   - the executable in MO2 has the `executable` title, and Play starts the game;
   - drop a Nexus archive onto the list: it installs where `data_dirs` / `folder_with` say, a wrong one asks
     for the mod folder;
   - an nxm link of the game goes to this game (by `nexus`), not to the active one;
   - run the game once, then check `overwrite/` against `runtime`.

## 5. Make it built in (optional)

Only for games the launcher should ship with. A plugin in `plugins/` already works for any player.

1. Move the folder to `crates/core/games/<id>/`.
2. Register it in `BUILT_IN` in `crates/core/src/games/mod.rs` with `include_str!` for `game.toml`,
   `include_bytes!` for the cover and for the `basic_games` file, if any.
3. Tests, where the behaviour is the game's own:
   - `games/mod.rs`: `built_in_games_parse` (the game is in the catalog, `ids` lists in
     `catalog_has_built_ins_and_good_plugins_and_reports_bad_ones` get its id, sorted);
   - `archive.rs`: `layout` of real archive listings for the game, including a bad one;
   - `game.rs`: `saves_dir` / `process_name` if set;
   - `mod_install.rs`: an install of a typical mod into an instance of the game;
   - `rules.rs`: every `runtime` or `settings` entry gets a case;
   - `requires.rs`: `pick` of the loader's asset from a saved release JSON, when `[[requires]]` is used;
   - `e2e.rs`: build → install → update of a small modpack for the game (copy `stardew_modpack_builds_installs_and_updates`).
4. UI: `apps/launcher/src/mock.ts` lists the games of the browser mock (`games`, the list near line 600, and
   `requires`); add the game there so `pnpm dev` shows it. `pnpm build` must pass.
5. Run `cargo test -p lyno-core -p lyno-pack` and `cargo clippy -p lyno-core -p lyno-pack --all-targets`.

## 6. What is still per game in Rust

`game.toml` cannot hold logic. These are keyed by the game id (`games::CYBERPUNK`) and are off for any other game:
log diagnostics (`diagnose`), archive conflicts, the patch name from the exe (`Manifest.game_exe`), REDmod, Coop.
A game that needs one of them (BG3's `modsettings.lsx`, Bethesda's `plugins.txt`) is code, not a plugin:
write it as an extension keyed by the id, with its tests, and say so in [Multi-game](multigame.md).

## 7. A modpack for the game

Once the game works, `lyno-pack build ... --game <id> --name "<modpack name>"` builds from a MO2 instance of it.
Release steps are in [release-process](release-process.md); the player's launcher follows the channel from
`[modpack] manifest`; other builds of the game come from the launcher's builds library.
