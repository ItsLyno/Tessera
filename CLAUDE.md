# Tessera

Launcher (formerly LYNO//HARDWIRED; that is now the name of the Cyberpunk 2077 modpack, its first build) for a mod build based on Mod Organizer 2. The build (portable
MO2 + instance config + every mod) is distributed through GitHub Releases of this
repo; `build/manifest.json` on `main` points at the current version. The launcher
installs and updates the build, sets the game path, starts the game through MO2.

The build is optional: the launcher is an MO2 front end first. It knows several portable
instances (`Settings::instances`); those with a `modpack` (a release manifest URL) are builds, installed and
updated from it, several per game (the game's own `[modpack]`, others from the builds library, each in its folder,
`Settings::new_build_dir`); the channel is the active instance's. The others are the player's own MO2 — downloaded by the launcher
(`mo2::latest_release` + `mo2::create_portable`) or an existing one added by path — and the
build never goes over them. Without the build installed (`install::has_build`) the whole mod
list is the player's: no `LYNO USER MODS` section.

## Layout

| Path | What |
|---|---|
| `crates/core` (`lyno-core`) | Everything that matters: manifest, packages, download, install, update plan, MO2 files, game detection |
| `crates/pack` (`lyno-pack`) | Author CLI: `build` (MO2 instance → `out/manifest.json` + `tar.zst` parts; `--game` for a modpack of another game), `publish` (upload, HTTP-check every part, push the manifest) |
| `apps/launcher` | Tauri 2 + React + TypeScript + Tailwind. `src-tauri/src/commands.rs` is the IPC layer over `lyno-core`; `author.rs` the author-mode commands (build, publish, adopt), `nexus.rs` Nexus account, update checks and the nxm download queue, `secrets.rs` the GitHub token and Nexus key in Windows Credential Manager |
| `apps/site` | Landing page (Vite + Tailwind, vanilla TS, Russian): the launcher's theme tokens and dither backdrop (`src/dither.ts`, a port of `background.tsx`); the download link and version come from `launcher/latest.json` on `main`. `pnpm dev` / `pnpm build` → static `dist/` |
| `mods/LynoEconomy` | Game mod (redscript, TweakXL ScriptableTweak), dropped into MO2 as is: rule-based prices, income and car prices; also published on Nexus. `mods/LynoEconomy-CourierJobs` patches NC Courier Jobs payouts, `mods/LynoEconomy-Scanner` dumps prices to TSV. Everything about it: [LYNO Economy](docs/lyno-economy.md) |
| `library/builds.json` | The checked Tessera builds the launcher's library shows (manifest URLs); others are added by players by link |
| `docs/` | Reference: [Cyberpunk under MO2](docs/cyberpunk-mo2.md), [LYNO Economy](docs/lyno-economy.md), [MO2 instance format](docs/mo2-instance.md), [release process](docs/release-process.md), vendored MO2 Cyberpunk plugin in `docs/reference/` |

Core modules: `publish.rs` (author side: build manifest, reuse unchanged packages),
`release.rs` (publish a build in the safe order over a `Host`: releases + manifest; `lyno-pack` implements it with `gh`/`git`),
`author.rs` (author mode: the author releases from their launcher instance; `pending` mod-list changes since the installed build, `adopt` a just-published build as installed),
`github.rs` (`release::Host` over the GitHub REST API with a token: what the launcher publishes with), `nexus.rs` (mod authors for `build`; `NexusApi`: the player's account, the catalog search over GraphQL v2),
`nexus_sso.rs` (log in with Nexus; needs an application slug, `LYNO_NEXUS_APP` at build time), `nxm.rs` (nxm:// links, registering the launcher as their handler),
`library.rs` (the builds library: Tessera builds from the checked list `library/builds.json` on `main` plus the player's links (`Settings::library_urls`), a card from the manifest and its optional `about`; `tessera://install?manifest=` links; Wabbajack lists of a game from `wabbajack-tools/mod-lists`; Nexus collections are `NexusApi::collections`), `tracking.rs` (version tracking of mods from Nexus, cache `.lyno/nexus.json`; `needs`: requirements on a mod's Nexus page, GraphQL v2, that the list doesn't meet), `archive.rs` (zip/7z/rar layout by MO2's Cyberpunk checker; `roots`/`map_under` for the manual "pick the mod folder" install), `fomod.rs` (FOMOD installers: parse, evaluate steps/flags, files to install; the UI wizard only shows its results),
`mod_install.rs` (install a Nexus download, an archive of MO2's `downloads/` or one from disk; stops halfway with `Outcome::Fomod` / `Manual` / `Deferred` (MO2 running) for the launcher's queue to park),
`wizard.rs` (the build's install wizard: questions whose pictured choices turn on mods, FOMOD steps as `Item::Fomod`, presets; the author's draft and pictures in `.lyno/setup/` → `Manifest.setup` + a pictures package, `fit` to the mod list at build time; the player's answers → `state.answers`/`removed`/`picked`/`fomod`; `fomod_config`, `images` download the small packages once),
`plan.rs` (manifest + state → actions + new `modlist.txt`), `install.rs` (apply plan; `rollback`: the author's undo of one mod to the installed build's package),
`prefetch.rs` (parallel part downloads running ahead of `install`), `download.rs` (one part: resume, retries),
`verify.rs` (integrity check; repair = flags in `state.json` that `plan` turns into `Repair` actions),
`files.rs` (per-file hashes recorded at unpack, `.lyno/files/`; launcher-local, not in the manifest), `report.rs` (diagnostic zip),
`diagnose.rs` (errors in the frameworks' logs of the last run, mapped to the mod they point at), `bisect.rs` (the "find the broken mod" wizard: a prefix search over the enabled mods minus core, their requirements and the player's picks, dependencies-first so a tested mod has what it needs; a control step (all off), a verification step (only the found ones), pairs that break only together, skip, another round; FPS mode verdicts from the game's `[benchmark]`; session in `.lyno/bisect.json`, the end puts the list back via `history::fit`), `history.rs` (snapshots of
`modlist.txt` before the launcher changes it, `.lyno/history/`; restore puts back order and on/off, build section by the build),
`games/` (`Game`: a game definition, `crates/core/games/<id>/game.toml` — detection, MO2 game plugin, archive checker, file rules, Nexus domain, its modpack's channel; `Catalog`: built-ins + `plugins/`; plan and plugin format in [Multi-game](docs/multigame.md), how to add a game in [Adding a game](docs/adding-a-game.md)),
`game.rs` (finding the game by its `[detect]`; `exe_version`: the patch from the exe's version resource, checked against `Manifest.game_exe`),
`package.rs` (tar.zst split into ≤1.9 GB parts), `tree.rs` (tree hash), `rules.rs`
(which files ship and which are hashed; the game's part from its `[rules]`), `coop.rs` (the Coop profile made from the manifest), `mo2.rs`, `modlist.rs`, `meta.rs`, `state.rs`.

## Commands

```sh
cargo test -p lyno-core -p lyno-pack          # unit tests + tests/e2e.rs (build → install → update over a local HTTP server)
cargo clippy -p lyno-core -p lyno-pack --all-targets
cd apps/launcher && pnpm install && pnpm build # frontend
pnpm dev                                       # UI in a browser on mock data (src/mock.ts)
pnpm app                                       # Windows: the real launcher with hot reload, own identifier (tauri.dev.conf.json):
                                               # settings, instances and nxm/single-instance apart from the installed launcher
```

The launcher crate (`tessera`) is clippy-checked on Linux in CI. Locally on Linux,
`cargo clippy -p lyno-hardwired` needs `libgtk-3-dev libwebkit2gtk-4.1-dev
libsoup-3.0-dev` and an existing `apps/launcher/dist/` folder.

CI (`.github/workflows/ci.yml`): core tests, frontend build and launcher clippy on
Ubuntu; `pnpm tauri build` on Windows (artifact `tessera-setup`) only on a
manual run (Actions → CI → Run workflow).
`launcher-release.yml` (manual, from main) builds a signed installer, releases
`launcher-v<version>` and commits `launcher/latest.json`, which the launcher's
updater reads. Launcher logs go through `log::` macros to `tauri-plugin-log`.

## Invariants — don't break these

- **Package identity = tree hash** of shipped files minus `meta.ini`
  (`rules::is_hashed`). `publish` and `package::unpack` must use the same filter.
  Changing what is hashed or how is a manifest format change.
- **Manifest format changes bump `SCHEMA_VERSION`** (`manifest.rs`). The launcher
  accepts schemas up to its own, so a new launcher must be released before a build in
  the new format. New optional fields: `#[serde(default)]`, no bump needed. Schema 5 is only for
  builds with FOMOD mods (`ModSpec::fomod`: the package is the archive, not the folder); `publish`
  writes `SCHEMA_WITHOUT_FOMOD` otherwise, so older launchers keep reading those builds.
- **Never ship runtime files**: `r6/cache/`, `r6/logs/`, `red4ext/logs/`, `*.log`,
  `archive/pc/mod/modlist.txt` (`Rules::is_generated`); never ship profile
  `saves/`, `UserSettings.json`, `modlist.txt` (`Rules::is_private_profile_file`).
  New generated files from frameworks go into the game's `game.toml` `[rules]` with a test in `rules.rs`; so do new
  settings file types (`Rules::is_settings`: not damage in verify, the player's kept on update and repair). Background
  in `docs/cyberpunk-mo2.md`.
- **Channels**: `publish` goes to `build/manifest-beta.json`, `release::promote` copies it to
  `build/manifest.json` (no upload, parts are re-checked). Players follow release unless `Settings::beta`;
  author mode follows beta (`Settings::channel_url`). Only release commits are `Build <version>`
  (`GitHub::published_builds`), beta ones are `Beta <version>`.
- **The manifest goes live last**: `release::publish` pushes the beta manifest (`promote` the release one)
  only after every part answers over HTTP (front ends only implement `release::Host`); same for `launcher/latest.json` in
  `launcher-release.yml`.
- **Reused packages keep URLs into older releases.** Old `build-*` releases must
  never be deleted; nothing in code may assume all assets are in the latest release.
- **Player mods are untouchable**: anything not in `state.json` (`plan::is_players`) is the
  player's, wherever it stands. Their mods and separators live under the `LYNO USER MODS`
  separator (`plan::USER_SEPARATOR`), over the whole build; updates move strays from the
  build section there (`plan::target_modlist`), only their own version of an optional
  build mod keeps that mod's place. A build mod never installs over a folder of theirs:
  when an update brings a mod they already have, the build's version wins and theirs stays on
  disk, switched off (`state.last_update.own_copies`): a folder of the build mod's name moves to
  `<name> (ваш)` first (`Installer::move_aside`), the same Nexus mod sharing files is found by
  `Installer::own_copies`. Only on the update that brings the mod; switched back on, it stays on.
  `build` never ships what is
  under it: the author may build from a launcher instance with personal mods
  (for the author, a mod in the build section is the next release).
- **The author's disk is the bottleneck** of `lyno-pack` (hundreds of mods,
  hundreds of GB; zstd skips the already Oodle-compressed `.archive` data).
  `publish::Packer` reads each file at most once (hash while packing), trusts
  `hash_cache` (size + mtime) for unchanged files, and resumes from
  `<package>.parts.json` records in `out/`. Keep it that way; never use the cache
  to verify downloads.
- **Updates are crash-safe**: unpack to `.lyno/staging`, verify hash, swap folders
  (`package::swap_folder`), save `state.json` after every action.
- `modlist.txt` is stored highest-priority-first; `ModList` holds UI order
  (lowest first). Easy to get backwards — see `docs/mo2-instance.md`.
- **Nexus updates never touch a player's build mods** on their own: they come with the build (`tracking`). The
  player may put their own version over an optional one (`mod_install::Target::Own`): the build lets go of it
  (`install::detach`, `state.removed`) until `restore_mod`; a core one never (`mod_install::BuildMod`).
  The author may update any, keeping `[LYNO] id`. A Nexus download only goes to `downloads/` (`mod_install::fetch`);
  the player installs it by dragging it onto the list and confirms a replace. Installs that write `modlist.txt` need MO2 closed.
- **Coop plays the author's set only**: the `Coop` profile (`manifest::COOP_PROFILE`) is never shipped, the
  launcher writes it from `ModSpec::coop` before each Coop start (`coop::prepare`, `plan::coop_modlist`);
  every folder that isn't the author's stays off in it, and while Coop is on (`.lyno/coop`) nothing changes the list
  (`commands::not_in_coop`). A new command that edits `modlist.txt` needs that guard.
- MO2 executable titles come from the author's `ModOrganizer.ini`; the launcher
  uses `Cyberpunk 2077` / `Cyberpunk 2077 (REDmod)` (`mo2::game_executable`).

## Conventions

- Code, comments, commit messages: English. User-facing strings (launcher UI,
  error messages returned to the UI), README and the guides `docs/guide.md` (player), `docs/building.md`
  (build author), `docs/release-process.md`: Russian. Reference docs for development (other `docs/*.md`): English.
  The README is a short landing page; details go into those guides.
- The repo is **not** rustfmt-formatted (lines up to ~120 chars). Don't run
  `cargo fmt` over existing files; match the surrounding style.
- Doc comments explain *why* (MO2 / Cyberpunk behavior), not what the code does.
- Behavior changes to build/install/update get covered in `crates/core/tests/e2e.rs`.
