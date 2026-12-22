use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock};

use lyno_core::bisect;
use lyno_core::conflicts;
use lyno_core::coop;
use lyno_core::diagnose;
use lyno_core::download::{Downloader, PartEvent};
use lyno_core::game::{self, GameInstall};
use lyno_core::games::{Game, CYBERPUNK};
use lyno_core::github::{GitHub, PublishedBuild};
use lyno_core::history;
use lyno_core::install::{self, Installer};
use lyno_core::manifest::{ChangelogEntry, Manifest, ModEntry, COOP_PROFILE};
use lyno_core::mo2::{self, Instance};
use lyno_core::mod_install;
use lyno_core::modlist::{Entry, EntryState, ModList};
use lyno_core::plan;
use lyno_core::report;
use lyno_core::state::State;
use lyno_core::undo;
use lyno_core::verify;
use serde::{Deserialize, Serialize};
use sysinfo::{Disks, ProcessRefreshKind, ProcessesToUpdate, System};
use tauri::{AppHandle, Emitter, Manager, State as TauriState};
use tauri_plugin_updater::UpdaterExt;

use crate::settings::{self, InstanceEntry, Settings};
use crate::AppState;

pub(crate) const MO2_PROCESS: &str = "ModOrganizer.exe";
const DEFAULT_PROFILE: &str = "LYNO";
/// Errors cross the IPC boundary as plain strings for the UI to show.
pub(crate) type CmdResult<T> = Result<T, String>;

pub(crate) fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}

/// Remembers the profile's list before the launcher changes it (`history`). Only logged when it
/// fails: the change the player asked for matters more than its undo.
pub(crate) fn snapshot(inst: &Instance, profile: &str, label: &str, merge: bool) {
    if let Err(e) = history::record(inst, profile, label, merge) {
        log::warn!("modlist snapshot of {profile:?}: {e}");
    }
}

pub(crate) fn push_undo(state: &AppState, inst: &Instance, profile: &str, action: undo::Action) {
    let mut map = state.undo.lock().unwrap();
    map.entry((inst.root().to_path_buf(), profile.to_owned())).or_default().push(inst, action);
}

pub(crate) fn clear_undo_for_instance(state: &AppState, inst: &Instance) {
    let root = inst.root();
    let mut map = state.undo.lock().unwrap();
    map.retain(|(dir, _), stack| {
        if dir == root {
            stack.clear(inst);
            false
        } else {
            true
        }
    });
    undo::purge_trash(inst);
}

pub(crate) fn purge_all_undo(app: &AppHandle) {
    let state = app.state::<AppState>();
    let mut map = state.undo.lock().unwrap();
    for ((dir, _), mut stack) in map.drain() {
        let inst = Instance::new(&dir);
        stack.clear(&inst);
        undo::purge_trash(&inst);
    }
    let dirs: Vec<PathBuf> = state.settings.lock().unwrap().instances.iter().map(|i| i.dir.clone()).collect();
    for dir in dirs {
        undo::purge_trash(&Instance::new(&dir));
    }
}

fn push_modlist_undo(state: &AppState, inst: &Instance, prof: &str, label: String, before: Option<String>) {
    let Some(before) = before else { return };
    let Ok(after) = std::fs::read_to_string(inst.modlist_path(prof)) else { return };
    if before != after {
        push_undo(state, inst, prof, undo::Action::single(label, undo::Op::Modlist { profile: prof.to_owned(), before, after }));
    }
}


pub(crate) fn installed_manifest_path(inst: &Instance) -> PathBuf {
    install::installed_manifest_path(inst)
}

pub(crate) fn installed_manifest_arc(inst: &Instance) -> Option<Arc<Manifest>> {
    crate::cache::disk().installed_manifest(inst)
}

pub(crate) fn installed_manifest(inst: &Instance) -> Option<Manifest> {
    installed_manifest_arc(inst).map(|m| (*m).clone())
}

pub(crate) fn in_coop(inst: &Instance) -> bool {
    installed_manifest_arc(inst).is_some_and(|m| m.has_coop()) && coop::is_active(inst)
}

const COOP_LOCKED: &str = "В режиме Coop набор модов такой же, как у автора сборки, его не меняют. \
                           Переключитесь на профиль сборки в настройках, чтобы менять моды.";

pub(crate) fn not_in_coop(inst: &Instance) -> CmdResult<()> {
    if in_coop(inst) { Err(COOP_LOCKED.into()) } else { Ok(()) }
}

pub(crate) fn profile(inst: &Instance) -> String {
    installed_manifest_arc(inst)
        .map(|m| if m.has_coop() && coop::is_active(inst) { COOP_PROFILE.to_owned() } else { m.profile.clone() })
        .or_else(|| inst.selected_profile())
        .unwrap_or_else(|| DEFAULT_PROFILE.to_owned())
}

#[tauri::command]
pub fn get_settings(state: TauriState<'_, AppState>) -> Settings {
    state.settings.lock().unwrap().clone()
}

#[tauri::command]
pub fn save_settings(state: TauriState<'_, AppState>, mut settings: Settings) -> CmdResult<()> {
    let mut normalized = std::collections::BTreeMap::new();
    for (game_id, repo) in &settings.author_repos {
        let trimmed = repo.trim();
        if !trimmed.is_empty() {
            normalized.insert(game_id.clone(), lyno_core::github::normalize_repo(trimmed).map_err(err)?);
        }
    }
    settings.author_repos = normalized;
    let clear_manifest = {
        let current = state.settings.lock().unwrap();
        settings.instance_dir = current.instance_dir.clone();
        settings.instances = current.instances.clone();
        settings.games = current.games.clone();
        settings.active_game = current.active_game.clone();
        settings.library_urls = current.library_urls.clone();
        if settings.author_mode && !current.author_mode {
            return Err("Режим автора включается по токену GitHub: «Я автор сборки» внизу настроек".into());
        }
        settings.author_repos != current.author_repos || settings.author_mode != current.author_mode
    };
    let game = state.game();
    if let Some(dir) = settings.game_dir() {
        if !game.detect.is_game_dir(dir) {
            return Err(format!("В папке нет {} ({}): {}", game.detect.process_name(), game.name, dir.display()));
        }
        let inst = Instance::new(&settings.instance_dir);
        if inst.ini_path().is_file() {
            inst.set_game_path(dir).map_err(err)?;
        }
    }
    settings.save(&state.settings_path).map_err(err)?;
    log::info!("settings saved: instance {:?}, game {:?}, manifest {:?}", settings.instance_dir, settings.game_dir(), settings.channel_url(state.game()));
    *state.settings.lock().unwrap() = settings;
    if clear_manifest {
        *state.manifest.lock().unwrap() = None;
    }
    Ok(())
}

#[tauri::command]
pub fn detect_games(state: TauriState<'_, AppState>) -> Vec<GameInstall> {
    state.game().detect.detect()
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    mo2_installed: bool,
    game_dir: Option<PathBuf>,
    game_found: bool,
    installed_version: Option<String>,
    mods_total: usize,
    mods_enabled: usize,
    game_running: bool,
    /// When the game process started, unix seconds; the launcher shows how long the session lasts.
    game_started: Option<u64>,
    mo2_running: bool,
    updating: bool,
    backing_up: bool,
    /// The patch of the player's `Cyberpunk2077.exe`.
    game_patch: Option<String>,
    /// The installed build was made for another patch.
    game_mismatch: Option<game::GameMismatch>,
    /// The installed build has a Coop mod set.
    coop_available: bool,
    coop_active: bool,
}

/// `get_status` runs every few seconds; the exe is read again only when it changes (a game update).
fn exe_version(game: &Game, game_dir: &Path) -> Option<game::ExeVersion> {
    type Key = (PathBuf, u64, Option<std::time::SystemTime>);
    static CACHE: std::sync::Mutex<Option<(Key, Option<game::ExeVersion>)>> = std::sync::Mutex::new(None);
    let meta = std::fs::metadata(game.detect.exe_path(game_dir)).ok()?;
    let key = (game_dir.to_owned(), meta.len(), meta.modified().ok());
    let mut cache = CACHE.lock().unwrap();
    if let Some((_, v)) = cache.as_ref().filter(|(k, _)| *k == key) {
        return *v;
    }
    let version = game.detect.exe_version(game_dir);
    log::info!("game exe {}: {version:?}", game.detect.exe_path(game_dir).display());
    *cache = Some((key, version));
    version
}

#[tauri::command]
pub async fn get_status(app: AppHandle) -> CmdResult<Status> {
    let state = app.state::<AppState>();
    let settings = state.settings.lock().unwrap().clone();
    let game = state.game();
    let updating = state.update.lock().unwrap().is_some();
    let backing_up = state.backup.lock().unwrap().is_some();
    let (status, game_running) = tauri::async_runtime::spawn_blocking(move || {
        let inst = Instance::new(&settings.instance_dir);
        let cache = crate::cache::disk();
        let installed = cache.state(&inst).unwrap_or_else(|_| Arc::new(State::default()));
        let built_for = installed.build_version.is_some().then(|| cache.installed_manifest(&inst)).flatten();
        let prof = built_for
            .as_ref()
            .map(|m| if m.has_coop() && coop::is_active(&inst) { COOP_PROFILE.to_owned() } else { m.profile.clone() })
            .or_else(|| inst.selected_profile())
            .unwrap_or_else(|| DEFAULT_PROFILE.to_owned());
        let list = cache.modlist(&inst.modlist_path(&prof)).ok();
        let (game_running, mo2_running, game_started) = process_snapshot(game.detect.process_name());
        let exe = settings
            .game_dir()
            .filter(|d| game.id == CYBERPUNK && game.detect.is_game_dir(d))
            .and_then(|d| exe_version(game, d));
        let game_mismatch = exe
            .as_ref()
            .zip(built_for.as_ref())
            .and_then(|(exe, m)| game::check(&m.game_version, m.game_exe.as_deref(), exe));
        let coop_available = built_for.as_ref().is_some_and(|m| m.has_coop());
        let status = Status {
            coop_available,
            coop_active: coop_available && coop::is_active(&inst),
            game_patch: exe.map(|v| v.patch()),
            game_mismatch,
            mo2_installed: inst.is_installed(),
            game_found: settings.game_dir().is_some_and(|d| game.detect.is_game_dir(d)),
            game_dir: settings.game_dir().map(Path::to_owned),
            installed_version: installed.build_version.clone(),
            mods_total: list.as_ref().map_or(0, |l| l.mods().count()),
            mods_enabled: list.as_ref().map_or(0, |l| l.mods().filter(|e| e.state == EntryState::Enabled).count()),
            game_started,
            game_running,
            mo2_running,
            updating,
            backing_up,
        };
        (status, game_running)
    })
    .await
    .map_err(err)?;
    if game_running {
        let mut launch = state.last_launch.lock().unwrap();
        launch.get_or_insert_with(|| std::time::SystemTime::now() - std::time::Duration::from_secs(15));
    }
    Ok(status)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BuildInfo {
    name: String,
    latest_version: String,
    installed_version: Option<String>,
    game_version: String,
    changelog: Vec<ChangelogEntry>,
    mods: Vec<ModRow>,
    up_to_date: bool,
    changes: usize,
    /// Of `changes`: damaged mods and base package to download again.
    repairs: usize,
    download_size: u64,
    /// Of `download_size`: already in the download cache from an interrupted update.
    downloaded: u64,
    /// False when GitHub was unreachable and the installed manifest is shown.
    online: bool,
    /// The finished update to the installed build; none after a first install.
    last_update: Option<LastUpdateInfo>,
    /// The build's install wizard; none in author mode.
    setup: Option<SetupInfo>,
    about: Option<lyno_core::manifest::About>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SetupInfo {
    setup: lyno_core::wizard::Setup,
    answers: lyno_core::wizard::Answers,
    /// Question ids and FOMOD mod ids the installed build didn't ask: the update asks about them.
    pending: Vec<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LastUpdateInfo {
    from: String,
    to: String,
    /// Folder names of mods the update removed.
    removed: Vec<String>,
    /// The player's copies of mods the update brought into the build, switched off (still on disk).
    own_copies: Vec<OwnCopyInfo>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OwnCopyInfo {
    /// The build mod.
    id: String,
    title: String,
    /// The player may switch the build's off and keep theirs.
    optional: bool,
    /// The player's folder.
    folder: String,
    renamed_from: Option<String>,
}

#[derive(Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum ModRow {
    #[serde(rename_all = "camelCase")]
    Separator { title: String, color: Option<String> },
    #[serde(rename_all = "camelCase")]
    Mod {
        id: String,
        name: String,
        title: Option<String>,
        version: Option<String>,
        author: Option<String>,
        nexus_url: Option<String>,
        /// Effective state: an installed optional mod shows the player's choice.
        enabled: bool,
        /// The player may switch it on or off (see `set_mod_enabled`); false for core mods.
        optional: bool,
        description: Option<String>,
        requires: Vec<String>,
        size: u64,
        /// Installed but a different version than the latest build.
        outdated: bool,
        installed: bool,
        /// `added` / `updated` by the last update (`last_update`).
        recent: Option<&'static str>,
        /// Marked for repair by an integrity check; the next update downloads it again.
        damaged: bool,
        /// In the installed build (`state.json`): the author can take back their edits of it
        /// (`author_rollback`). False for a mod of the next release.
        published: bool,
        /// An optional mod the player removed (`remove_build_mod`): updates leave it out.
        removed: bool,
    },
}

#[derive(Clone, PartialEq, Eq, Hash)]
enum RowKey {
    Sep(String),
    Mod(String),
}

fn build_rows(
    inst: &Instance,
    game: &Game,
    manifest: &Manifest,
    installed: &State,
    current: &ModList,
    author: bool,
    spec_row: impl Fn(&lyno_core::manifest::ModSpec) -> ModRow,
) -> Vec<ModRow> {
    let metas = crate::cache::disk().scan_mods(inst).unwrap_or_default();
    let specs: std::collections::HashMap<&str, &lyno_core::manifest::ModSpec> =
        manifest.mod_specs().map(|m| (m.id.as_str(), m)).collect();
    let ownership = plan::Ownership::new(manifest, installed);
    let mut core_section = false;
    let rows: Vec<ModRow> = lyno_core::publish::split_user_section(current)
        .0
        .iter()
        .filter(|e| e.state != EntryState::Unmanaged && (author || e.is_separator() || !ownership.is_players(e)))
        .map(|e| {
            let meta = metas.get(&e.name).cloned().unwrap_or_default();
            if let Some(title) = e.separator_title() {
                core_section = meta.lyno_core;
                return ModRow::Separator { title: title.to_owned(), color: meta.color };
            }
            let id = lyno_core::publish::mod_id(&e.name, &meta);
            let spec = specs.get(id.as_str());
            let mut row = match spec {
                Some(m) => spec_row(m),
                None => {
                    let game = meta.nexus_game(game);
                    ModRow::Mod {
                        id: id.clone(),
                        name: e.name.clone(),
                        title: None,
                        version: None,
                        author: None,
                        nexus_url: meta.mod_id.map(|n| format!("https://www.nexusmods.com/{game}/mods/{n}")),
                        enabled: false,
                        optional: true,
                        description: None,
                        requires: vec![],
                        size: 0,
                        outdated: false,
                        installed: true,
                        recent: None,
                        damaged: false,
                        removed: false,
                        published: installed.mods.contains_key(&id),
                    }
                }
            };
            if author {
                if let ModRow::Mod { optional, title, author, description, requires, .. } = &mut row {
                    *optional = meta.lyno_optional || !(meta.lyno_core || core_section);
                    if meta.lyno_title.is_some() { title.clone_from(&meta.lyno_title); }
                    if meta.lyno_author.is_some() { author.clone_from(&meta.lyno_author); }
                    description.clone_from(&meta.lyno_description);
                    requires.clone_from(&meta.lyno_requires);
                }
            }
            if let ModRow::Mod { name, version, enabled, .. } = &mut row {
                *name = e.name.clone();
                *enabled = e.state == EntryState::Enabled;
                if meta.version.is_some() {
                    version.clone_from(&meta.version);
                }
            }
            row
        })
        .collect();

    let key_of = |r: &ModRow| match r {
        ModRow::Separator { title, .. } => RowKey::Sep(title.clone()),
        ModRow::Mod { id, .. } => RowKey::Mod(id.clone()),
    };
    let current_names: std::collections::HashSet<&str> = current.entries.iter().map(|e| e.name.as_str()).collect();
    let mut existing: std::collections::HashSet<RowKey> = rows.iter().map(key_of).collect();
    let mut pending: std::collections::HashMap<Option<RowKey>, Vec<ModRow>> = std::collections::HashMap::new();
    let mut anchor: Option<RowKey> = None;
    let mut extra_count = 0usize;

    for e in &manifest.mods {
        let k = match e {
            ModEntry::Separator { title, .. } => RowKey::Sep(title.clone()),
            ModEntry::Mod(m) => RowKey::Mod(m.id.clone()),
        };
        if existing.contains(&k) {
            anchor = Some(k);
            continue;
        }
        if let ModEntry::Mod(m) = e {
            let own = plan::is_removed(m, installed) && current_names.contains(m.name.as_str());
            if !installed.mods.contains_key(&m.id) && !own {
                pending.entry(anchor.clone()).or_default().push(spec_row(m));
                existing.insert(k);
                extra_count += 1;
            }
        }
    }

    if extra_count == 0 {
        return rows;
    }
    let mut out = Vec::with_capacity(rows.len() + extra_count);
    if let Some(head) = pending.remove(&None) {
        out.extend(head);
    }
    for r in rows {
        let k = key_of(&r);
        out.push(r);
        if let Some(after_rows) = pending.remove(&Some(k)) {
            out.extend(after_rows);
        }
    }
    out
}

fn build_info_for(
    inst: &Instance,
    game: &Game,
    manifest: &Manifest,
    online: bool,
    author_mode: bool,
) -> CmdResult<BuildInfo> {
    let current = ModList::load(&inst.modlist_path(&manifest.profile)).unwrap_or_default();
    let installed = match author_mode {
        true => State::load(&install::state_path(inst)),
        false => install::load_state(inst, manifest, &current),
    }
    .map_err(err)?;
    let plan = plan::plan(manifest, &installed, &current);
    let downloaded = install::cached_bytes(inst, manifest, &plan);
    log::info!(
        "build {} (installed {:?}, online {online}): {} action(s), {} bytes to download, {downloaded} of them cached",
        manifest.build_version,
        installed.build_version,
        plan.actions.len(),
        plan.download_size
    );

    let last_update = installed
        .last_update
        .as_ref()
        .filter(|u| installed.build_version.as_deref() == Some(u.to.as_str()) && u.from.as_deref() != Some(u.to.as_str()));
    let recent = |id: &String| {
        let u = last_update.filter(|u| u.from.is_some())?;
        if u.added.contains(id) {
            Some("added")
        } else {
            u.updated.contains(id).then_some("updated")
        }
    };

    let current_states: std::collections::HashMap<&str, EntryState> =
        current.entries.iter().map(|e| (e.name.as_str(), e.state)).collect();
    let spec_row = |m: &lyno_core::manifest::ModSpec| {
        let have = installed.mods.get(&m.id);
        let enabled = m
            .optional
            .then(|| match have {
                Some(h) => current_states.get(h.folder.as_str()).map(|&s| s == EntryState::Enabled),
                None => installed.picked.contains(&m.id).then_some(true),
            })
            .flatten()
            .unwrap_or(m.enabled);
        ModRow::Mod {
            id: m.id.clone(),
            name: m.name.clone(),
            title: m.title.clone(),
            version: m.version.as_deref().map(lyno_core::meta::display_version),
            author: m.author.clone(),
            nexus_url: m.nexus.as_ref().map(|n| n.url()),
            enabled,
            optional: m.optional,
            description: m.description.clone(),
            requires: m.requires.clone(),
            size: m.package.size,
            outdated: have.is_some_and(|h| h.hash != m.package.hash),
            installed: have.is_some(),
            recent: recent(&m.id),
            damaged: have.is_some_and(|h| h.damaged),
            removed: plan::is_removed(m, &installed),
            published: have.is_some(),
        }
    };
    let mods = match installed.build_version {
        None => manifest
            .mods
            .iter()
            .map(|e| match e {
                ModEntry::Separator { title, color } => ModRow::Separator { title: title.clone(), color: color.clone() },
                ModEntry::Mod(m) => spec_row(m),
            })
            .collect(),
        Some(_) => build_rows(inst, game, manifest, &installed, &current, author_mode, spec_row),
    };

    let setup = manifest.setup.clone().filter(|_| !author_mode).map(|setup| SetupInfo {
        setup,
        answers: lyno_core::wizard::current(manifest, &installed, &current),
        pending: installed_manifest(inst)
            .filter(|_| installed.build_version.is_some())
            .map(|m| lyno_core::wizard::pending(manifest, &m))
            .unwrap_or_default(),
    });
    Ok(BuildInfo {
        name: manifest.name.clone(),
        latest_version: manifest.build_version.clone(),
        installed_version: installed.build_version.clone(),
        game_version: manifest.game_version.clone(),
        changelog: manifest.changelog.clone(),
        mods,
        up_to_date: plan.is_up_to_date() && installed.build_version.as_deref() == Some(manifest.build_version.as_str()),
        changes: plan.actions.len(),
        repairs: plan
            .actions
            .iter()
            .filter(|a| match a {
                plan::Action::Repair { .. } => true,
                plan::Action::Mo2 => installed.mo2_damaged && installed.mo2_version.as_deref() == Some(manifest.mo2_version.as_str()),
                plan::Action::Base => installed.base_damaged && installed.base_hash.as_deref() == Some(manifest.base.hash.as_str()),
                _ => false,
            })
            .count(),
        download_size: plan.download_size,
        downloaded,
        online,
        last_update: last_update.and_then(|u| {
            let own_copies = u
                .own_copies
                .iter()
                .filter(|c| inst.mods_dir().join(&c.folder).is_dir())
                .filter_map(|c| {
                    let spec = manifest.mod_specs().find(|m| m.id == c.id)?;
                    Some(OwnCopyInfo {
                        id: c.id.clone(),
                        title: spec.title.clone().unwrap_or_else(|| spec.name.clone()),
                        optional: spec.optional,
                        folder: c.folder.clone(),
                        renamed_from: c.renamed_from.clone(),
                    })
                })
                .collect();
            Some(LastUpdateInfo { from: u.from.clone()?, to: u.to.clone(), removed: u.removed.clone(), own_copies })
        }),
        setup,
        about: manifest.about.clone(),
    })
}

#[tauri::command]
pub async fn fetch_build(app: AppHandle) -> CmdResult<Option<BuildInfo>> {
    let state = app.state::<AppState>();
    let settings = state.settings.lock().unwrap().clone();
    if !settings.build() {
        *state.manifest.lock().unwrap() = None;
        return Ok(None);
    }
    let game = state.game();
    let urls = settings.channel_urls(game);
    if urls.is_empty() {
        return Err(format!("У {} нет сборки, которую ставит лаунчер", game.name));
    }
    let remote = tauri::async_runtime::spawn_blocking(move || {
        let dl = Downloader::new();
        let (last, rest) = urls.split_last().expect("channel_urls is never empty");
        for url in rest {
            match dl.get_text(url) {
                Err(lyno_core::Error::Download(e)) if e.contains("HTTP 404") => log::info!("no manifest at {url}, trying the release one"),
                other => return Manifest::from_json(&other?),
            }
        }
        Manifest::from_json(&dl.get_text(last)?)
    })
    .await
    .map_err(err)?;

    let inst = Instance::new(&settings.instance_dir);
    if let Err(e) = &remote {
        log::warn!("manifest {:?}: {e}", settings.channel_url(game));
    }
    let (manifest, online) = match remote {
        Ok(m) => (m, true),
        Err(e) => match installed_manifest(&inst) {
            Some(m) => (m, false),
            None if matches!(e, lyno_core::Error::Download(_)) => return Err(format!("Не удалось загрузить манифест сборки: {e}")),
            None => return Err(err(e)),
        },
    };
    if manifest.game != game.id {
        return Err(format!("Сборка в канале обновлений для другой игры ({}), а не для {}", manifest.game, game.name));
    }
    *state.manifest.lock().unwrap() = online.then(|| manifest.clone());
    let author_mode = settings.author_mode;
    tauri::async_runtime::spawn_blocking(move || build_info_for(&inst, game, &manifest, online, author_mode))
        .await
        .map_err(err)?
        .map(Some)
}

#[tauri::command]
pub async fn local_build(app: AppHandle) -> CmdResult<Option<BuildInfo>> {
    let state = app.state::<AppState>();
    let settings = state.settings.lock().unwrap().clone();
    if !settings.build() {
        return Ok(None);
    }
    let game = state.game();
    let cached = state.manifest.lock().unwrap().clone();
    let inst = Instance::new(&settings.instance_dir);
    let author_mode = settings.author_mode;
    tauri::async_runtime::spawn_blocking(move || {
        let (manifest, online) = match cached {
            Some(m) => (m, true),
            None => match installed_manifest(&inst) {
                Some(m) => (m, false),
                None => return Ok(None),
            },
        };
        if manifest.game != game.id {
            return Ok(None);
        }
        build_info_for(&inst, game, &manifest, online, author_mode).map(Some)
    })
    .await
    .map_err(err)?
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Finished {
    pub(crate) ok: bool,
    pub(crate) error: Option<String>,
}

/// Installs or updates the build in the background. Progress arrives as
/// `update-progress` events, the outcome as `update-finished`.
#[tauri::command]
pub fn start_update(app: AppHandle) -> CmdResult<()> {
    let state = app.state::<AppState>();
    let manifest = state
        .manifest
        .lock()
        .unwrap()
        .clone()
        .ok_or("Сначала нужно загрузить манифест сборки")?;
    let settings = state.settings.lock().unwrap().clone();
    if !settings.build() {
        return Err(NOT_BUILD.into());
    }
    if settings.author_mode {
        return Err(AUTHOR_MODE_NO_UPDATE.into());
    }
    if running_processes(&app.state::<AppState>()) != (false, false) {
        return Err("Закройте игру и Mod Organizer 2 перед обновлением".into());
    }

    if state.verify.lock().unwrap().is_some() {
        return Err("Дождитесь окончания проверки файлов".into());
    }
    if state.backup.lock().unwrap().is_some() {
        return Err(crate::backup::BACKUP_RUNNING.into());
    }
    spawn_update(app, manifest, settings, Some(lyno_core::backup::BackupTrigger::AutoUpdate), |_| Ok(()))
}

/// Earlier released builds a player can switch to, newest first, without the
/// installed one. Read from the public history of the manifest: no token needed.
#[tauri::command]
pub async fn build_versions(app: AppHandle) -> CmdResult<Vec<PublishedBuild>> {
    let state = app.state::<AppState>();
    let settings = state.settings.lock().unwrap().clone();
    let installed = installed_manifest(&Instance::new(&settings.instance_dir)).map(|m| m.build_version);
    let repo = build_repo(&state)?;
    let builds = tauri::async_runtime::spawn_blocking(move || GitHub::new(&repo, "").published_builds())
        .await
        .map_err(err)?
        .map_err(|e| format!("Не удалось прочитать историю выпусков: {e}"))?;
    Ok(builds.into_iter().filter(|b| Some(&b.version) != installed.as_ref()).collect())
}

/// Installs an earlier released build like an update: its mods get that build's
/// packages (downloaded again unless cached), mods it doesn't have are removed.
/// Back to the fresh one is the usual update.
#[tauri::command]
pub async fn switch_build(app: AppHandle, commit: String) -> CmdResult<()> {
    let settings = app.state::<AppState>().settings.lock().unwrap().clone();
    if !settings.build() {
        return Err(NOT_BUILD.into());
    }
    if settings.author_mode {
        return Err(AUTHOR_MODE_NO_UPDATE.into());
    }
    if running_processes(&app.state::<AppState>()) != (false, false) {
        return Err("Закройте игру и Mod Organizer 2 перед сменой версии".into());
    }
    if app.state::<AppState>().verify.lock().unwrap().is_some() {
        return Err("Дождитесь окончания проверки файлов".into());
    }
    if app.state::<AppState>().backup.lock().unwrap().is_some() {
        return Err(crate::backup::BACKUP_RUNNING.into());
    }
    let repo = build_repo(&app.state::<AppState>())?;
    let text = tauri::async_runtime::spawn_blocking(move || GitHub::new(&repo, "").manifest_at(&commit, lyno_core::release::Channel::Release))
        .await
        .map_err(err)?
        .map_err(|e| format!("Не удалось загрузить эту версию: {e}"))?;
    let manifest = Manifest::from_json(&text).map_err(|e| format!("Эту версию лаунчер прочитать не может: {e}"))?;
    log::info!("player switches to build {}", manifest.build_version);
    spawn_update(app, manifest, settings, Some(lyno_core::backup::BackupTrigger::AutoSwitch), |_| Ok(()))
}

/// Installs `manifest` in the background; `done` runs after a successful
/// install, its error fails the update. Progress arrives as `update-progress`
/// events, the outcome as `update-finished`.
pub(crate) fn spawn_update(
    app: AppHandle,
    manifest: Manifest,
    settings: Settings,
    auto_backup: Option<lyno_core::backup::BackupTrigger>,
    done: impl FnOnce(&Instance) -> lyno_core::Result<()> + Send + 'static,
) -> CmdResult<()> {
    let state = app.state::<AppState>();
    if state.backup.lock().unwrap().is_some() {
        return Err(crate::backup::BACKUP_RUNNING.into());
    }
    let cancel = Arc::new(AtomicBool::new(false));
    {
        let mut slot = state.update.lock().unwrap();
        if slot.is_some() {
            return Err("Обновление уже идёт".into());
        }
        *slot = Some(cancel.clone());
    }
    clear_undo_for_instance(&state, &Instance::new(&settings.instance_dir));

    std::thread::spawn(move || {
        log::info!("update to build {} started", manifest.build_version);
        let result = run_update(&app, &manifest, &settings, auto_backup, &cancel).and_then(|()| done(&Instance::new(&settings.instance_dir)));
        *app.state::<AppState>().update.lock().unwrap() = None;
        let finished = match result {
            Ok(()) => {
                log::info!("update to build {} finished", manifest.build_version);
                Finished { ok: true, error: None }
            }
            Err(lyno_core::Error::Cancelled) => {
                log::info!("update cancelled");
                Finished { ok: false, error: None }
            }
            Err(e) => {
                log::error!("update failed: {e}");
                let error = match e {
                    lyno_core::Error::Download(_) => format!(
                        "Не удалось скачать сборку: {e}. Скачанное сохранено — следующее обновление продолжит с того же места."
                    ),
                    e => e.to_string(),
                };
                Finished { ok: false, error: Some(error) }
            }
        };
        let _ = app.emit("update-finished", finished);
    });
    Ok(())
}

fn run_update(
    app: &AppHandle,
    manifest: &Manifest,
    settings: &Settings,
    auto_backup: Option<lyno_core::backup::BackupTrigger>,
    cancel: &AtomicBool,
) -> lyno_core::Result<()> {
    let inst = Instance::new(&settings.instance_dir);
    let current = ModList::load(&inst.modlist_path(&manifest.profile)).unwrap_or_default();
    let state = match settings.author_mode {
        true => State::load(&install::state_path(&inst))?,
        false => install::load_state(&inst, manifest, &current)?,
    };
    let label = match &state.build_version {
        Some(v) if *v == manifest.build_version => "Перед восстановлением сборки".to_owned(),
        Some(_) => format!("Перед обновлением сборки до {}", manifest.build_version),
        None => "Перед установкой сборки".to_owned(),
    };
    snapshot(&inst, &manifest.profile, &label, false);
    if let Some(trigger) = auto_backup {
        let game = app.state::<AppState>().game();
        if let Ok(store) = crate::backup::store_for(app, &game.id) {
            let mut last_emit = std::time::Instant::now() - std::time::Duration::from_secs(1);
            crate::backup::run_auto_backup_if_needed(
                &store,
                &inst,
                game,
                settings,
                state.build_version.as_deref(),
                &manifest.build_version,
                trigger,
                cancel,
                &mut |event| {
                    let is_bytes = matches!(event, install::Event::Bytes { .. });
                    if !is_bytes || last_emit.elapsed().as_millis() >= 100 {
                        last_emit = std::time::Instant::now();
                        let _ = app.emit("update-progress", event);
                    }
                },
            )?;
        }
    }
    // The author's list is the build: going to another one switches its mods as that build has them.
    // Saved, since the installer reads the list again after renaming a folder of theirs.
    let current = match settings.author_mode {
        true => {
            let list = plan::as_published(manifest, &state, &current);
            list.save(&inst.modlist_path(&manifest.profile))?;
            list
        }
        false => current,
    };
    let plan = plan::plan(manifest, &state, &current);

    let downloader = Downloader::new();
    let installer = Installer { inst: &inst, game: app.state::<AppState>().game(), manifest, downloader: &downloader, cancel };
    let mut last_emit = std::time::Instant::now() - std::time::Duration::from_secs(1);
    installer.apply(&plan, &mut |event| {
        match &event {
            install::Event::Step { index, total, label } => log::info!("[{index}/{total}] {label}"),
            install::Event::Retry { attempt, delay_secs, error } => {
                log::warn!("{error}; attempt {attempt} in {delay_secs} s")
            }
            _ => {}
        }
        // Byte events arrive per chunk; throttle them for the UI.
        let is_bytes = matches!(event, install::Event::Bytes { .. });
        if !is_bytes || last_emit.elapsed().as_millis() >= 100 {
            last_emit = std::time::Instant::now();
            let _ = app.emit("update-progress", event);
        }
    })?;

    if let Some(dir) = settings.game_dir() {
        inst.set_game_path(dir)?;
    }
    let json = serde_json::to_string_pretty(manifest)?;
    let path = installed_manifest_path(&inst);
    std::fs::write(&path, json).map_err(|e| lyno_core::Error::Io { path, source: e })
}

#[tauri::command]
pub fn cancel_update(state: TauriState<'_, AppState>) {
    if let Some(flag) = state.update.lock().unwrap().as_ref() {
        flag.store(true, Ordering::Relaxed);
    }
}

/// Reads every file of the installed build and reports damaged mods. Progress
/// arrives as `verify-progress` events (same shape as `update-progress`);
/// `None` when cancelled.
#[tauri::command]
pub async fn verify_build(app: AppHandle) -> CmdResult<Option<verify::Report>> {
    let state = app.state::<AppState>();
    let settings = state.settings.lock().unwrap().clone();
    let inst = Instance::new(&settings.instance_dir);
    let installed = State::load(&install::state_path(&inst)).map_err(err)?;
    if installed.build_version.is_none() {
        return Err("Сборка не установлена".into());
    }
    let cancel = Arc::new(AtomicBool::new(false));
    {
        if state.update.lock().unwrap().is_some() {
            return Err("Дождитесь окончания обновления сборки".into());
        }
        if state.author_job.lock().unwrap().is_some() {
            return Err(AUTHOR_JOB_RUNNING.into());
        }
        if state.backup.lock().unwrap().is_some() {
            return Err(crate::backup::BACKUP_RUNNING.into());
        }
        let mut slot = state.verify.lock().unwrap();
        if slot.is_some() {
            return Err("Проверка уже идёт".into());
        }
        *slot = Some(cancel.clone());
    }

    log::info!("integrity check of build {:?} started", installed.build_version);
    let handle = app.clone();
    let game = app.state::<AppState>().game();
    let result = tauri::async_runtime::spawn_blocking(move || {
        let mut last_emit = std::time::Instant::now() - std::time::Duration::from_secs(1);
        verify::verify(&inst, game, &installed, &cancel, &mut |event| {
            let is_bytes = matches!(event, install::Event::Bytes { .. });
            if !is_bytes || last_emit.elapsed().as_millis() >= 100 {
                last_emit = std::time::Instant::now();
                let _ = handle.emit("verify-progress", event);
            }
        })
    })
    .await;
    *state.verify.lock().unwrap() = None;
    match result.map_err(err)? {
        Ok(report) => {
            log::info!(
                "integrity check: {} mod(s) checked, damaged: {:?}, changed settings: {:?}",
                report.checked,
                report.damaged,
                report.customized
            );
            Ok(Some(report))
        }
        Err(lyno_core::Error::Cancelled) => {
            log::info!("integrity check cancelled");
            Ok(None)
        }
        Err(e) => {
            log::error!("integrity check failed: {e}");
            Err(format!("Не удалось проверить файлы: {e}"))
        }
    }
}

#[tauri::command]
pub fn cancel_verify(state: TauriState<'_, AppState>) {
    if let Some(flag) = state.verify.lock().unwrap().as_ref() {
        flag.store(true, Ordering::Relaxed);
    }
}

/// Marks the selected mods (manifest ids) and, with `base`, MO2 itself for
/// download and starts an update that reinstalls them, keeping the player's
/// settings files unless `reset_settings`. A newer build, if there is one,
/// is installed along the way: repair works with the latest manifest.
#[tauri::command]
pub fn start_repair(app: AppHandle, ids: Vec<String>, base: bool, reset_settings: bool) -> CmdResult<()> {
    let state = app.state::<AppState>();
    if state.manifest.lock().unwrap().is_none() {
        return Err("Нет связи с GitHub: файлы для починки негде скачать".into());
    }
    if state.update.lock().unwrap().is_some() {
        return Err("Обновление уже идёт".into());
    }
    let settings = state.settings.lock().unwrap().clone();
    if settings.author_mode {
        return Err(AUTHOR_MODE_NO_UPDATE.into());
    }
    if running_processes(&app.state::<AppState>()) != (false, false) {
        return Err("Закройте игру и Mod Organizer 2 перед починкой".into());
    }
    let path = install::state_path(&Instance::new(&settings.instance_dir));
    let mut installed = State::load(&path).map_err(err)?;
    verify::mark(&mut installed, &ids, base, reset_settings);
    installed.save(&path).map_err(err)?;
    log::info!("repair: mods {ids:?}, base {base}, reset settings {reset_settings}");
    start_update(app)
}

/// The build never goes over the player's own MO2: it brings its own MO2 and config.
const NOT_BUILD: &str = "Выбран ваш Mod Organizer 2, а сборка ставится в свою папку: выберите её в настройках";

/// The game and MO2 write into the instance being packed.
const AUTHOR_JOB_RUNNING: &str = "Идёт сборка или публикация выпуска: дождитесь окончания";

/// Both would undo the author's work: an update takes mods it doesn't know
/// for the player's, a repair downloads edited mods again.
const AUTHOR_MODE_NO_UPDATE: &str =
    "В режиме автора обновление и починка выключены: они откатили бы ваши правки модов. \
     Выключите режим автора в настройках, если нужно поставить опубликованную версию.";

/// Switches a non-core build mod on or off in the player's `modlist.txt`.
/// MO2 keeps the list in memory and writes it back on exit, so it must be closed.
#[tauri::command]
pub fn set_mod_enabled(state: TauriState<'_, AppState>, id: String, enabled: bool) -> CmdResult<bool> {
    if state.update.lock().unwrap().is_some() {
        return Err("Дождитесь окончания обновления сборки".into());
    }
    if state.backup.lock().unwrap().is_some() {
        return Err(crate::backup::BACKUP_RUNNING.into());
    }
    if running_processes(&state) != (false, false) {
        return Err("Закройте игру и Mod Organizer 2, чтобы включать и выключать моды".into());
    }
    let settings = state.settings.lock().unwrap().clone();
    let inst = Instance::new(&settings.instance_dir);
    not_in_coop(&inst)?;
    let cached = state.manifest.lock().unwrap().clone();
    let manifest = cached
        .clone()
        .or_else(|| installed_manifest(&inst))
        .ok_or("Сборка не установлена")?;
    let state_file = install::state_path(&inst);
    let mut installed = State::load(&state_file).map_err(err)?;
    if !installed.mods.contains_key(&id) {
        if !enabled {
            if installed.picked.remove(&id) {
                installed.save(&state_file).map_err(err)?;
            }
            return Ok(false);
        }
        if cached.is_none() {
            return Err("Нет связи с GitHub: мод ещё не скачан".into());
        }
        plan::request_enable(&manifest, &mut installed, &id).map_err(err)?;
        installed.save(&state_file).map_err(err)?;
        log::info!("mod {id} queued for download and enable");
        return Ok(true);
    }
    let path = inst.modlist_path(&profile(&inst));
    let mut list = ModList::load(&path).map_err(err)?;
    plan::set_enabled(&manifest, &installed, &mut list, &id, enabled).map_err(|e| {
        log::warn!("set_mod_enabled {id}: {e}");
        e.to_string()
    })?;
    let folder = installed.mods.get(&id).map_or(id.as_str(), |m| m.folder.as_str()).to_owned();
    let prof = profile(&inst);
    let before = std::fs::read_to_string(&path).ok();
    snapshot(&inst, &prof, &switch_label(&folder, enabled), true);
    list.save(&path).map_err(err)?;
    let undo_label = format!("{} «{folder}»", if enabled { "Включение" } else { "Выключение" });
    push_modlist_undo(&state, &inst, &prof, undo_label, before);
    log::info!("mod {id} {}", if enabled { "enabled" } else { "disabled" });
    Ok(false)
}

/// The player's picks in the install wizard. Returns whether the build now has something to
/// download: the wizard then starts the update, which brings the picked mods in.
#[tauri::command]
pub fn apply_install_wizard(state: TauriState<'_, AppState>, answers: lyno_core::wizard::Answers) -> CmdResult<bool> {
    let inst = editable(&state)?;
    let settings = state.settings.lock().unwrap().clone();
    if !settings.build() {
        return Err(NOT_BUILD.into());
    }
    if settings.author_mode {
        return Err(AUTHOR_MODE_NO_UPDATE.into());
    }
    let manifest = state.manifest.lock().unwrap().clone().ok_or("Сначала нужно загрузить манифест сборки")?;
    let path = inst.modlist_path(&manifest.profile);
    let mut list = ModList::load(&path).unwrap_or_default();
    let mut installed = install::load_state(&inst, &manifest, &list).map_err(err)?;
    lyno_core::wizard::apply(&manifest, &mut installed, &mut list, &answers).map_err(|e| match e {
        lyno_core::Error::Manifest(message) => message,
        e => e.to_string(),
    })?;
    if path.is_file() {
        snapshot(&inst, &manifest.profile, "Перед выбором в мастере установки", false);
        list.save(&path).map_err(err)?;
    }
    installed.save(&install::state_path(&inst)).map_err(err)?;
    clear_undo_for_instance(&state, &inst);
    log::info!("install wizard: {} question(s) answered", answers.questions.len());
    Ok(!plan::plan(&manifest, &installed, &list).actions.is_empty())
}

/// The pictures of the build's install wizard, downloaded once.
#[tauri::command]
pub async fn setup_images(app: AppHandle) -> CmdResult<std::collections::HashMap<String, String>> {
    let state = app.state::<AppState>();
    let settings = state.settings.lock().unwrap().clone();
    let inst = Instance::new(&settings.instance_dir);
    let Some(setup) = state.manifest.lock().unwrap().clone().or_else(|| installed_manifest(&inst)).and_then(|m| m.setup) else {
        return Ok(Default::default());
    };
    tauri::async_runtime::spawn_blocking(move || lyno_core::wizard::images(&inst, &Downloader::new(), &setup))
        .await
        .map_err(err)?
        .map_err(|e| format!("Не удалось загрузить картинки мастера: {e}"))
}

fn build_fomod(state: &AppState, id: &str) -> CmdResult<(Instance, Manifest, lyno_core::fomod::Installer, std::collections::HashMap<String, String>)> {
    let settings = state.settings.lock().unwrap().clone();
    let inst = Instance::new(&settings.instance_dir);
    let manifest = state.manifest.lock().unwrap().clone().or_else(|| installed_manifest(&inst)).ok_or("Сборка не установлена")?;
    let spec = manifest.mod_specs().find(|m| m.id == id).ok_or("Этого мода нет в сборке")?;
    let (installer, images) = lyno_core::wizard::fomod_config(&inst, &Downloader::new(), spec)
        .map_err(|e| format!("Не удалось загрузить установщик мода: {e}"))?;
    Ok((inst, manifest, installer, images))
}

/// The FOMOD installer of a build mod for the install wizard, at `choice` (the one picked in the
/// wizard so far), else at the mod's current choice.
#[tauri::command]
pub async fn wizard_fomod(app: AppHandle, id: String, choice: Option<String>) -> CmdResult<crate::nexus::FomodWizard> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppState>();
        let (inst, manifest, installer, images) = build_fomod(&state, &id)?;
        let installed = State::load(&install::state_path(&inst)).map_err(err)?;
        let spec = manifest.mod_specs().find(|m| m.id == id).expect("build_fomod found it");
        let choice = choice.as_deref().or_else(|| plan::fomod_choice(spec, &installed));
        let previous = choice.and_then(lyno_core::fomod::decode_saved).map(|s| installer.restore(&s));
        let ev = installer.evaluate(&previous.clone().unwrap_or_default(), &mod_install::file_states(&inst, &manifest.profile));
        Ok(crate::nexus::FomodWizard { outline: installer.outline(), images, previous, state: ev })
    })
    .await
    .map_err(err)?
}

#[tauri::command]
pub async fn wizard_fomod_eval(app: AppHandle, id: String, selection: lyno_core::fomod::Selection) -> CmdResult<lyno_core::fomod::Evaluated> {
    tauri::async_runtime::spawn_blocking(move || {
        let (inst, manifest, installer, _) = build_fomod(&app.state::<AppState>(), &id)?;
        Ok(installer.evaluate(&selection, &mod_install::file_states(&inst, &manifest.profile)))
    })
    .await
    .map_err(err)?
}

/// The wizard's FOMOD pick as the choice `apply_install_wizard` takes.
#[tauri::command]
pub async fn wizard_fomod_choice(app: AppHandle, id: String, selection: lyno_core::fomod::Selection) -> CmdResult<String> {
    tauri::async_runtime::spawn_blocking(move || {
        let (inst, manifest, installer, _) = build_fomod(&app.state::<AppState>(), &id)?;
        let ev = installer.evaluate(&selection, &mod_install::file_states(&inst, &manifest.profile));
        if let Some(step) = ev.valid.iter().position(|v| !v) {
            return Err(format!("Шаг «{}»: выберите варианты", installer.steps[step].name));
        }
        Ok(lyno_core::fomod::encode_saved(&installer.save(&ev)))
    })
    .await
    .map_err(err)?
}

#[tauri::command]
pub fn remove_build_mod(state: TauriState<'_, AppState>, id: String) -> CmdResult<()> {
    let inst = editable(&state)?;
    let manifest = state.manifest.lock().unwrap().clone().or_else(|| installed_manifest(&inst)).ok_or("Сборка не установлена")?;
    let prof = profile(&inst);
    let label_name = manifest.mod_specs().find(|m| m.id == id).map_or(id.as_str(), |m| m.title.as_deref().unwrap_or(&m.name)).to_owned();
    snapshot(&inst, &prof, &format!("Перед удалением «{label_name}»"), true);
    let op = undo::trash_remove_build_mod(&inst, &manifest, &id).map_err(|e| {
        log::error!("remove build mod {id}: {e}");
        match e {
            lyno_core::Error::Manifest(message) => message,
            e => format!("Не удалось удалить мод: {e}"),
        }
    })?;
    push_undo(&state, &inst, &prof, undo::Action::single(format!("Удаление «{label_name}»"), op));
    log::info!("removed build mod {id}");
    Ok(())
}

#[tauri::command]
pub fn restore_build_mod(state: TauriState<'_, AppState>, id: String) -> CmdResult<()> {
    let inst = editable(&state)?;
    let state_file = install::state_path(&inst);
    let was_removed = State::load(&state_file).map_err(err)?.removed.contains(&id);
    install::restore_mod(&inst, &id).map_err(err)?;
    let manifest = state.manifest.lock().unwrap().clone().or_else(|| installed_manifest(&inst));
    if manifest.as_ref().and_then(|m| m.mod_specs().find(|s| s.id == id)).is_some_and(|s| !s.enabled) {
        let mut st = State::load(&state_file).map_err(err)?;
        if st.picked.insert(id.clone()) {
            st.save(&state_file).map_err(err)?;
        }
    }
    if was_removed {
        let prof = profile(&inst);
        let label_name = manifest
            .as_ref()
            .and_then(|m| m.mod_specs().find(|s| s.id == id))
            .map_or(id.as_str(), |s| s.title.as_deref().unwrap_or(&s.name))
            .to_owned();
        push_undo(&state, &inst, &prof, undo::Action::single(format!("Возврат «{label_name}»"), undo::Op::RestoreBuildMod { id: id.clone(), was_removed }));
    }
    log::info!("restored build mod {id}");
    Ok(())
}

/// A row of the player's own mods, in MO2's order.
#[derive(Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum UserRow {
    Separator { title: String, color: Option<String> },
    #[serde(rename_all = "camelCase")]
    Mod {
        name: String,
        enabled: bool,
        version: Option<String>,
        nexus_url: Option<String>,
        /// Among the build's: under this build entry (a mod's folder or a separator's), after
        /// the player's mods already there; `""`: above every build entry.
        /// `None`: under `LYNO USER MODS`.
        after: Option<String>,
        /// The player's version of this optional build mod (manifest id): `restore_build_mod`
        /// brings the build's back over it.
        build_id: Option<String>,
    },
}

#[tauri::command]
pub async fn user_mods(app: AppHandle) -> CmdResult<Vec<UserRow>> {
    let state = app.state::<AppState>();
    let game = state.game();
    let settings = state.settings.lock().unwrap().clone();
    let cached_manifest = match settings.author_mode {
        true => None,
        false => state.manifest.lock().unwrap().clone(),
    };
    tauri::async_runtime::spawn_blocking(move || {
        let inst = Instance::new(&settings.instance_dir);
        let cache = crate::cache::disk();
        let path = inst.modlist_path(&profile(&inst));
        if !path.is_file() {
            return Ok(Vec::new());
        }
        let list = cache.modlist(&path).map_err(err)?;
        let installed = cache.state(&inst).map_err(err)?;
        let has_build = settings.build() && installed.build_version.is_some();
        let (build, user) = match has_build {
            true => {
                let (build, user) = lyno_core::publish::split_user_section(&list);
                (build, user.get(1..).unwrap_or_default())
            }
            false => (&[][..], &list.entries[..]),
        };
        let manifest = match settings.author_mode {
            true => None,
            false => cached_manifest.map(Arc::new).or_else(|| cache.installed_manifest(&inst)),
        };
        let removed_by_name: std::collections::HashMap<&str, &str> = manifest
            .as_deref()
            .map(|m| {
                m.mod_specs()
                    .filter(|s| plan::is_removed(s, &installed))
                    .map(|s| (s.name.as_str(), s.id.as_str()))
                    .collect()
            })
            .unwrap_or_default();
        let row = |e: &Entry, after: Option<String>| {
            let meta_path = inst.mods_dir().join(&e.name).join("meta.ini");
            let meta = cache.meta(&meta_path);
            match e.separator_title() {
                Some(title) => UserRow::Separator { title: title.to_owned(), color: meta.color },
                None => {
                    let game = meta.nexus_game(game);
                    UserRow::Mod {
                        name: e.name.clone(),
                        enabled: e.state == EntryState::Enabled,
                        version: meta.version,
                        nexus_url: meta.mod_id.map(|id| format!("https://www.nexusmods.com/{game}/mods/{id}")),
                        after,
                        build_id: removed_by_name.get(e.name.as_str()).map(|&id| id.to_owned()),
                    }
                }
            }
        };
        let mut rows = Vec::new();
        if let Some(manifest) = manifest.as_deref().filter(|_| !build.is_empty()) {
            let ownership = plan::Ownership::new(manifest, &installed);
            let mut anchor = String::new();
            for e in build.iter().filter(|e| e.state != EntryState::Unmanaged) {
                if !e.is_separator() && ownership.is_players(e) {
                    rows.push(row(e, Some(anchor.clone())));
                } else {
                    anchor = e.name.clone();
                }
            }
        }
        rows.extend(user.iter().filter(|e| e.state != EntryState::Unmanaged).map(|e| row(e, None)));
        Ok(rows)
    })
    .await
    .map_err(err)?
}

/// A folder as the list shows it: a separator by its title.
fn shown(folder: &str) -> String {
    let e = Entry::enabled(folder);
    e.separator_title().unwrap_or(folder).to_owned()
}

fn switch_label(folder: &str, enabled: bool) -> String {
    format!("Перед {} «{folder}»", if enabled { "включением" } else { "выключением" })
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ModSwitch {
    id: Option<String>,
    folder: String,
    enabled: bool,
}

#[tauri::command]
pub async fn set_mods_enabled(app: AppHandle, changes: Vec<ModSwitch>) -> CmdResult<bool> {
    if changes.is_empty() {
        return Ok(false);
    }
    let state = app.state::<AppState>();
    if state.update.lock().unwrap().is_some() {
        return Err("Дождитесь окончания обновления сборки".into());
    }
    if state.backup.lock().unwrap().is_some() {
        return Err(crate::backup::BACKUP_RUNNING.into());
    }
    let settings = state.settings.lock().unwrap().clone();
    let cached_manifest = state.manifest.lock().unwrap().clone();
    let game_proc = state.game().detect.process_name().to_owned();
    let app_handle = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        if process_running_pair(&game_proc) != (false, false) {
            return Err("Закройте игру и Mod Organizer 2, чтобы включать и выключать моды".into());
        }
        let inst = Instance::new(&settings.instance_dir);
        not_in_coop(&inst)?;
        let prof = profile(&inst);
        let path = inst.modlist_path(&prof);
        let before = std::fs::read_to_string(&path).ok();
        let mut list = ModList::load(&path).map_err(err)?;
        let state_file = install::state_path(&inst);
        let mut installed = State::load(&state_file).map_err(err)?;
        let need_manifest = !settings.author_mode && changes.iter().any(|c| c.id.is_some());
        let has_remote = cached_manifest.is_some();
        let manifest = if need_manifest {
            Some(cached_manifest.or_else(|| installed_manifest(&inst)).ok_or("Сборка не установлена")?)
        } else {
            None
        };
        let mut state_dirty = false;
        let mut list_dirty = false;
        let mut needs_install = false;
        for change in &changes {
            if let (false, Some(id)) = (settings.author_mode, change.id.as_deref()) {
                if !installed.mods.contains_key(id) {
                    if change.enabled {
                        if !has_remote {
                            return Err("Нет связи с GitHub: мод ещё не скачан".into());
                        }
                        plan::request_enable(manifest.as_ref().unwrap(), &mut installed, id).map_err(err)?;
                        state_dirty = true;
                        needs_install = true;
                    } else if installed.picked.remove(id) {
                        state_dirty = true;
                    }
                    continue;
                }
                plan::set_enabled(manifest.as_ref().unwrap(), &installed, &mut list, id, change.enabled).map_err(|e| {
                    log::warn!("set_mod_enabled {id}: {e}");
                    e.to_string()
                })?;
                list_dirty = true;
            } else {
                let entry = list
                    .entries
                    .iter_mut()
                    .find(|e| {
                        e.name == change.folder
                            && !e.is_separator()
                            && e.state != EntryState::Unmanaged
                            && (settings.author_mode || !installed.is_managed_folder(&e.name))
                    })
                    .ok_or("Это не ваш мод: моды сборки включаются в её списке")?;
                entry.state = if change.enabled { EntryState::Enabled } else { EntryState::Disabled };
                list_dirty = true;
            }
        }
        if state_dirty {
            installed.save(&state_file).map_err(err)?;
        }
        if list_dirty {
            let label = match changes.as_slice() {
                [one] => switch_label(&one.folder, one.enabled),
                many => format!(
                    "Перед {} {} модов",
                    if many[0].enabled { "включением" } else { "выключением" },
                    many.len()
                ),
            };
            let undo_label = match changes.as_slice() {
                [one] => format!("{} «{}»", if one.enabled { "Включение" } else { "Выключение" }, one.folder),
                many => format!("{} {} модов", if many[0].enabled { "Включение" } else { "Выключение" }, many.len()),
            };
            snapshot(&inst, &prof, &label, true);
            list.save(&path).map_err(err)?;
            push_modlist_undo(&app_handle.state::<AppState>(), &inst, &prof, undo_label, before);
        }
        Ok(needs_install)
    })
    .await
    .map_err(err)?
}

#[tauri::command]
pub fn set_user_mod_enabled(state: TauriState<'_, AppState>, folder: String, enabled: bool) -> CmdResult<()> {
    if state.update.lock().unwrap().is_some() {
        return Err("Дождитесь окончания обновления сборки".into());
    }
    if state.backup.lock().unwrap().is_some() {
        return Err(crate::backup::BACKUP_RUNNING.into());
    }
    if running_processes(&state) != (false, false) {
        return Err("Закройте игру и Mod Organizer 2, чтобы включать и выключать моды".into());
    }
    let settings = state.settings.lock().unwrap().clone();
    let inst = Instance::new(&settings.instance_dir);
    not_in_coop(&inst)?;
    let prof = profile(&inst);
    let path = inst.modlist_path(&prof);
    let before = std::fs::read_to_string(&path).ok();
    let mut list = ModList::load(&path).map_err(err)?;
    let installed = State::load(&install::state_path(&inst)).map_err(err)?;
    let entry = list
        .entries
        .iter_mut()
        .find(|e| e.name == folder && !e.is_separator() && e.state != EntryState::Unmanaged && (settings.author_mode || !installed.is_managed_folder(&e.name)))
        .ok_or("Это не ваш мод: моды сборки включаются в её списке")?;
    entry.state = if enabled { EntryState::Enabled } else { EntryState::Disabled };
    snapshot(&inst, &prof, &switch_label(&folder, enabled), true);
    list.save(&path).map_err(err)?;
    let undo_label = format!("{} «{folder}»", if enabled { "Включение" } else { "Выключение" });
    push_modlist_undo(&state, &inst, &prof, undo_label, before);
    log::info!("user mod {folder:?} {}", if enabled { "enabled" } else { "disabled" });
    Ok(())
}

#[tauri::command]
pub fn open_user_mod_folder(state: TauriState<'_, AppState>, folder: String) -> CmdResult<()> {
    if folder.contains(['/', '\\']) || folder == ".." {
        return Err("Непонятная папка".into());
    }
    let inst = Instance::new(&state.settings.lock().unwrap().instance_dir);
    open_dir(&inst.mods_dir().join(folder))
}

fn check_own_mod(inst: &Instance, author: bool, folder: &str) -> CmdResult<()> {
    if folder.is_empty() || folder.contains(['/', '\\']) || folder == ".." || !inst.mods_dir().join(folder).is_dir() {
        return Err("Мод не найден".into());
    }
    if folder == Entry::separator(plan::USER_SEPARATOR).name {
        return Err("Этот разделитель отделяет ваши моды от сборки: его менять нельзя".into());
    }
    if !author && State::load(&install::state_path(inst)).map_err(err)?.is_managed_folder(folder) {
        return Err("Это мод сборки: его можно только выключить".into());
    }
    if !author && Entry::enabled(folder).is_separator() {
        let list = ModList::load(&inst.modlist_path(&profile(inst))).map_err(err)?;
        if !mod_install::is_users(&list, install::has_build(inst), folder) {
            return Err("Это разделитель сборки: его можно поменять только в её списке".into());
        }
    }
    Ok(())
}

fn own_mod(state: &AppState, folder: &str) -> CmdResult<Instance> {
    let inst = editable(state)?;
    let author = state.settings.lock().unwrap().author_mode;
    check_own_mod(&inst, author, folder)?;
    Ok(inst)
}

/// The instance, once nothing else writes `modlist.txt`: MO2 keeps the list in
/// memory and writes it back on exit, an update rewrites it.
fn editable(state: &AppState) -> CmdResult<Instance> {
    if state.update.lock().unwrap().is_some() {
        return Err("Дождитесь окончания обновления сборки".into());
    }
    if state.backup.lock().unwrap().is_some() {
        return Err(crate::backup::BACKUP_RUNNING.into());
    }
    if running_processes(state) != (false, false) {
        return Err("Закройте игру и Mod Organizer 2, чтобы менять моды".into());
    }
    let inst = Instance::new(&state.settings.lock().unwrap().instance_dir);
    not_in_coop(&inst)?;
    Ok(inst)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoryRow {
    id: u64,
    label: String,
    more: u32,
    build: Option<String>,
    diff: history::Diff,
    /// Why it can't come back.
    blocked: Option<String>,
}

/// A list from before a build update holds the old build's section: going back to it would
/// undo the update in the list only. The author's list is theirs, the player's own MO2 too.
fn snapshot_blocked(build_instance: bool, snapshot: &history::Snapshot, installed: &State) -> Option<String> {
    let other = build_instance && snapshot.build != installed.build_version;
    other.then(|| match &snapshot.build {
        Some(v) => format!("Список сборки {v}: после обновления сборки его не вернуть"),
        None => "Список до установки сборки: его не вернуть".to_owned(),
    })
}

#[tauri::command]
pub async fn modlist_history(app: AppHandle) -> CmdResult<Vec<HistoryRow>> {
    let settings = app.state::<AppState>().settings.lock().unwrap().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let inst = Instance::new(&settings.instance_dir);
        let cache = crate::cache::disk();
        let profile = profile(&inst);
        let current = cache.modlist(&inst.modlist_path(&profile)).unwrap_or_else(|_| Arc::new(ModList::default()));
        let installed = cache.state(&inst).unwrap_or_else(|_| Arc::new(State::default()));
        let build = installed.build_version.is_some() && !settings.author_mode;
        let snaps = history::list(&inst, &profile);
        let diffs = history::diff_all(&inst, &snaps, &current);
        Ok(snaps
            .into_iter()
            .zip(diffs)
            .map(|(s, diff)| HistoryRow {
                blocked: snapshot_blocked(build, &s, &installed),
                diff,
                id: s.id,
                label: s.label,
                more: s.more,
                build: s.build,
            })
            .collect())
    })
    .await
    .map_err(err)?
}

/// Puts a snapshot's order and on/off back; the list before that becomes a snapshot itself.
#[tauri::command]
pub fn modlist_restore(state: TauriState<'_, AppState>, id: u64) -> CmdResult<()> {
    let inst = editable(&state)?;
    let author = state.settings.lock().unwrap().author_mode;
    let profile = profile(&inst);
    let installed = State::load(&install::state_path(&inst)).map_err(err)?;
    let build = install::has_build(&inst) && !author;
    let snap = history::list(&inst, &profile).into_iter().find(|s| s.id == id).ok_or("Этого снимка уже нет")?;
    if let Some(why) = snapshot_blocked(build, &snap, &installed) {
        return Err(why);
    }
    let manifest = build.then(|| installed_manifest(&inst)).flatten();
    if build && manifest.is_none() {
        return Err("Сборка не установлена".into());
    }
    let path = inst.modlist_path(&profile);
    let before = std::fs::read_to_string(&path).ok();
    let list = history::restored(&inst, &profile, id, manifest.as_ref().map(|m| (m, &installed))).map_err(err)?;
    snapshot(&inst, &profile, "Перед возвратом списка", false);
    list.save(&path).map_err(err)?;
    push_modlist_undo(&state, &inst, &profile, format!("Возврат списка ({})", snap.label), before);
    log::info!("modlist of {profile:?} restored to snapshot {id} ({:?})", snap.label);
    Ok(())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UndoResult {
    label: Option<String>,
    status: undo::UndoStatus,
}

#[tauri::command]
pub fn modlist_undo_status(state: TauriState<'_, AppState>) -> undo::UndoStatus {
    let dir = state.settings.lock().unwrap().instance_dir.clone();
    let inst = Instance::new(&dir);
    let prof = profile(&inst);
    state
        .undo
        .lock()
        .unwrap()
        .get(&(dir, prof))
        .map_or_else(undo::UndoStatus::default, undo::Stack::status)
}

async fn run_undo_step(app: AppHandle, is_redo: bool) -> CmdResult<UndoResult> {
    let state = app.state::<AppState>();
    let inst = editable(&state)?;
    let author = state.settings.lock().unwrap().author_mode;
    let app_handle = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let prof = profile(&inst);
        let build = install::has_build(&inst) && !author;
        let manifest = build.then(|| installed_manifest(&inst)).flatten();
        if build && manifest.is_none() {
            return Err("Сборка не установлена".into());
        }
        let state = app_handle.state::<AppState>();
        let mut map = state.undo.lock().unwrap();
        let key = (inst.root().to_path_buf(), prof.clone());
        let Some(stack) = map.get_mut(&key) else {
            return Ok(UndoResult { label: None, status: undo::UndoStatus::default() });
        };
        let label = if is_redo {
            stack.redo(&inst, manifest.as_ref())
        } else {
            stack.undo(&inst, manifest.as_ref())
        }
        .map_err(|e| match e {
            lyno_core::Error::Manifest(message) => message,
            e => e.to_string(),
        })?;
        let status = stack.status();
        if let Some(ref l) = label {
            log::info!("{} in {prof:?}: {l}", if is_redo { "redo" } else { "undo" });
        }
        Ok(UndoResult { label, status })
    })
    .await
    .map_err(err)?
}

#[tauri::command]
pub async fn modlist_undo(app: AppHandle) -> CmdResult<UndoResult> {
    run_undo_step(app, false).await
}

#[tauri::command]
pub async fn modlist_redo(app: AppHandle) -> CmdResult<UndoResult> {
    run_undo_step(app, true).await
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BisectView {
    total: usize,
    suspects: usize,
    kept: Vec<String>,
    enabled: Vec<String>,
    check: Option<bisect::Check>,
    step: usize,
    steps_left: u32,
    outcome: Option<bisect::Outcome>,
    off: Vec<String>,
    can_back: bool,
    benchmark: bool,
    fps: bisect::Fps,
    detected_fps: Option<f64>,
    phase: bisect::Phase,
    categories_total: usize,
    enabled_categories: Vec<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BisectStatus {
    session: Option<BisectView>,
    benchmark: bool,
    candidates: Vec<String>,
    category_count: usize,
}

fn now_ms() -> u64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_millis() as u64)
}

fn bisect_view(s: &bisect::Session, detected_fps: Option<f64>) -> BisectView {
    let enabled = s.enabled().unwrap_or_default();
    let now = &s.now;
    let enabled_categories = if now.phase == bisect::Phase::Categories {
        s.categories
            .iter()
            .filter(|(_, mods)| mods.iter().any(|m| enabled.contains(m.as_str())))
            .map(|(cat, _)| cat.clone())
            .collect()
    } else {
        vec![]
    };
    BisectView {
        total: s.pool.len(),
        suspects: now.bug - now.clean.unwrap_or(0).min(now.bug),
        kept: now.kept.clone(),
        enabled: s.pool.iter().filter(|m| enabled.contains(m.as_str())).cloned().collect(),
        check: s.check(),
        step: s.past.len() + 1,
        steps_left: s.steps_left(),
        outcome: now.outcome.clone(),
        off: s.off.clone(),
        can_back: !s.past.is_empty(),
        benchmark: s.benchmark,
        fps: now.fps.clone(),
        detected_fps,
        phase: now.phase.clone(),
        categories_total: s.categories.len(),
        enabled_categories,
    }
}

pub(crate) fn known_folder(app: &AppHandle, name: &str) -> Option<PathBuf> {
    let paths = app.path();
    match name {
        "home" => paths.home_dir().ok(),
        "appdata" => paths.data_dir().ok(),
        "localappdata" => paths.local_data_dir().ok(),
        "documents" => paths.document_dir().ok(),
        _ => None,
    }
}

fn benchmark_result(app: &AppHandle, s: &bisect::Session) -> Option<f64> {
    let started = s.run_started?;
    let bench = app.state::<AppState>().game().benchmark.as_ref()?;
    let dir = bench.results_dir(|n| known_folder(app, n))?;
    bisect::benchmark_fps(bench, &dir, std::time::UNIX_EPOCH + std::time::Duration::from_millis(started))
}

fn bisect_session(inst: &Instance) -> CmdResult<bisect::Session> {
    bisect::load(inst).ok_or_else(|| "Поиск сломанного мода не идёт".to_owned())
}

fn bisect_apply(inst: &Instance, s: &bisect::Session) -> CmdResult<()> {
    if s.enabled().is_some() {
        let path = inst.modlist_path(&s.profile);
        let mut list = ModList::load(&path).map_err(err)?;
        s.apply(&mut list);
        list.save(&path).map_err(err)?;
    }
    bisect::save(inst, s).map_err(err)
}

fn bisect_protected(inst: &Instance) -> CmdResult<(bisect::Graph, std::collections::HashSet<String>)> {
    let installed = State::load(&install::state_path(inst)).map_err(err)?;
    Ok(match installed_manifest(inst) {
        Some(m) => {
            let graph = bisect::graph(&m, &installed);
            let protected = bisect::protected(&m, &installed, &graph);
            (graph, protected)
        }
        None => Default::default(),
    })
}

#[tauri::command]
pub fn bisect_status(app: AppHandle) -> CmdResult<BisectStatus> {
    let state = app.state::<AppState>();
    let inst = Instance::new(&state.settings.lock().unwrap().instance_dir);
    let benchmark = state.game().benchmark.is_some();
    if let Some(s) = bisect::load(&inst) {
        let detected = benchmark_result(&app, &s);
        return Ok(BisectStatus { session: Some(bisect_view(&s, detected)), benchmark, candidates: vec![], category_count: 0 });
    }
    let list = ModList::load(&inst.modlist_path(&profile(&inst))).unwrap_or_default();
    let (_, protected) = bisect_protected(&inst)?;
    let category_count = bisect::category_count(&list, &protected);
    let candidates =
        list.mods().filter(|e| e.state == EntryState::Enabled && !protected.contains(&e.name)).map(|e| e.name.clone()).collect();
    Ok(BisectStatus { session: None, benchmark, candidates, category_count })
}

#[tauri::command]
pub fn bisect_start(app: AppHandle, benchmark: bool, by_category: bool, keep: Vec<String>) -> CmdResult<BisectView> {
    let state = app.state::<AppState>();
    let inst = editable(&state)?;
    if bisect::load(&inst).is_some() {
        return Err("Поиск сломанного мода уже идёт".into());
    }
    let profile = profile(&inst);
    let original = std::fs::read_to_string(inst.modlist_path(&profile)).map_err(err)?;
    let (graph, mut protected) = bisect_protected(&inst)?;
    protected.extend(keep);
    let mut session = bisect::Session::start(&profile, &original, &protected, &graph, benchmark, by_category).map_err(err)?;
    if session.benchmark && session.check().is_some() {
        session.run_started = Some(now_ms());
    }
    snapshot(&inst, &profile, "Перед поиском сломанного мода", false);
    bisect_apply(&inst, &session)?;
    log::info!(
        "bisect started in {profile:?}: {} suspect(s), {} kept, benchmark {benchmark}, by_category {by_category}",
        session.pool.len(),
        protected.len()
    );
    Ok(bisect_view(&session, None))
}

fn bisect_step(app: &AppHandle, change: impl FnOnce(&mut bisect::Session) -> CmdResult<()>) -> CmdResult<BisectView> {
    let inst = editable(&app.state::<AppState>())?;
    let mut session = bisect_session(&inst)?;
    change(&mut session)?;
    session.run_started = (session.benchmark && session.check().is_some()).then(now_ms);
    bisect_apply(&inst, &session)?;
    log::info!("bisect step {}: {:?}, {:?}", session.past.len() + 1, session.check(), session.now.outcome);
    Ok(bisect_view(&session, None))
}

#[tauri::command]
pub fn bisect_answer(app: AppHandle, verdict: bisect::Verdict) -> CmdResult<BisectView> {
    bisect_step(&app, |s| {
        s.answer(verdict);
        Ok(())
    })
}

#[tauri::command]
pub fn bisect_back(app: AppHandle) -> CmdResult<BisectView> {
    bisect_step(&app, |s| {
        s.back();
        Ok(())
    })
}

#[tauri::command]
pub fn bisect_next_round(app: AppHandle) -> CmdResult<BisectView> {
    bisect_step(&app, |s| s.next_round().map_err(err))
}

#[tauri::command]
pub fn bisect_measure(app: AppHandle, fps: Option<f64>) -> CmdResult<BisectView> {
    let fps = match fps {
        Some(v) if v.is_finite() && v > 0.0 => v,
        Some(_) => return Err("Введите положительное число FPS".into()),
        None => {
            let inst = Instance::new(&app.state::<AppState>().settings.lock().unwrap().instance_dir);
            benchmark_result(&app, &bisect_session(&inst)?)
                .ok_or("Результата бенчмарка нет: запустите бенчмарк в игре или введите FPS вручную")?
        }
    };
    bisect_step(&app, |s| {
        s.measure(fps);
        Ok(())
    })
}

#[tauri::command]
pub fn bisect_finish(state: TauriState<'_, AppState>, disable: bool) -> CmdResult<Vec<String>> {
    let inst = editable(&state)?;
    let session = bisect_session(&inst)?;
    let author = state.settings.lock().unwrap().author_mode;
    let installed = State::load(&install::state_path(&inst)).map_err(err)?;
    let manifest = (install::has_build(&inst) && !author).then(|| installed_manifest(&inst)).flatten();
    let mut list = history::fit(&inst, &session.profile, &session.original, manifest.as_ref().map(|m| (m, &installed))).map_err(err)?;
    let off = if disable { session.disable_found(&mut list) } else { vec![] };
    list.save(&inst.modlist_path(&session.profile)).map_err(err)?;
    bisect::clear(&inst).map_err(err)?;
    clear_undo_for_instance(&state, &inst);
    log::info!("bisect finished in {:?}, switched off {off:?}", session.profile);
    Ok(off)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeleteItem {
    id: Option<String>,
    folder: String,
    label: Option<String>,
}

#[tauri::command]
pub async fn delete_mod(app: AppHandle, folder: String) -> CmdResult<()> {
    let state = app.state::<AppState>();
    let inst = own_mod(&state, &folder)?;
    let app_handle = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let prof = profile(&inst);
        let name = shown(&folder);
        snapshot(&inst, &prof, &format!("Перед удалением «{name}»"), true);
        let op = undo::trash_remove(&inst, &folder).map_err(|e| {
            log::error!("delete mod {folder:?}: {e}");
            format!("Не удалось удалить мод: {e}")
        })?;
        push_undo(&app_handle.state::<AppState>(), &inst, &prof, undo::Action::single(format!("Удаление «{name}»"), op));
        log::info!("deleted mod {folder:?}");
        Ok(())
    })
    .await
    .map_err(err)?
}

#[tauri::command]
pub async fn delete_mods(app: AppHandle, items: Vec<DeleteItem>) -> CmdResult<()> {
    if items.is_empty() {
        return Ok(());
    }
    let state = app.state::<AppState>();
    let inst = editable(&state)?;
    let author = state.settings.lock().unwrap().author_mode;
    let cached_manifest = state.manifest.lock().unwrap().clone();
    let app_handle = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let prof = profile(&inst);
        let need_manifest = !author && items.iter().any(|i| i.id.is_some());
        let manifest = if need_manifest {
            Some(cached_manifest.or_else(|| installed_manifest(&inst)).ok_or("Сборка не установлена")?)
        } else {
            None
        };
        for item in &items {
            if author || item.id.is_none() {
                check_own_mod(&inst, author, &item.folder)?;
            }
        }
        let snap_label = match items.as_slice() {
            [one] => format!("Перед удалением «{}»", one.label.as_deref().unwrap_or(&shown(&one.folder))),
            many => format!("Перед удалением {} модов", many.len()),
        };
        snapshot(&inst, &prof, &snap_label, true);
        let mut ops = Vec::with_capacity(items.len());
        let mut result: CmdResult<()> = Ok(());
        for item in &items {
            let op = if let (false, Some(id)) = (author, item.id.as_deref()) {
                undo::trash_remove_build_mod(&inst, manifest.as_ref().unwrap(), id).map_err(|e| {
                    log::error!("remove build mod {id}: {e}");
                    match e {
                        lyno_core::Error::Manifest(message) => message,
                        e => format!("Не удалось удалить мод: {e}"),
                    }
                })
            } else {
                undo::trash_remove(&inst, &item.folder).map_err(|e| {
                    log::error!("delete mod {:?}: {e}", item.folder);
                    format!("Не удалось удалить мод: {e}")
                })
            };
            match op {
                Ok(op) => ops.push(op),
                Err(e) => {
                    result = Err(e);
                    break;
                }
            }
        }
        if !ops.is_empty() {
            let label = match ops.len() {
                1 => format!("Удаление «{}»", items[0].label.as_deref().unwrap_or(&shown(&items[0].folder))),
                n => format!("Удаление {n} модов"),
            };
            push_undo(&app_handle.state::<AppState>(), &inst, &prof, undo::Action { label, ops });
        }
        result
    })
    .await
    .map_err(err)?
}

#[tauri::command]
pub fn rename_mod(state: TauriState<'_, AppState>, folder: String, name: String) -> CmdResult<()> {
    let inst = own_mod(&state, &folder)?;
    let title = name.trim();
    let separator = Entry::enabled(&folder).is_separator();
    let name = if separator { separator_folder(title)? } else { title.to_owned() };
    if let Some(why) = mod_install::invalid_name(title) {
        return Err(why.into());
    }
    if inst.mods_dir().join(&name).exists() && !folder.eq_ignore_ascii_case(&name) {
        return Err(if separator { format!("Разделитель «{title}» уже есть") } else { format!("Мод «{name}» уже есть") });
    }
    mod_install::rename(&inst, &folder, &name).map_err(|e| {
        log::error!("rename mod {folder:?}: {e}");
        format!("Не удалось переименовать мод: {e}")
    })?;
    let prof = profile(&inst);
    push_undo(
        &state,
        &inst,
        &prof,
        undo::Action::single(format!("Переименование «{}»", shown(&folder)), undo::Op::Rename { from: folder.clone(), to: name.clone() }),
    );
    log::info!("renamed mod {folder:?} to {name:?}");
    Ok(())
}

/// MO2's folder of a separator the player names; never the one of their section.
fn separator_folder(title: &str) -> CmdResult<String> {
    if let Some(why) = mod_install::invalid_name(title) {
        return Err(why.into());
    }
    if title.eq_ignore_ascii_case(plan::USER_SEPARATOR) {
        return Err("Это название занято лаунчером".into());
    }
    Ok(Entry::separator(title).name)
}

#[tauri::command]
pub async fn move_user_mods(app: AppHandle, folders: Vec<String>, after: Option<String>) -> CmdResult<()> {
    if folders.is_empty() {
        return Ok(());
    }
    let state = app.state::<AppState>();
    if state.update.lock().unwrap().is_some() {
        return Err("Дождитесь окончания обновления сборки".into());
    }
    if state.backup.lock().unwrap().is_some() {
        return Err(crate::backup::BACKUP_RUNNING.into());
    }
    let settings = state.settings.lock().unwrap().clone();
    let game_proc = state.game().detect.process_name().to_owned();
    let app_handle = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        if process_running_pair(&game_proc) != (false, false) {
            return Err("Закройте игру и Mod Organizer 2, чтобы менять моды".into());
        }
        let inst = Instance::new(&settings.instance_dir);
        not_in_coop(&inst)?;
        let prof = profile(&inst);
        let path = inst.modlist_path(&prof);
        let before = std::fs::read_to_string(&path).ok();
        let mut list = ModList::load(&path).map_err(err)?;
        let installed = State::load(&install::state_path(&inst)).map_err(err)?;
        let has_build = settings.build() && installed.build_version.is_some();
        let moved = match settings.author_mode {
            true => mod_install::move_many_any(&mut list, &folders, after.as_deref()),
            false => mod_install::move_entries(
                &mut list,
                has_build,
                |f| installed.is_managed_folder(f),
                &folders,
                after.as_deref(),
            ),
        };
        if !moved {
            return Err("Перетаскивать можно только ваши моды: порядок сборки задаёт её автор".into());
        }
        let label = match folders.as_slice() {
            [one] => format!("Перед перемещением «{}»", shown(one)),
            many => format!("Перед перемещением {} модов", many.len()),
        };
        let undo_label = match folders.as_slice() {
            [one] => format!("Перемещение «{}»", shown(one)),
            many => format!("Перемещение {} модов", many.len()),
        };
        let merge = folders.iter().all(|f| !f.ends_with("_separator"));
        snapshot(&inst, &prof, &label, merge);
        list.save(&path).map_err(err)?;
        push_modlist_undo(&app_handle.state::<AppState>(), &inst, &prof, undo_label, before);
        log::info!("moved {:?} below {after:?}", folders);
        Ok(())
    })
    .await
    .map_err(err)?
}

#[tauri::command]
pub fn move_user_mod(state: TauriState<'_, AppState>, folder: String, after: Option<String>) -> CmdResult<()> {
    let inst = editable(&state)?;
    let prof = profile(&inst);
    let path = inst.modlist_path(&prof);
    let before = std::fs::read_to_string(&path).ok();
    let mut list = ModList::load(&path).map_err(err)?;
    let installed = State::load(&install::state_path(&inst)).map_err(err)?;
    let moved = match state.settings.lock().unwrap().author_mode {
        true => mod_install::move_any(&mut list, &folder, after.as_deref()),
        false => mod_install::move_entry(&mut list, install::has_build(&inst), |f| installed.is_managed_folder(f), &folder, after.as_deref()),
    };
    if !moved {
        return Err("Перетаскивать можно только ваши моды: порядок сборки задаёт её автор".into());
    }
    let name = shown(&folder);
    snapshot(&inst, &prof, &format!("Перед перемещением «{name}»"), !folder.ends_with("_separator"));
    list.save(&path).map_err(err)?;
    push_modlist_undo(&state, &inst, &prof, format!("Перемещение «{name}»"), before);
    log::info!("moved {folder:?} below {after:?}");
    Ok(())
}

#[tauri::command]
pub fn add_separator(state: TauriState<'_, AppState>, title: String, after: Option<String>) -> CmdResult<()> {
    let inst = editable(&state)?;
    let title = title.trim();
    let folder = separator_folder(title)?;
    if inst.mods_dir().join(&folder).exists() {
        return Err(format!("Разделитель «{title}» уже есть"));
    }
    let prof = profile(&inst);
    let path = inst.modlist_path(&prof);
    let before = std::fs::read_to_string(&path).ok();
    mod_install::add_separator(&inst, &prof, title, after.as_deref()).map_err(|e| {
        log::error!("add separator {title:?}: {e}");
        format!("Не удалось добавить разделитель: {e}")
    })?;
    if let (Some(before), Ok(after)) = (before, std::fs::read_to_string(&path)) {
        push_undo(
            &state,
            &inst,
            &prof,
            undo::Action::single(
                format!("Разделитель «{title}»"),
                undo::Op::AddSeparator { folder, trash_id: undo::new_trash_id(), profile: prof.clone(), before, after },
            ),
        );
    }
    log::info!("added separator {title:?}");
    Ok(())
}

#[tauri::command]
pub fn set_separator_color(state: TauriState<'_, AppState>, folder: String, color: Option<String>) -> CmdResult<()> {
    if !Entry::enabled(&folder).is_separator() {
        return Err("Это не разделитель".into());
    }
    let inst = own_mod(&state, &folder)?;
    let meta_path = inst.mods_dir().join(&folder).join("meta.ini");
    let before = lyno_core::meta::ModMeta::load(&meta_path).ok().and_then(|m| m.color);
    lyno_core::meta::save_color(&meta_path, color.as_deref()).map_err(err)?;
    if before != color {
        let prof = profile(&inst);
        push_undo(
            &state,
            &inst,
            &prof,
            undo::Action::single(
                format!("Цвет «{}»", shown(&folder)),
                undo::Op::SeparatorColor { folder, before, after: color },
            ),
        );
    }
    Ok(())
}

#[tauri::command]
pub async fn overwrite_info(app: AppHandle) -> CmdResult<mod_install::OverwriteSummary> {
    let state = app.state::<AppState>();
    let dir = state.settings.lock().unwrap().instance_dir.clone();
    let game = state.game();
    tauri::async_runtime::spawn_blocking(move || {
        let inst = Instance::new(&dir);
        mod_install::overwrite_summary(&inst, &game.rules).map_err(err)
    })
    .await
    .map_err(err)?
}

#[tauri::command]
pub fn overwrite_to_mod(state: TauriState<'_, AppState>, name: String) -> CmdResult<()> {
    let inst = editable(&state)?;
    let name = name.trim();
    if let Some(why) = mod_install::invalid_name(name) {
        return Err(why.into());
    }
    if inst.mods_dir().join(name).exists() {
        return Err(format!("Мод «{name}» уже есть"));
    }
    mod_install::overwrite_to_mod(&inst, &profile(&inst), name).map_err(|e| {
        log::error!("overwrite to mod {name:?}: {e}");
        format!("Не удалось создать мод: {e}")
    })?;
    log::info!("overwrite became mod {name:?}");
    Ok(())
}

#[tauri::command]
pub async fn move_overwrite_to_mod(app: AppHandle, folder: String) -> CmdResult<usize> {
    let state = app.state::<AppState>();
    let inst = own_mod(&state, &folder)?;
    if Entry::enabled(&folder).is_separator() {
        return Err("В разделитель нельзя переносить файлы".into());
    }
    let game = state.game();
    tauri::async_runtime::spawn_blocking(move || {
        let moved = mod_install::move_overwrite_to_mod(&inst, &game.rules, &folder).map_err(|e| {
            log::error!("move overwrite to mod {folder:?}: {e}");
            format!("Не удалось перенести настройки: {e}")
        })?;
        log::info!("moved {moved} overwrite file(s) to {folder:?}");
        Ok(moved)
    })
    .await
    .map_err(err)?
}

#[tauri::command]
pub async fn clear_overwrite_runtime(app: AppHandle) -> CmdResult<usize> {
    let state = app.state::<AppState>();
    let inst = editable(&state)?;
    let game = state.game();
    tauri::async_runtime::spawn_blocking(move || {
        let removed = mod_install::clear_overwrite_runtime(&inst, &game.rules).map_err(|e| {
            log::error!("clear overwrite runtime: {e}");
            format!("Не удалось очистить кэш и логи: {e}")
        })?;
        log::info!("cleared {removed} runtime file(s) from overwrite");
        Ok(removed)
    })
    .await
    .map_err(err)?
}

#[tauri::command]
pub async fn clear_overwrite(app: AppHandle) -> CmdResult<()> {
    let inst = editable(&app.state::<AppState>())?;
    tauri::async_runtime::spawn_blocking(move || {
        mod_install::clear_overwrite(&inst).map_err(|e| {
            log::error!("clear overwrite: {e}");
            format!("Не удалось очистить overwrite: {e}")
        })?;
        log::info!("overwrite cleared");
        Ok(())
    })
    .await
    .map_err(err)?
}

#[tauri::command]
pub async fn overwrite_logs(app: AppHandle) -> CmdResult<Vec<report::LogFile>> {
    let dir = app.state::<AppState>().settings.lock().unwrap().instance_dir.clone();
    tauri::async_runtime::spawn_blocking(move || report::overwrite_logs(&Instance::new(&dir)))
        .await
        .map_err(err)
}

#[tauri::command]
pub async fn read_overwrite_log(app: AppHandle, path: String) -> CmdResult<String> {
    let dir = app.state::<AppState>().settings.lock().unwrap().instance_dir.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let inst = Instance::new(&dir);
        report::read_overwrite_log(&inst, &path)
            .map_err(|e| format!("Не удалось прочитать лог: {e}"))?
            .ok_or_else(|| format!("Лога {path} больше нет"))
    })
    .await
    .map_err(err)?
}

#[tauri::command]
pub fn open_mod_folder(state: TauriState<'_, AppState>, id: String) -> CmdResult<()> {
    let settings = state.settings.lock().unwrap().clone();
    let inst = Instance::new(&settings.instance_dir);
    let installed = State::load(&install::state_path(&inst)).map_err(err)?;
    let folder = installed.mods.get(&id).ok_or("Мод не установлен")?;
    open_dir(&inst.mods_dir().join(&folder.folder))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Folder {
    Instance,
    Game,
    Saves,
    Logs,
    /// MO2's downloads: archives from Nexus and the ones dropped on the launcher.
    Downloads,
    /// What the game wrote through MO2's virtual file system.
    Overwrite,
    /// Game plugins: a folder each, with its `game.toml`.
    Plugins,
    Backups,
}

/// Opens one picture to the webview's asset protocol (its scope is empty otherwise): the player's background.
#[tauri::command]
pub fn allow_background(app: AppHandle, path: String) -> CmdResult<()> {
    let path = PathBuf::from(path);
    let ext = path.extension().and_then(|e| e.to_str()).unwrap_or("").to_ascii_lowercase();
    if !["gif", "png", "jpg", "jpeg", "webp"].contains(&ext.as_str()) {
        return Err("Это не изображение".into());
    }
    app.asset_protocol_scope().allow_file(&path).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn open_folder(app: AppHandle, folder: Folder) -> CmdResult<()> {
    let settings = app.state::<AppState>().settings.lock().unwrap().clone();
    let path = match folder {
        Folder::Instance => settings.instance_dir,
        Folder::Game => settings.game_dir().map(Path::to_owned).ok_or("Папка игры не указана")?,
        Folder::Saves => {
            let game = app.state::<AppState>().game();
            game.detect.saves_dir(|name| known_folder(&app, name)).ok_or_else(|| format!("Папка сохранений {} неизвестна", game.name))?
        }
        Folder::Logs => app.path().app_log_dir().map_err(err)?,
        Folder::Downloads => {
            let dir = Instance::new(&settings.instance_dir).downloads_dir();
            std::fs::create_dir_all(&dir).map_err(|e| format!("{}: {e}", dir.display()))?;
            dir
        }
        Folder::Overwrite => Instance::new(&settings.instance_dir).overwrite_dir(),
        Folder::Plugins => {
            let dir = plugins_dir(&app)?;
            std::fs::create_dir_all(&dir).map_err(|e| format!("{}: {e}", dir.display()))?;
            dir
        }
        Folder::Backups => {
            let dir = crate::backup::store_for(&app, &settings.active_game)?.root().to_path_buf();
            std::fs::create_dir_all(&dir).map_err(|e| format!("{}: {e}", dir.display()))?;
            dir
        }
    };
    open_dir(&path)
}

fn open_dir(path: &std::path::Path) -> CmdResult<()> {
    if !path.is_dir() {
        return Err(format!("Папка не найдена: {}", path.display()));
    }
    tauri_plugin_opener::open_path(path, None::<&str>).map_err(|e| {
        log::error!("open {}: {e}", path.display());
        format!("Не удалось открыть папку: {e}")
    })
}

/// MO2's executables besides the one the play button starts.
#[tauri::command]
pub fn executables(state: TauriState<'_, AppState>) -> Vec<mo2::Executable> {
    let inst = Instance::new(&state.settings.lock().unwrap().instance_dir);
    let game = mo2::game_executable(state.game(), installed_manifest(&inst).is_some_and(|m| m.redmod));
    inst.executables().into_iter().filter(|e| e.title != game).collect()
}

/// Switches the build between its own profile and Coop (the author's mod set, made here from the
/// manifest). MO2 keeps the list it has open in memory, so it must be closed.
#[tauri::command]
pub fn set_coop(state: TauriState<'_, AppState>, active: bool) -> CmdResult<bool> {
    switch_coop(&state, active)
}

fn switch_coop(state: &AppState, active: bool) -> CmdResult<bool> {
    if state.update.lock().unwrap().is_some() {
        return Err("Дождитесь окончания обновления сборки".into());
    }
    if state.backup.lock().unwrap().is_some() {
        return Err(crate::backup::BACKUP_RUNNING.into());
    }
    if running_processes(state) != (false, false) {
        return Err("Закройте игру и Mod Organizer 2, чтобы переключить профиль".into());
    }
    let inst = Instance::new(&state.settings.lock().unwrap().instance_dir);
    if active {
        let manifest = installed_manifest(&inst).filter(|m| m.has_coop()).ok_or("В установленной сборке нет набора модов для Coop")?;
        let state_file = install::state_path(&inst);
        let mut installed = State::load(&state_file).map_err(err)?;
        if !coop::missing(&manifest, &installed).is_empty() {
            if state.manifest.lock().unwrap().is_none() {
                return Err("Нет связи с GitHub: нужно скачать моды для Coop".into());
            }
            installed.want_coop = true;
            installed.save(&state_file).map_err(err)?;
            log::info!("Coop requires downloading missing mods");
            return Ok(true);
        }
        coop::prepare(&inst, &manifest, &installed).map_err(err)?;
    }
    coop::set_active(&inst, active).map_err(err)?;
    log::info!("Coop {}", if active { "on" } else { "off" });
    Ok(false)
}

/// Starts the game through MO2, or another of its executables (`executable`, a title).
#[tauri::command]
pub fn launch_game(state: TauriState<'_, AppState>, executable: Option<String>) -> CmdResult<()> {
    launch(&state, executable)
}

fn launch(state: &AppState, executable: Option<String>) -> CmdResult<()> {
    let settings = state.settings.lock().unwrap().clone();
    if state.author_job.lock().unwrap().is_some() {
        return Err(AUTHOR_JOB_RUNNING.into());
    }
    if state.backup.lock().unwrap().is_some() {
        return Err(crate::backup::BACKUP_RUNNING.into());
    }
    let game = state.game();
    if executable.is_none() && running_processes(state).0 {
        return Err(format!("{} уже запущен", game.name));
    }
    let Some(game_dir) = settings.game_dir().filter(|d| game.detect.is_game_dir(d)) else {
        return Err(format!("Не найдена папка {}. Укажите её в настройках.", game.name));
    };
    if let Some(binary) = game.mo2.missing_binary(game_dir).filter(|_| executable.is_none()) {
        return Err(format!(
            "{} не установлен: в папке {} нет {binary}. Он ставится в папку игры своим установщиком, а не как мод MO2.",
            game.mo2.executable, game.name
        ));
    }
    let inst = Instance::new(&settings.instance_dir);
    let manifest = installed_manifest(&inst);
    let redmod = manifest.as_ref().is_some_and(|m| m.redmod);
    if redmod && executable.is_none() && !game::has_redmod(game_dir) {
        return Err("В сборке есть REDmod-моды, а REDmod не установлен. \
                    Установите бесплатное DLC REDmod в Steam, GOG или Epic."
            .into());
    }
    inst.set_game_path(game_dir).map_err(err)?;
    // Coop's list is the author's, written again before every start: there is nothing of the player's to remember.
    let coop = in_coop(&inst);
    if let Some(manifest) = manifest.as_ref().filter(|_| coop) {
        let installed = State::load(&install::state_path(&inst)).map_err(err)?;
        coop::prepare(&inst, manifest, &installed).map_err(|e| format!("Не удалось подготовить профиль Coop: {e}"))?;
    }
    let profile = profile(&inst);
    if !coop {
        snapshot(&inst, &profile, "Перед запуском игры", false);
    }
    let executable = executable.unwrap_or_else(|| mo2::game_executable(game, redmod).to_owned());
    let args = mo2::run_args(&profile, &executable);
    log::info!("launching {executable:?} (profile {profile}, REDmod {redmod})");
    let is_game = executable == mo2::game_executable(game, redmod);
    // A window the player opened on their own is not the "locked" one.
    let mo2_was_open = running_processes(state).1;
    spawn_mo2(&inst, &args)?;
    if is_game {
        *state.last_launch.lock().unwrap() = Some(std::time::SystemTime::now());
        if !mo2_was_open {
            crate::lock_window::hide_until_game_over(game.detect.process_name().to_owned());
        }
    }
    Ok(())
}

/// For a game that hangs: the launcher's own screen has no MO2 window with an Unlock button to fall back on.
#[tauri::command]
pub fn stop_game(state: TauriState<'_, AppState>) {
    let process = state.game().detect.process_name();
    let mut sys = System::new();
    sys.refresh_processes_specifics(ProcessesToUpdate::All, true, ProcessRefreshKind::nothing());
    for p in sys.processes().values().filter(|p| p.name().to_string_lossy().eq_ignore_ascii_case(process)) {
        p.kill();
    }
}

/// Errors the frameworks logged in the game's last run, once it is over; the next run starts afresh.
#[tauri::command]
pub async fn last_run(app: AppHandle) -> CmdResult<Option<diagnose::RunReport>> {
    let state = app.state::<AppState>();
    let Some(since) = state.last_launch.lock().unwrap().take() else { return Ok(None) };
    // The logs it reads are Cyberpunk's frameworks' (redscript, RED4ext, CET).
    if state.game().id != CYBERPUNK {
        return Ok(None);
    }
    let inst = Instance::new(&state.settings.lock().unwrap().instance_dir);
    let profile = profile(&inst);
    let report = tauri::async_runtime::spawn_blocking(move || diagnose::last_run(&inst, &profile, since)).await.map_err(err)?;
    log::info!("last run: scripts failed {}, {} problem(s)", report.scripts_failed, report.problems.len());
    Ok(Some(report).filter(|r| !r.is_empty()))
}

/// Files and archive resources enabled mods share, by whose the game gets; walks every mod folder, so off the main thread.
#[tauri::command]
pub async fn mod_conflicts(app: AppHandle) -> CmdResult<conflicts::Conflicts> {
    let inst = Instance::new(&app.state::<AppState>().settings.lock().unwrap().instance_dir);
    let list = ModList::load(&inst.modlist_path(&profile(&inst))).map_err(err)?;
    tauri::async_runtime::spawn_blocking(move || conflicts::scan(&inst, &list)).await.map_err(err)?.map_err(err)
}

#[tauri::command]
pub fn open_mo2(state: TauriState<'_, AppState>) -> CmdResult<()> {
    let settings = state.settings.lock().unwrap().clone();
    if state.author_job.lock().unwrap().is_some() {
        return Err(AUTHOR_JOB_RUNNING.into());
    }
    if state.backup.lock().unwrap().is_some() {
        return Err(crate::backup::BACKUP_RUNNING.into());
    }
    let inst = Instance::new(&settings.instance_dir);
    spawn_mo2(&inst, &mo2::open_args(&profile(&inst)))
}

fn spawn_mo2(inst: &Instance, args: &[String]) -> CmdResult<()> {
    if !inst.is_installed() {
        return Err("Mod Organizer 2 не установлен".into());
    }
    Command::new(inst.exe())
        .args(args)
        .current_dir(inst.root())
        .spawn()
        .map(drop)
        .map_err(|e| {
            log::error!("{}: {e}", inst.exe().display());
            format!("Не удалось запустить MO2: {e}")
        })
}

/// Switches the launcher to another instance it knows.
#[tauri::command]
pub fn instance_select(state: TauriState<'_, AppState>, dir: PathBuf) -> CmdResult<()> {
    let entry = state.settings.lock().unwrap().instances.iter().find(|i| i.dir == dir).cloned();
    use_instance(&state, entry.ok_or("Эта папка MO2 не добавлена в лаунчер")?)
}

/// Adds the player's own portable MO2 set up for the active game.
#[tauri::command]
pub fn instance_add(state: TauriState<'_, AppState>, dir: PathBuf) -> CmdResult<()> {
    let inst = Instance::new(&dir);
    if !inst.is_installed() {
        return Err(format!("В папке нет ModOrganizer.exe: {}", dir.display()));
    }
    // A global instance keeps mods and profiles in AppData, where the launcher doesn't look.
    if !inst.is_portable() {
        return Err("Это не портативный MO2 (в папке нет portable.txt): лаунчер работает только с портативными".into());
    }
    let game = state.game();
    let ini = std::fs::read_to_string(inst.ini_path()).unwrap_or_default();
    if !ini.lines().any(|l| l.trim() == format!("gameName={}", game.mo2.game_name)) {
        return Err(format!("Этот Mod Organizer 2 настроен не на {}", game.name));
    }
    let name = dir.file_name().map_or_else(|| "Mod Organizer 2".into(), |n| n.to_string_lossy().into_owned());
    use_instance(&state, InstanceEntry { name, dir, game: game.id.clone(), modpack: None })
}

#[tauri::command]
pub fn instance_remove(state: TauriState<'_, AppState>, dir: PathBuf) -> CmdResult<()> {
    {
        let mut settings = state.settings.lock().unwrap();
        if !settings.instances.iter().any(|i| i.dir == dir) {
            return Err("Эта папка MO2 не добавлена в лаунчер".into());
        }
        if settings.instance_dir != dir {
            settings.forget_instance(&dir);
            settings.save(&state.settings_path).map_err(err)?;
            log::info!("instance {} forgotten", dir.display());
            return Ok(());
        }
    }
    switch(&state, state.game(), |settings| settings.forget_instance(&dir))?;
    log::info!("instance {} forgotten", dir.display());
    Ok(())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DefaultPaths {
    build_dir: PathBuf,
    mo2_dir: PathBuf,
}

#[tauri::command]
pub fn default_paths(app: AppHandle) -> CmdResult<DefaultPaths> {
    let data_dir = app.path().app_local_data_dir().map_err(err)?;
    let game = &app.state::<AppState>().game().id;
    Ok(DefaultPaths {
        build_dir: settings::build_dir(&data_dir, game),
        mo2_dir: settings::mo2_dir(&data_dir, game),
    })
}

/// Free bytes on the volume that holds `path` (or its nearest existing parent).
#[tauri::command]
pub fn disk_free(path: PathBuf) -> Option<u64> {
    let mut probe = path.as_path();
    while !probe.exists() {
        probe = probe.parent()?;
    }
    let resolved = std::fs::canonicalize(probe).unwrap_or_else(|_| probe.to_path_buf());
    let disks = Disks::new_with_refreshed_list();
    disks
        .iter()
        .filter(|d| resolved.starts_with(d.mount_point()))
        .max_by_key(|d| d.mount_point().as_os_str().len())
        .map(|d| d.available_space())
}

/// Selects the build's instance, creating it at `dir` (or the default place); installing it is `start_update`.
#[tauri::command]
pub fn instance_add_build(app: AppHandle, dir: Option<PathBuf>) -> CmdResult<()> {
    let game = app.state::<AppState>().game();
    let modpack = game.modpack.as_ref().ok_or_else(|| format!("У {} нет сборки, которую ставит лаунчер", game.name))?;
    add_build_instance(&app, dir, modpack.name.clone(), modpack.manifest.clone())
}

/// Selects the instance of the build of `manifest`, creating it at `dir` (or its default place).
pub(crate) fn add_build_instance(app: &AppHandle, dir: Option<PathBuf>, name: String, manifest: String) -> CmdResult<()> {
    let state = app.state::<AppState>();
    let data_dir = app.path().app_local_data_dir().map_err(err)?;
    let custom = dir.is_some();
    let game = state.game();
    let settings = state.settings.lock().unwrap().clone();
    let known = settings.modpack_instance(&game.id, &manifest).cloned();
    let fallback = known.as_ref().map_or_else(|| settings.new_build_dir(&data_dir, game, &manifest, &name), |e| e.dir.clone());
    let target = settings::resolve_install_dir(dir, fallback)?;
    if let Some(other) = settings.instances.iter().find(|i| i.dir == target && i.modpack.as_deref() != Some(manifest.as_str())) {
        return Err(format!("В этой папке уже «{}»: выберите другую", other.name));
    }
    let new = |dir| InstanceEntry { name: name.clone(), dir, game: game.id.clone(), modpack: Some(manifest.clone()) };
    let entry = match known {
        Some(e) if !custom || e.dir == target => e,
        Some(e) if !Instance::new(&e.dir).is_installed() => {
            // Not installed yet: allow changing the build folder before the first download.
            state.settings.lock().unwrap().instances.retain(|i| i.dir != e.dir);
            new(target)
        }
        Some(e) => {
            return Err(format!(
                "Сборка уже установлена в {}. Выберите эту папку или удалите прежнюю установку.",
                e.dir.display()
            ));
        }
        None => new(target),
    };
    use_instance(&state, entry)
}

/// Makes `entry` the active instance, adding it to the list when new; its game becomes the active one.
fn use_instance(state: &AppState, entry: InstanceEntry) -> CmdResult<()> {
    let game = known_game(state, &entry.game)?;
    switch(state, game, |settings| {
        if !settings.instances.iter().any(|i| i.dir == entry.dir) {
            settings.instances.push(entry.clone());
        }
        settings.instance_dir = entry.dir.clone();
    })
}

/// The GitHub repository of the shown game's modpack: where its versions are published.
pub(crate) fn build_repo(state: &AppState) -> CmdResult<String> {
    state.settings.lock().unwrap().author_repo(state.game()).ok_or_else(|| "Не известен репозиторий сборки на GitHub: укажите его в настройках".into())
}

fn known_game(state: &AppState, id: &str) -> CmdResult<&'static Game> {
    state.games.get(id).ok_or_else(|| format!("Игра «{id}» не поддерживается: её плагин не загружен"))
}

/// Applies `change` to the settings, with `game` as the active game, when nothing runs that works with the
/// active instance.
fn switch(state: &AppState, game: &'static Game, change: impl FnOnce(&mut Settings)) -> CmdResult<()> {
    if state.update.lock().unwrap().is_some() || crate::nexus::busy(state) {
        return Err("Дождитесь окончания установки, обновления или проверки".into());
    }
    let mut settings = state.settings.lock().unwrap().clone();
    settings.select_game(&game.id);
    change(&mut settings);
    settings.detect_game_dir(game);
    if let Some(dir) = settings.game_dir().filter(|d| game.detect.is_game_dir(d)) {
        let inst = Instance::new(&settings.instance_dir);
        if inst.ini_path().is_file() {
            inst.set_game_path(dir).map_err(err)?;
        }
    }
    settings.save(&state.settings_path).map_err(err)?;
    log::info!("game {}, instance {:?} (build: {})", game.id, settings.instance_dir, settings.build());
    *state.manifest.lock().unwrap() = None;
    *state.game.lock().unwrap() = game;
    *state.settings.lock().unwrap() = settings;
    Ok(())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GameInfo {
    id: String,
    name: String,
    exe: String,
    /// `data:` URL; none: the UI draws the initials.
    cover: Option<String>,
    /// `#rrggbb`; none: the launcher's own.
    accent: Option<String>,
    /// The game's folder: the one set for it, else the first found.
    dir: Option<PathBuf>,
    /// Where it was found; none for a folder set by hand or no folder.
    store: Option<&'static str>,
    instances: usize,
    /// Loaded from this folder of `plugins/`; none: built in.
    plugin: Option<PathBuf>,
    /// The GitHub repository its modpack is published to.
    repo: Option<String>,
    /// The name of the game's modpack, the build the launcher installs for it.
    modpack: Option<String>,
    requires: Vec<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Games {
    games: Vec<GameInfo>,
    /// Folders of `plugins/` that are no game the launcher can take.
    errors: Vec<lyno_core::games::PluginError>,
}

/// The games the launcher can manage, those on this machine first. Looks for every game in the stores.
#[tauri::command]
pub async fn games(app: AppHandle) -> CmdResult<Games> {
    let settings = app.state::<AppState>().settings.lock().unwrap().clone();
    let catalog: Vec<&'static Game> = app.state::<AppState>().games.games.clone();
    let covers = app.path().app_local_data_dir().map_err(err)?.join("covers");
    fetch_covers(&app, &catalog, &covers);
    let mut games = tauri::async_runtime::spawn_blocking(move || {
        catalog
            .into_iter()
            .map(|g| {
                let set = settings.game_dirs.get(&g.id).filter(|d| g.detect.is_game_dir(d)).cloned();
                let found = if set.is_some() { None } else { g.detect.detect().into_iter().next() };
                GameInfo {
                    id: g.id.clone(),
                    name: g.name.clone(),
                    exe: g.detect.exe().to_owned(),
                    cover: lyno_core::covers::cover_url(g, &covers),
                    accent: g.accent.clone(),
                    store: found.as_ref().map(|f| f.store),
                    dir: set.or(found.map(|f| f.path)),
                    instances: settings.instances.iter().filter(|i| i.game == g.id).count(),
                    modpack: g.modpack.as_ref().map(|m| m.name.clone()),
                    repo: settings.author_repo(g),
                    plugin: g.plugin_dir.clone(),
                    requires: g.requires.iter().map(|r| r.name.clone()).collect(),
                }
            })
            .collect::<Vec<_>>()
    })
    .await
    .map_err(err)?;
    games.sort_by_key(|g| g.dir.is_none());
    Ok(Games { games, errors: app.state::<AppState>().games.errors.clone() })
}

fn fetch_covers(app: &AppHandle, catalog: &[&'static Game], covers: &Path) {
    static FETCHING: AtomicBool = AtomicBool::new(false);
    let missing = lyno_core::covers::missing(catalog.iter().copied(), covers);
    if missing.is_empty() || FETCHING.swap(true, Ordering::SeqCst) {
        return;
    }
    let (app, covers) = (app.clone(), covers.to_owned());
    std::thread::spawn(move || {
        let dl = Downloader::new();
        let mut fetched = false;
        for game in missing {
            let Some(id) = game.detect.steam_id() else { continue };
            match lyno_core::covers::fetch(&dl, &lyno_core::covers::steam_url(id), &covers, game) {
                Ok(()) => fetched = true,
                Err(e) => log::warn!("cover of {}: {e}", game.id),
            }
        }
        FETCHING.store(false, Ordering::SeqCst);
        if fetched {
            let _ = app.emit("covers-changed", ());
        }
    });
}

#[derive(Serialize)]
pub struct ProfileRow {
    name: String,
    active: bool,
}

/// A build is one entry: its profile and Coop are the launcher's (Coop is `set_coop`); a player's MO2 has
/// whatever profiles it has.
#[derive(Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum InstanceProfiles {
    Build { name: String, dir: PathBuf, active: bool, installed: bool },
    Own { name: String, dir: PathBuf, active: bool, profiles: Vec<ProfileRow> },
}

/// The active game's instances with the profiles of the player's own MO2.
#[tauri::command]
pub async fn profiles(app: AppHandle) -> CmdResult<Vec<InstanceProfiles>> {
    let state = app.state::<AppState>();
    let settings = state.settings.lock().unwrap().clone();
    let game = state.game();
    tauri::async_runtime::spawn_blocking(move || {
        let cache = crate::cache::disk();
        settings
            .instances
            .iter()
            .filter(|i| i.game == game.id)
            .map(|i| {
                let inst = Instance::new(&i.dir);
                let (name, dir, active) = (i.name.clone(), i.dir.clone(), i.dir == settings.instance_dir);
                if i.modpack.is_some() {
                    return InstanceProfiles::Build { name, dir, active, installed: cache.installed_manifest(&inst).is_some() };
                }
                let current = inst.selected_profile().unwrap_or_else(|| DEFAULT_PROFILE.to_owned());
                let profiles = lyno_core::profiles::list(&inst)
                    .unwrap_or_default()
                    .into_iter()
                    .map(|name| ProfileRow { active: active && name == current, name })
                    .collect();
                InstanceProfiles::Own { name, dir, active, profiles }
            })
            .collect()
    })
    .await
    .map_err(err)
}

/// Opens profile `name` of the player's MO2 at `dir`, switching to the instance first.
#[tauri::command]
pub fn profile_select(state: TauriState<'_, AppState>, dir: PathBuf, name: String) -> CmdResult<()> {
    let entry = state.settings.lock().unwrap().instances.iter().find(|i| i.dir == dir).cloned();
    let entry = entry.ok_or("Эта папка MO2 не добавлена в лаунчер")?;
    if state.settings.lock().unwrap().instance_dir != dir {
        use_instance(&state, entry)?;
    }
    let inst = Instance::new(&dir);
    if profile(&inst) == name {
        return Ok(());
    }
    own_profiles(&state)?;
    lyno_core::profiles::select(&inst, &name).map_err(err)?;
    log::info!("profile {name:?} of {}", dir.display());
    Ok(())
}

/// The active instance when it is the player's own MO2 and MO2 is closed: what editing its profiles needs.
fn own_profiles(state: &AppState) -> CmdResult<Instance> {
    let settings = state.settings.lock().unwrap().clone();
    if settings.build() {
        return Err("Профили сборки пишет лаунчер: создавайте свои в своём Mod Organizer 2".into());
    }
    if running_processes(state) != (false, false) {
        return Err("Закройте игру и Mod Organizer 2: открытый MO2 перезапишет профили".into());
    }
    Ok(Instance::new(&settings.instance_dir))
}

fn new_profile_name(inst: &Instance, name: &str) -> CmdResult<String> {
    let name = name.trim();
    if let Some(problem) = mod_install::invalid_name(name) {
        return Err(problem.into());
    }
    // Windows folder names ignore case.
    if lyno_core::profiles::list(inst).map_err(err)?.iter().any(|p| p.eq_ignore_ascii_case(name)) {
        return Err(format!("Профиль «{name}» уже есть"));
    }
    Ok(name.to_owned())
}

/// A new profile of the active instance, a copy of `copy_from` or empty, opened at once.
#[tauri::command]
pub fn profile_create(state: TauriState<'_, AppState>, name: String, copy_from: Option<String>) -> CmdResult<()> {
    let inst = own_profiles(&state)?;
    let name = new_profile_name(&inst, &name)?;
    lyno_core::profiles::create(&inst, &name, copy_from.as_deref()).map_err(err)?;
    lyno_core::profiles::select(&inst, &name).map_err(err)?;
    log::info!("profile {name:?} created (from {copy_from:?})");
    Ok(())
}

#[tauri::command]
pub fn profile_rename(state: TauriState<'_, AppState>, from: String, to: String) -> CmdResult<()> {
    let inst = own_profiles(&state)?;
    let to = new_profile_name(&inst, &to)?;
    lyno_core::profiles::rename(&inst, &from, &to).map_err(err)?;
    log::info!("profile {from:?} renamed to {to:?}");
    Ok(())
}

#[tauri::command]
pub fn profile_delete(state: TauriState<'_, AppState>, name: String) -> CmdResult<()> {
    let inst = own_profiles(&state)?;
    if lyno_core::profiles::list(&inst).map_err(err)?.len() < 2 {
        return Err("Это единственный профиль: без профиля MO2 не запустится".into());
    }
    lyno_core::profiles::remove(&inst, &name).map_err(err)?;
    log::info!("profile {name:?} deleted");
    Ok(())
}

pub fn plugins_dir(app: &AppHandle) -> CmdResult<PathBuf> {
    Ok(app.path().app_local_data_dir().map_err(err)?.join("plugins"))
}

/// Copies a game plugin's folder into `plugins/`; the game shows after a restart. Returns its name.
#[tauri::command]
pub fn plugin_install(app: AppHandle, dir: PathBuf) -> CmdResult<String> {
    let plugins = plugins_dir(&app)?;
    std::fs::create_dir_all(&plugins).map_err(|e| format!("{}: {e}", plugins.display()))?;
    let installed = lyno_core::games::install_plugin(&plugins, &dir).map_err(|e| format!("Это не плагин игры, который можно поставить: {e}"))?;
    let text = std::fs::read_to_string(installed.join("game.toml")).map_err(err)?;
    let name = Game::parse(&text).map(|g| g.name).map_err(err)?;
    log::info!("plugin {} installed from {}", installed.display(), dir.display());
    Ok(name)
}

/// Deletes a folder of `plugins/`, a game's or a broken one; a game stays until a restart. Not the game shown.
#[tauri::command]
pub fn plugin_remove(app: AppHandle, dir: PathBuf) -> CmdResult<()> {
    let state = app.state::<AppState>();
    if state.game().plugin_dir.as_ref() == Some(&dir) {
        return Err("Сначала выберите другую игру".into());
    }
    lyno_core::games::remove_plugin(&plugins_dir(&app)?, &dir)?;
    log::info!("plugin {} removed", dir.display());
    Ok(())
}

#[tauri::command]
pub fn restart(app: AppHandle) {
    app.restart();
}

/// Shows another game: its first instance, or none until the player sets one up.
#[tauri::command]
pub fn game_select(state: TauriState<'_, AppState>, id: String) -> CmdResult<()> {
    let game = known_game(&state, &id)?;
    switch(&state, game, |_| {})
}

#[tauri::command]
pub fn game_remove(state: TauriState<'_, AppState>, id: String) -> CmdResult<()> {
    let next = {
        let mut settings = state.settings.lock().unwrap();
        let next = settings.after_removing(&id)?;
        if next == settings.active_game {
            settings.games.retain(|g| *g != id);
            settings.save(&state.settings_path).map_err(err)?;
            return Ok(());
        }
        next
    };
    switch(&state, known_game(&state, &next)?, |settings| settings.games.retain(|g| *g != id))
}

/// Downloads the latest official MO2 into a new portable instance for Cyberpunk
/// and switches to it. Progress and outcome arrive as an update's do.
#[tauri::command]
pub fn start_mo2_setup(app: AppHandle, dir: Option<PathBuf>) -> CmdResult<()> {
    let state = app.state::<AppState>();
    let data_dir = app.path().app_local_data_dir().map_err(err)?;
    let default_dir = settings::mo2_dir(&data_dir, &state.game().id);
    let dir = settings::resolve_install_dir(dir, default_dir.clone())?;
    if state.settings.lock().unwrap().instances.iter().any(|i| i.dir == dir) {
        return Err("В этой папке уже подключён Mod Organizer 2: выберите его в настройках".into());
    }
    let cancel = claim_update(&state)?;
    let game = state.game();
    let game_dir = state.settings.lock().unwrap().game_dir().map(Path::to_owned).filter(|d| game.detect.is_game_dir(d));
    let name = if dir == default_dir {
        "Mod Organizer 2".into()
    } else {
        dir.file_name().map_or_else(|| "Mod Organizer 2".into(), |n| n.to_string_lossy().into_owned())
    };

    std::thread::spawn(move || {
        let result = setup_mo2(&app, game, &data_dir, &dir, game_dir.as_deref(), &cancel);
        let required = match &result {
            Ok(()) => crate::requires::install_all(&app, game, &Instance::new(&dir), &data_dir, game_dir.as_deref(), &cancel, MO2_STEPS),
            Err(_) => Ok(()),
        };
        let state = app.state::<AppState>();
        *state.update.lock().unwrap() = None;
        let finished = match result {
            Ok(()) => match use_instance(&state, InstanceEntry { name, dir, game: game.id.clone(), modpack: None }) {
                Ok(()) => crate::requires::finished(required, "Mod Organizer 2 установлен. "),
                Err(e) => Finished { ok: false, error: Some(e) },
            },
            Err(lyno_core::Error::Cancelled) => Finished { ok: false, error: None },
            Err(e) => {
                log::error!("MO2 setup failed: {e}");
                Finished { ok: false, error: Some(format!("Не удалось установить Mod Organizer 2: {e}")) }
            }
        };
        let _ = app.emit("update-finished", finished);
    });
    Ok(())
}

fn setup_mo2(app: &AppHandle, game: &Game, data_dir: &Path, dir: &Path, game_dir: Option<&Path>, cancel: &AtomicBool) -> lyno_core::Result<()> {
    let emit = |e: install::Event| {
        let _ = app.emit("update-progress", e);
    };
    let total = MO2_STEPS + game.requires.len();
    emit(install::Event::Step { index: 1, total, label: "Скачивание Mod Organizer 2".into() });
    let downloader = Downloader::new();
    let release = mo2::latest_release(&downloader)?;
    log::info!("MO2 {} from {}", release.version, release.url);
    let archive = data_dir.join(format!("Mod.Organizer-{}.7z", release.version));
    fetch_with_progress(app, &downloader, &release.url, release.size, &archive, cancel)?;
    emit(install::Event::Step { index: 2, total, label: "Распаковка Mod Organizer 2".into() });
    mo2::create_portable(&Instance::new(dir), game, &archive, game_dir)?;
    let _ = std::fs::remove_file(&archive);
    Ok(())
}

const MO2_STEPS: usize = 2;

pub(crate) fn claim_update(state: &AppState) -> CmdResult<Arc<AtomicBool>> {
    if crate::nexus::busy(state) {
        return Err("Дождитесь окончания проверки или выпуска".into());
    }
    let cancel = Arc::new(AtomicBool::new(false));
    let mut slot = state.update.lock().unwrap();
    if slot.is_some() {
        return Err("Установка уже идёт".into());
    }
    *slot = Some(cancel.clone());
    Ok(cancel)
}

pub(crate) fn fetch_with_progress(app: &AppHandle, downloader: &Downloader, url: &str, size: u64, to: &Path, cancel: &AtomicBool) -> lyno_core::Result<()> {
    let emit = |e: install::Event| {
        let _ = app.emit("update-progress", e);
    };
    let mut last_emit = std::time::Instant::now() - std::time::Duration::from_secs(1);
    downloader.fetch_file(url, size, to, &|| cancel.load(Ordering::Relaxed), &mut |p| match p {
        PartEvent::Bytes(done) if last_emit.elapsed().as_millis() >= 100 => {
            last_emit = std::time::Instant::now();
            emit(install::Event::Bytes { done, total: size });
        }
        PartEvent::Bytes(_) => {}
        PartEvent::Retry { attempt, delay, error } => emit(install::Event::Retry { attempt, delay_secs: delay.as_secs(), error }),
    })
}

fn process_snapshot(game_process: &str) -> (bool, bool, Option<u64>) {
    static SYS: OnceLock<Mutex<System>> = OnceLock::new();
    let mut sys = SYS.get_or_init(|| Mutex::new(System::new())).lock().unwrap();
    sys.refresh_processes_specifics(ProcessesToUpdate::All, true, ProcessRefreshKind::nothing());
    let mut game = false;
    let mut mo2 = false;
    let mut started = None;
    for p in sys.processes().values() {
        let name = p.name().to_string_lossy();
        if !game && name.eq_ignore_ascii_case(game_process) {
            game = true;
            started = Some(p.start_time());
        } else if !mo2 && name.eq_ignore_ascii_case(MO2_PROCESS) {
            mo2 = true;
        }
        if game && mo2 {
            break;
        }
    }
    (game, mo2, started)
}

fn process_running_pair(game_process: &str) -> (bool, bool) {
    let (game, mo2, _) = process_snapshot(game_process);
    (game, mo2)
}

pub(crate) fn running_processes(state: &AppState) -> (bool, bool) {
    process_running_pair(state.game().detect.process_name())
}

/// Packs logs and install state into a zip on the desktop for the player to
/// send to the build author, and shows it in Explorer.
#[tauri::command]
pub async fn export_report(app: AppHandle) -> CmdResult<PathBuf> {
    let state = app.state::<AppState>();
    let settings = state.settings.lock().unwrap().clone();
    let latest = state.manifest.lock().unwrap().as_ref().map(|m| (m.build_version.clone(), m.game_version.clone()));
    let now = time::OffsetDateTime::now_utc();
    let stamp = now
        .format(time::macros::format_description!("[year]-[month]-[day]_[hour]-[minute]-[second]"))
        .map_err(err)?;
    let dir = app.path().desktop_dir().or_else(|_| app.path().download_dir()).map_err(err)?;
    let dest = dir.join(format!("Tessera-report-{stamp}.zip"));
    let launcher_logs: Vec<(String, PathBuf)> = app
        .path()
        .app_log_dir()
        .ok()
        .and_then(|d| std::fs::read_dir(d).ok())
        .into_iter()
        .flatten()
        .flatten()
        .map(|e| (format!("launcher/{}", e.file_name().to_string_lossy()), e.path()))
        .collect();

    let inst = Instance::new(&settings.instance_dir);
    let (game_running, mo2_running) = running_processes(&app.state::<AppState>());
    let game = app.state::<AppState>().game();
    let game_dir = settings.game_dir();
    let installed = State::load(&install::state_path(&inst)).unwrap_or_default();
    let yes_no = |b: bool| if b { "yes" } else { "no" };
    let summary = format!(
        "Tessera {version}\n\
         Created: {stamp} UTC\n\
         OS: {os}\n\
         Instance: {instance} (MO2 installed: {mo2})\n\
         Game: {name}, {game} (found: {found}, REDmod: {redmod})\n\
         Game exe: {exe}\n\
         Manifest URL: {url}\n\
         Installed build: {installed}\n\
         Latest build: {latest}\n\
         Running: game {game_running}, MO2 {mo2_running}\n",
        version = app.package_info().version,
        os = System::long_os_version().unwrap_or_default(),
        instance = settings.instance_dir.display(),
        mo2 = yes_no(inst.is_installed()),
        name = game.id,
        game = game_dir.map_or_else(|| "not set".into(), |d| d.display().to_string()),
        found = yes_no(game_dir.is_some_and(|d| game.detect.is_game_dir(d))),
        redmod = yes_no(game_dir.is_some_and(game::has_redmod)),
        exe = game_dir.and_then(|d| game.detect.exe_version(d)).map_or_else(
            || "unknown".into(),
            |v| format!("patch {} (product {:?}, file {:?})", v.patch(), v.product, v.file)
        ),
        url = settings.channel_url(game).unwrap_or_else(|| "none".into()),
        installed = installed.build_version.as_deref().unwrap_or("none"),
        latest = latest.map_or_else(|| "not fetched".into(), |(v, g)| format!("{v} (game {g})")),
        game_running = yes_no(game_running),
        mo2_running = yes_no(mo2_running),
    );
    log::info!("writing report {}", dest.display());

    let profile = profile(&inst);
    let game_dir = settings.game_dir().map(Path::to_owned);
    let path = dest.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let input = report::ReportInput {
            summary,
            inst: &inst,
            profile: &profile,
            game_dir: game_dir.as_deref(),
            extra: launcher_logs,
        };
        report::write_report(&path, &input)
    })
    .await
    .map_err(err)?
    .map_err(|e| format!("Не удалось создать отчёт: {e}"))?;
    let _ = tauri_plugin_opener::reveal_item_in_dir(&dest);
    Ok(dest)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LauncherUpdate {
    version: String,
    current_version: String,
    notes: Option<String>,
}

/// Updates are signed; without the author's public key in `tauri.conf.json`
/// no update could be verified, so the launcher doesn't offer any.
fn updater_configured(app: &AppHandle) -> bool {
    app.config()
        .plugins
        .0
        .get("updater")
        .and_then(|c| c["pubkey"].as_str())
        .is_some_and(|k| !k.trim().is_empty())
}

#[tauri::command]
pub async fn check_launcher_update(app: AppHandle) -> CmdResult<Option<LauncherUpdate>> {
    if !updater_configured(&app) {
        return Ok(None);
    }
    let update = app.updater().map_err(err)?.check().await.map_err(|e| {
        log::warn!("launcher update check: {e}");
        format!("Не удалось проверить обновления лаунчера: {e}")
    })?;
    let info = update.as_ref().map(|u| LauncherUpdate {
        version: u.version.clone(),
        current_version: u.current_version.clone(),
        notes: u.body.clone(),
    });
    if let Some(u) = &info {
        log::info!("launcher {} available (running {})", u.version, u.current_version);
    }
    *app.state::<AppState>().launcher_update.lock().unwrap() = update;
    Ok(info)
}

/// Downloads the signed installer and runs it. On Windows the installer
/// closes the launcher itself and starts the new version when done.
#[tauri::command]
pub async fn install_launcher_update(app: AppHandle) -> CmdResult<()> {
    let state = app.state::<AppState>();
    if state.update.lock().unwrap().is_some() {
        return Err("Дождитесь окончания обновления сборки".into());
    }
    if state.backup.lock().unwrap().is_some() {
        return Err(crate::backup::BACKUP_RUNNING.into());
    }
    let update = state.launcher_update.lock().unwrap().clone().ok_or("Обновление лаунчера не найдено")?;
    log::info!("installing launcher {}", update.version);
    update.download_and_install(|_, _| {}, || {}).await.map_err(|e| {
        log::error!("launcher update: {e}");
        format!("Не удалось обновить лаунчер: {e}")
    })?;
    app.restart()
}
