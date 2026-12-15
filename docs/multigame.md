# Multi-game launcher

Tessera becomes an MO2 front end for any game MO2 supports. Cyberpunk 2077 is the first game, and
LYNO//HARDWIRED the first modpack.

## Decisions

- **MO2 stays the engine.** Instances, profiles, `modlist.txt`, USVFS and the launch through
  `ModOrganizer.exe` are kept. One MO2 instance holds one game; the launcher can manage only games MO2
  supports (its own game plugins, or a `basic_games` `.py` the game plugin ships).
- **Game plugins are declarative, with Rust extensions.** A game is a `game.toml` (store ids, executables,
  archive layout, runtime and settings files, MO2 game name, Nexus domain). Logic a file can't hold
  (exe version, conflicts inside game archives, log diagnostics, pre-launch hooks, load order) lives in
  built-in Rust code keyed by the game id. Third-party code plugins (WASM) only if someone needs them.
- **The build becomes modpacks for any game.** Manifest, packages, publish, update and verify take their
  rules from the game. Coop stays a Cyberpunk feature.
- **Second game: Stardew Valley** (small, cheap, heavily modded: quick to check by hand), through `game.toml`
  only; its checker needed `folder_with` (a mod is any folder holding `manifest.json`) and SMAPI a `process`. BG3 is third: it needs `modsettings.lsx`, the
  first load-order extension. Bethesda games (plugins.txt, LOOT) later.

## Model

```
Game (plugin)       cyberpunk2077, witcher3, ...
 └─ Instance        portable MO2
     ├─ modpack?    optional binding to a manifest (replaces InstanceEntry.build)
     └─ Profiles    MO2 profiles
```

## Phases

1. **Cyberpunk behind the game definition, no behavior change.** *Done for the data part* (rules, archive
   checker, detection, MO2 support, Nexus domain); the launcher passes `games::cyberpunk()` until phase 3.
   Exe version naming, REDmod, archive conflicts, diagnostics and Coop become the Cyberpunk extension
   with phase 5, where a second game makes the gating testable. Check: existing tests and `e2e.rs` pass
   unchanged.
2. **External game files.** Loader for `game.toml` from the launcher's `plugins/`, `api` version,
   errors shown instead of crashing. *Done*: `games::Catalog`; errors are logged and returned by `games`.
3. **Settings v2.** `games → instances → profiles`, `active_game`; migration from older `settings.json`.
   Existing folders stay where they are. Check: migration tests on old settings fixtures. *Done* (backend and
   types): commands use the active game; `games` / `game_select`; an nxm link for another game is refused.
4. **UI.** Game picker (a select with covers: sidebar card, settings, onboarding), sidebar sections per instance
   with their MO2 profiles, profile create/copy/rename/delete, "no MO2 yet" in place of the mod list.
   "Profile" in the UI means an MO2 profile. Settings have a page for the active game: its folder, its MO2 instances (switch, forget: `instance_remove` keeps the files) with their profiles.
   Check: `pnpm build`, mock with two games, manual run on Windows. *Done but the manual run.*
5. **Stardew Valley.** Built in. Check: install of a SMAPI pack (`mod_install` test); manual run through MO2 + SMAPI.
   *Done but the manual run.* Still Cyberpunk-only and not gated by game: log diagnostics and archive conflicts
   (empty for other games), the patch name (shown for Cyberpunk only).
6. **Modpacks for any game.** `game` in the manifest (`serde(default)`: Cyberpunk, no schema bump),
   `lyno-pack --game` / `--name`. Check: e2e build → install → update for the second game. *Done*: `Installer::apply`
   refuses a manifest of another game, `build` a `previous` of another game; REDmod and patch names (`game_exe`)
   only for Cyberpunk. The launcher refuses a channel manifest of another game.
7. **Plugin management in the UI, a modpack per game.** *Done*: `[modpack]` of `game.toml` names the game's channel
   (LYNO//HARDWIRED is Cyberpunk's), each build instance names the manifest it follows
   (`InstanceEntry::modpack`; older settings' `build` flag and `manifestUrls`/`manifestUrl` become it), several per
   game: the game's own by default at `games/<id>/modpack` (Cyberpunk's stays at `instance`), library builds at
   `games/<id>/builds/<name>` (`Settings::new_build_dir`). Settings → Игры lists games (the player adds the ones the sidebar shows, `Settings::games`) and broken plugins, adds a plugin from its folder
   (`games::install_plugin`: a copy into `plugins/<id>`), deletes one, restarts the launcher to load the change.
   Per game too: the author's repository (`Settings::author_repo`: the one the modpack's manifest is in, or
   `author_repos`), the saves folder (`[detect] saves`), covers (built-ins: Steam's library capsules). Log diagnostics
   (`diagnose`) run for Cyberpunk only; file conflicts for every game, archive ones are Cyberpunk's by nature.
8. **The Witcher 3.** Built in, the example of a game whose mods have parts in several game folders (`mods/`, `dlc/`,
   menus in `bin/config/`). Extended the format for it: `[detect] exe` and `gog` take a list (Classic/4.04 `bin/x64`,
   Remastered only `bin/x64_dx12`; one GOG id per edition), `[archive] folder_moves` (bare `modX/` → `mods/`). Ships its
   own `game_witcher3.py`: MO2's maps only `Mods/`. Check: `mod_install` test of a three-part mod, e2e build → install
   → update (compiled scripts not shipped, the player's filelist kept); manual run through MO2 on each version.
   *Done but the manual run.*

## Writing a game plugin

Step by step, with checks: [Adding a game](adding-a-game.md).

A folder with `game.toml` (and the files it names), added in Settings → Игры or copied into `plugins/` of the
launcher's data folder (`%LOCALAPPDATA%\dev.lyno.hardwired\plugins`). The built-in games are the examples:
`crates/core/games/<id>/game.toml`. Fields (unknown ones are errors):

| Field | What |
|---|---|
| `api = 1` | The format version; another one is refused |
| `id`, `name`, `nexus` | Id (`a-z0-9_-`, also the folder in `plugins/`), name shown, Nexus domain |
| `accent` | Optional: the launcher's accent color while the game is active, `#rrggbb` |
| `[mo2]` `game_name`, `executable` | MO2's game plugin name (`gameName`) and the title of the executable to play with |
| `[mo2]` `binary` | Optional: what `executable` starts, from the game folder, when not the game's exe (a loader) |
| `[mo2]` `basic_games` | Optional: a `basic_games` `.py` next to `game.toml`, put into a downloaded MO2 |
| `[detect]` `exe`, `process`, `steam_dir`, `steam_id`, `gog`, `epic_name` | Finding the game: its exe from the game folder, the running process when another exe runs it, store ids. `exe` and `gog` take a list when installs differ (Witcher 3: `bin/x64` or only `bin/x64_dx12`; an id per GOG edition); the first exe is the usual one |
| `[detect]` `saves` | Optional: the saves folder from `{home}`, `{appdata}`, `{localappdata}` or `{documents}` |
| `[archive]` `data_dirs`, `drop`, `moves`, `folder_with` | MO2's mod data checker: valid top folders, extensions to drop, loose files to move, a file that makes a folder a mod |
| `[archive]` `folder_moves` | `[{ name, holding, to }]`: top folders the checker moves into a data folder, by name (a glob) when they hold `holding` at their top (Witcher 3: `modX/content/` → `mods/modX/`); a data folder never moves |
| `[rules]` `runtime`, `settings`, `private_profile_files` | Globs: generated files never shipped, settings kept for the player, profile files not shipped |
| `[benchmark]` `results`, `summary`, `fps` | Optional: the game's built-in benchmark results for the broken mod search's FPS mode: the results folder (a known folder as `saves`) with a subfolder per run, the run's results file and the JSON key of its average FPS (any depth, any case). The player launches the game and runs the benchmark themselves; results are picked up automatically after closing the game (manual FPS entry also works for any game) |
| `[modpack]` `name`, `manifest` | Optional: a modpack the launcher installs and updates for the game |
| `[[requires]]` `name`, `github`, `asset` | Optional: what the game needs in a player's own MO2, from the latest GitHub release of `owner/repo`, the asset whose name matches `asset`; installed as a mod of that name (`requires::install`), version kept in `.lyno/requires.json` |
| `[[requires]]` `game_file` | Optional: a file in the game folder that means the player installed it by hand (SMAPI: `StardewModdingAPI.exe`); then the launcher leaves it alone |
| `[[requires]]` `installer` | `{ run, args }`: instead, run the release's installer (`run`, a path glob in the archive) with `args` (`{game}`: the game folder), as SMAPI goes into the game folder |
| `cover.jpg` / `.png` / `.webp` | Optional, 3:4; without one the launcher fetches Steam's library capsule by `steam_id` once into `covers/` of its data folder (`covers.rs`) |

## Constraints

- The Tauri `identifier` stays: settings path, updater and nxm registration hang on it.
- One nxm handler for all games: a link goes to the game by its Nexus domain.
