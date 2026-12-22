//! Turns "what the manifest wants" + "what is installed" into concrete
//! actions and the resulting `modlist.txt`.

use std::collections::{BTreeSet, HashMap, HashSet};

use serde::Serialize;

use crate::manifest::{Manifest, ModEntry, ModSpec};
use crate::modlist::{Entry, EntryState, ModList};
use crate::state::State;
use crate::{Error, Result};

/// Separator of the player's section at the bottom (highest priority): their
/// mods and separators live under it (see `target_modlist`); updates never
/// touch them.
pub const USER_SEPARATOR: &str = "LYNO USER MODS";

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "action", rename_all = "camelCase")]
pub enum Action {
    Mo2,
    Base,
    /// Download and install a mod that isn't present.
    Install { id: String },
    /// Content changed: download the new package and replace the folder.
    Update { id: String, from_folder: String },
    /// Same package, but the installed folder is damaged (see
    /// [`crate::verify`]): download it again and replace the folder.
    Repair { id: String, from_folder: String },
    /// Same content, new folder name.
    Rename { id: String, from_folder: String },
    /// Managed mod no longer in the build.
    Remove { id: String, folder: String },
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct UpdatePlan {
    pub actions: Vec<Action>,
    pub modlist: ModList,
    pub modlist_changed: bool,
    /// Bytes to download.
    pub download_size: u64,
}

impl UpdatePlan {
    pub fn is_up_to_date(&self) -> bool {
        self.actions.is_empty() && !self.modlist_changed
    }
}

pub fn plan(manifest: &Manifest, state: &State, current: &ModList) -> UpdatePlan {
    let mut actions = Vec::new();
    let mut download_size = 0;

    if let Some(mo2) = &manifest.mo2 {
        if state.mo2_version.as_deref() != Some(manifest.mo2_version.as_str()) || state.mo2_damaged {
            actions.push(Action::Mo2);
            download_size += mo2.size;
        }
    }

    if state.base_hash.as_deref() != Some(manifest.base.hash.as_str()) || state.base_damaged {
        actions.push(Action::Base);
        download_size += manifest.base.download_size();
    }

    let enabled = enabled_ids(manifest, state, current);
    for spec in manifest.mod_specs().filter(|m| is_wanted(m, state, &enabled)) {
        if let Some(a) = action_for(spec, state) {
            if matches!(a, Action::Install { .. } | Action::Update { .. } | Action::Repair { .. }) {
                download_size += spec.package.download_size();
            }
            actions.push(a);
        }
    }

    let wanted: HashSet<&str> = manifest.mod_specs().map(|m| m.id.as_str()).collect();
    for (id, installed) in &state.mods {
        if !wanted.contains(id.as_str()) {
            actions.push(Action::Remove { id: id.clone(), folder: installed.folder.clone() });
        }
    }

    let modlist = target_modlist(manifest, state, current);
    let modlist_changed = modlist != *current;
    UpdatePlan { actions, modlist, modlist_changed, download_size }
}

fn action_for(spec: &ModSpec, state: &State) -> Option<Action> {
    let Some(installed) = state.mods.get(&spec.id) else {
        return Some(Action::Install { id: spec.id.clone() });
    };
    if installed.hash != spec.package.hash || fomod_choice(spec, state).is_some_and(|c| installed.fomod.as_deref() != Some(c)) {
        return Some(Action::Update { id: spec.id.clone(), from_folder: installed.folder.clone() });
    }
    if installed.damaged {
        return Some(Action::Repair { id: spec.id.clone(), from_folder: installed.folder.clone() });
    }
    (installed.folder != spec.name).then(|| Action::Rename { id: spec.id.clone(), from_folder: installed.folder.clone() })
}

/// The FOMOD choice a build mod should be installed with: the player's, else the author's. `None`:
/// nobody chose, the installer's defaults or whatever the mod was installed with stay.
pub fn fomod_choice<'a>(spec: &'a ModSpec, state: &'a State) -> Option<&'a str> {
    let fomod = spec.fomod.as_ref()?;
    state.fomod.get(&spec.id).or(fomod.default.as_ref()).map(String::as_str)
}

pub fn is_removed(spec: &ModSpec, state: &State) -> bool {
    spec.optional && state.removed.contains(&spec.id)
}

pub fn is_wanted(spec: &ModSpec, state: &State, enabled: &HashSet<&str>) -> bool {
    !spec.optional
        || enabled.contains(spec.id.as_str())
        || (state.want_coop && spec.coop == Some(true))
        || (!is_removed(spec, state) && state.mods.contains_key(&spec.id))
}

pub fn request_enable(manifest: &Manifest, state: &mut State, id: &str) -> Result<()> {
    let spec = manifest
        .mod_specs()
        .find(|m| m.id == id)
        .ok_or_else(|| Error::Manifest(format!("mod {id:?} is not in the manifest")))?;
    if !spec.optional {
        return Err(Error::Manifest(format!("mod {id:?} is not optional")));
    }
    state.removed.remove(id);
    state.picked.insert(id.to_owned());
    Ok(())
}

/// Whether a build mod ends up enabled. An installed optional mod keeps its
/// current state in `modlist.txt`, whether the player set it in the launcher
/// or in MO2. Core mods follow the manifest, so a framework switched off by
/// accident comes back with the next update.
pub fn is_enabled(spec: &ModSpec, state: &State, current: &ModList) -> bool {
    let chosen = || {
        let Some(installed) = state.mods.get(&spec.id) else { return state.picked.contains(&spec.id).then_some(true) };
        Some(current.get(&installed.folder)?.state == EntryState::Enabled)
    };
    spec.optional.then(chosen).flatten().unwrap_or(spec.enabled)
}

/// `current` with every installed build mod switched as `manifest` has it: the author
/// going to another build wants that build's mod list, while [`is_enabled`] keeps
/// the switches of the one installed.
pub fn as_published(manifest: &Manifest, state: &State, current: &ModList) -> ModList {
    let mut list = current.clone();
    for spec in manifest.mod_specs() {
        let Some(installed) = state.mods.get(&spec.id) else { continue };
        if let Some(e) = list.entries.iter_mut().find(|e| e.name == installed.folder) {
            e.state = if spec.enabled { EntryState::Enabled } else { EntryState::Disabled };
        }
    }
    list
}

pub fn enabled_ids<'a>(manifest: &'a Manifest, state: &State, current: &ModList) -> HashSet<&'a str> {
    let states: HashMap<&str, EntryState> = current.entries.iter().map(|e| (e.name.as_str(), e.state)).collect();
    let is_on = |spec: &ModSpec| -> bool {
        let chosen = || {
            let Some(installed) = state.mods.get(&spec.id) else { return state.picked.contains(&spec.id).then_some(true) };
            Some(*states.get(installed.folder.as_str())? == EntryState::Enabled)
        };
        spec.optional.then(chosen).flatten().unwrap_or(spec.enabled)
    };
    let mut enabled: HashSet<&str> = manifest
        .mod_specs()
        .filter(|m| !is_removed(m, state) && is_on(m))
        .map(|m| m.id.as_str())
        .collect();
    loop {
        let before = enabled.len();
        for m in manifest.mod_specs() {
            if enabled.contains(m.id.as_str()) {
                enabled.extend(m.requires.iter().map(String::as_str));
            }
        }
        if before == enabled.len() {
            return enabled;
        }
    }
}

/// Enabled installed mods that directly require this mod. Transitive chains are
/// protected at each edge; disabled mods do not make a dependency mandatory.
pub fn required_by<'a>(manifest: &'a Manifest, state: &State, list: &ModList, id: &str) -> Vec<&'a ModSpec> {
    manifest.mod_specs().filter(|m| m.id != id && m.requires.iter().any(|d| d == id)
        && !is_removed(m, state) && state.mods.get(&m.id).is_some_and(|h| list.get(&h.folder).is_some_and(|e| e.state == EntryState::Enabled))).collect()
}

pub fn ensure_not_required(manifest: &Manifest, state: &State, list: &ModList, id: &str) -> Result<()> {
    let needed = required_by(manifest, state, list, id);
    if !needed.is_empty() {
        return Err(Error::Manifest(format!("Сначала выключите моды, которым он нужен: {}", needed.iter().map(|m| m.title.as_deref().unwrap_or(&m.name)).collect::<Vec<_>>().join(", "))));
    }
    Ok(())
}

/// The player's switch for an optional build mod. Only edits `list`: the
/// mod stays installed, and [`plan`] keeps the choice across updates.
pub fn set_enabled(manifest: &Manifest, state: &State, list: &mut ModList, id: &str, enabled: bool) -> Result<()> {
    let spec = manifest
        .mod_specs()
        .find(|m| m.id == id)
        .ok_or_else(|| Error::Manifest(format!("mod {id:?} is not in the manifest")))?;
    if !spec.optional {
        return Err(Error::Manifest(format!("mod {id:?} is not optional")));
    }
    if !enabled { ensure_not_required(manifest, state, list, id)?; }
    if enabled {
        for dep in &spec.requires {
            let dependency = manifest.mod_specs().find(|m| m.id == *dep).ok_or_else(|| Error::Manifest(format!("Нет обязательного мода {dep}")))?;
            if is_removed(dependency, state) || !state.mods.get(dep).is_some_and(|h| list.get(&h.folder).is_some_and(|e| e.state == EntryState::Enabled)) {
                return Err(Error::Manifest(format!("Сначала установите и включите обязательный мод: {}", dependency.title.as_deref().unwrap_or(&dependency.name))));
            }
        }
    }
    let folder = &state.mods.get(id).ok_or_else(|| Error::Manifest(format!("mod {id:?} is not installed")))?.folder;
    let entry = list
        .entries
        .iter_mut()
        .find(|e| e.name == *folder)
        .ok_or_else(|| Error::Manifest(format!("mod folder {folder:?} is not in modlist.txt")))?;
    entry.state = if enabled { EntryState::Enabled } else { EntryState::Disabled };
    Ok(())
}

pub struct Ownership<'a> {
    managed_folders: HashSet<&'a str>,
    state_separators: &'a BTreeSet<String>,
    manifest_mods: HashSet<&'a str>,
    manifest_separators: HashSet<String>,
}

impl<'a> Ownership<'a> {
    pub fn new(manifest: &'a Manifest, state: &'a State) -> Self {
        let managed_folders = state.mods.values().map(|m| m.folder.as_str()).collect();
        let mut manifest_mods = HashSet::new();
        let mut manifest_separators = HashSet::new();
        for m in &manifest.mods {
            match m {
                ModEntry::Separator { title, .. } => {
                    manifest_separators.insert(Entry::separator(title).name);
                }
                ModEntry::Mod(spec) if !is_removed(spec, state) => {
                    manifest_mods.insert(spec.name.as_str());
                }
                ModEntry::Mod(_) => {}
            }
        }
        Self { managed_folders, state_separators: &state.separators, manifest_mods, manifest_separators }
    }

    pub fn is_players(&self, e: &Entry) -> bool {
        e.state != EntryState::Unmanaged
            && !self.managed_folders.contains(e.name.as_str())
            && !self.state_separators.contains(&e.name)
            && !self.manifest_mods.contains(e.name.as_str())
            && !self.manifest_separators.contains(&e.name)
    }
}

pub fn is_players(manifest: &Manifest, state: &State, e: &Entry) -> bool {
    e.state != EntryState::Unmanaged
        && !state.is_managed_folder(&e.name)
        && !state.separators.contains(&e.name)
        && !manifest.mods.iter().any(|m| match m {
            ModEntry::Separator { title, .. } => Entry::separator(title).name == e.name,
            ModEntry::Mod(m) => m.name == e.name && !is_removed(m, state),
        })
}

pub fn target_modlist(manifest: &Manifest, state: &State, current: &ModList) -> ModList {
    let enabled = enabled_ids(manifest, state, current);
    let ownership = Ownership::new(manifest, state);
    let user_sep = Entry::separator(USER_SEPARATOR);
    let tail_at = current.entries.iter().position(|e| e.name == user_sep.name).unwrap_or(current.entries.len());
    let (head, tail) = current.entries.split_at(tail_at);
    let mut head_by_name: HashMap<&str, &Entry> = HashMap::with_capacity(head.len());
    for e in head {
        head_by_name.entry(e.name.as_str()).or_insert(e);
    }
    let own_version = |m: &ModSpec| {
        (!is_wanted(m, state, &enabled))
            .then(|| head_by_name.get(m.name.as_str()).copied())
            .flatten()
    };
    let in_place: HashSet<&str> = manifest.mod_specs().filter_map(own_version).map(|e| e.name.as_str()).collect();

    let mut entries: Vec<Entry> = current.entries.iter().filter(|e| e.state == EntryState::Unmanaged).cloned().collect();
    for e in &manifest.mods {
        entries.extend(match e {
            ModEntry::Separator { title, .. } => Some(Entry::separator(title)),
            ModEntry::Mod(m) if !is_wanted(m, state, &enabled) => own_version(m).cloned(),
            ModEntry::Mod(m) if enabled.contains(m.id.as_str()) => Some(Entry::enabled(&m.name)),
            ModEntry::Mod(m) => Some(Entry::disabled(&m.name)),
        });
    }
    let user: Vec<Entry> = head
        .iter()
        .filter(|e| !in_place.contains(e.name.as_str()))
        .chain(tail)
        .filter(|e| ownership.is_players(e) && e.name != user_sep.name)
        .cloned()
        .collect();
    if !user.is_empty() {
        entries.push(user_sep);
        entries.extend(user);
    }

    ModList { entries }
}

/// The list of the Coop profile: the build's mods as the author has them on in Coop
/// ([`ModSpec::coop`]), the player's switches ignored, and every other folder of `mods/` off, so
/// nothing of the player's loads. NightCoop only compares mod sets, it can't make them equal:
/// the launcher does, by writing this before each Coop start. Game DLC entries (`*`) carry over.
/// `on_disk`: the folders of `mods/`, which MO2 would otherwise add to a profile that lacks them.
pub fn coop_modlist(manifest: &Manifest, state: &State, current: &ModList, on_disk: &[String]) -> ModList {
    let mut build = Vec::new();
    for e in &manifest.mods {
        match e {
            ModEntry::Separator { title, .. } => build.push(Entry::separator(title)),
            ModEntry::Mod(m) => {
                let Some(installed) = state.mods.get(&m.id) else { continue };
                build.push(if m.coop == Some(true) { Entry::enabled(&installed.folder) } else { Entry::disabled(&installed.folder) });
            }
        }
    }
    let in_build: HashSet<&str> = build.iter().map(|e| e.name.as_str()).collect();
    let mut entries: Vec<Entry> = current.entries.iter().filter(|e| e.state == EntryState::Unmanaged).cloned().collect();
    let mut others: Vec<&str> = current.entries.iter().filter(|e| e.state != EntryState::Unmanaged).map(|e| e.name.as_str()).chain(on_disk.iter().map(String::as_str)).collect();
    let mut seen = HashSet::new();
    others.retain(|n| !in_build.contains(n) && seen.insert(*n));
    entries.extend(others.into_iter().map(Entry::disabled));
    entries.extend(build);
    ModList { entries }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::manifest::tests::{manifest, spec};
    use crate::state::InstalledMod;

    #[test]
    fn coop_list_is_the_authors_set_and_nothing_of_the_players() {
        let on = |id: &str, coop| ModSpec { coop: Some(coop), ..spec(id, "h") };
        let m = manifest(vec![
            ModEntry::Separator { title: "Core".into(), color: None },
            ModEntry::Mod(on("cet", true)),
            ModEntry::Mod(on("extra", false)),
            ModEntry::Mod(on("new", true)),
        ]);
        let st = state(Some("base"), &[("cet", "cet folder", "h"), ("extra", "extra folder", "h")]);
        let current = ModList {
            entries: vec![
                Entry { name: "DLC: EP1".into(), state: EntryState::Unmanaged },
                Entry::enabled("Mine"),
                Entry::disabled("cet folder"),
                Entry::enabled("extra folder"),
                Entry::separator(USER_SEPARATOR),
            ],
        };
        let list = coop_modlist(&m, &st, &current, &["Mine".into(), "Stray".into()]);
        assert_eq!(
            list.entries,
            [
                Entry { name: "DLC: EP1".into(), state: EntryState::Unmanaged },
                Entry::disabled("Mine"),
                Entry::disabled(Entry::separator(USER_SEPARATOR).name),
                Entry::disabled("Stray"),
                Entry::separator("Core"),
                Entry::enabled("cet folder"),
                Entry::disabled("extra folder"),
            ],
            "player's switches are ignored, a mod not installed has no entry, strays are off"
        );
    }

    fn state(base: Option<&str>, mods: &[(&str, &str, &str)]) -> State {
        State {
            build_version: None,
            mo2_version: None,
            mo2_files: vec![],
            mo2_damaged: false,
            base_hash: base.map(Into::into),
            base_files: vec![],
            base_damaged: false,
            last_update: None,
            removed: Default::default(),
            picked: Default::default(),
            answers: Default::default(),
            fomod: Default::default(),
            separators: Default::default(),
            want_coop: false,
            mods: mods
                .iter()
                .map(|(id, folder, hash)| (id.to_string(), InstalledMod { folder: folder.to_string(), hash: hash.to_string(), damaged: false, reset_settings: false, fomod: None }))
                .collect(),
        }
    }

    #[test]
    fn only_enabled_dependents_protect_their_actual_dependencies() {
        let mut gameplay = optional("gameplay", "h", true);
        gameplay.requires = vec!["library".into()];
        let m = manifest(vec![ModEntry::Mod(optional("library", "h", true)), ModEntry::Mod(gameplay), ModEntry::Mod(optional("other", "h", true))]);
        let st = state(Some("base"), &[("library", "library folder", "h"), ("gameplay", "gameplay folder", "h"), ("other", "other folder", "h")]);
        let mut list = ModList { entries: vec![Entry::enabled("library folder"), Entry::enabled("gameplay folder"), Entry::enabled("other folder")] };
        let original = list.clone();
        assert!(set_enabled(&m, &st, &mut list, "library", false).unwrap_err().to_string().contains("gameplay folder"));
        assert_eq!(list, original, "failed operation is atomic");
        set_enabled(&m, &st, &mut list, "other", false).unwrap();
        set_enabled(&m, &st, &mut list, "gameplay", false).unwrap();
        set_enabled(&m, &st, &mut list, "library", false).unwrap();
        assert!(set_enabled(&m, &st, &mut list, "gameplay", true).is_err());
        set_enabled(&m, &st, &mut list, "library", true).unwrap();
        set_enabled(&m, &st, &mut list, "gameplay", true).unwrap();
    }

    #[test]
    fn updates_restore_only_dependencies_of_enabled_mods_transitively() {
        let mut gameplay = optional("gameplay", "h", true);
        gameplay.requires = vec!["library".into()];
        let mut library = optional("library", "h", true);
        library.requires = vec!["runtime".into()];
        let m = manifest(vec![ModEntry::Mod(optional("runtime", "h", true)), ModEntry::Mod(library), ModEntry::Mod(gameplay), ModEntry::Mod(optional("other", "h", true))]);
        let mut st = state(Some("base"), &[("gameplay", "gameplay folder", "h")]);
        st.removed.extend(["library".into(), "runtime".into(), "other".into()]);
        let current = ModList { entries: vec![Entry::enabled("gameplay folder")] };
        let p = plan(&m, &st, &current);
        assert_eq!(p.actions, [Action::Install { id: "runtime".into() }, Action::Install { id: "library".into() }]);
        assert_eq!(p.modlist.get("library folder").unwrap().state, EntryState::Enabled);
        assert_eq!(p.modlist.get("runtime folder").unwrap().state, EntryState::Enabled);
        assert!(p.modlist.get("other folder").is_none());
        let off = ModList { entries: vec![Entry::disabled("gameplay folder")] };
        let p = plan(&m, &st, &off);
        assert!(p.actions.is_empty());
        assert!(p.modlist.get("library folder").is_none());
    }

    #[test]
    fn fresh_install_installs_everything() {
        let m = manifest(vec![
            ModEntry::Separator { title: "Core".into(), color: None },
            ModEntry::Mod(spec("cet", "h1")),
            ModEntry::Mod(spec("r4x", "h2")),
        ]);
        let p = plan(&m, &State::default(), &ModList::default());
        assert_eq!(
            p.actions,
            [Action::Base, Action::Install { id: "cet".into() }, Action::Install { id: "r4x".into() }]
        );
        assert_eq!(p.download_size, 15);
        let names: Vec<_> = p.modlist.entries.iter().map(|e| e.name.as_str()).collect();
        assert_eq!(names, ["Core_separator", "cet folder", "r4x folder"]);
    }

    #[test]
    fn diff_update_rename_remove_and_keep_user_mods() {
        let m = manifest(vec![
            ModEntry::Mod(spec("cet", "new")),
            ModEntry::Mod(spec("r4x", "same")),
            ModEntry::Mod(spec("keep", "k")),
        ]);
        let st = state(
            Some("base"),
            &[("cet", "cet folder", "old"), ("r4x", "old r4x", "same"), ("keep", "keep folder", "k"), ("gone", "gone", "g")],
        );
        let current = ModList {
            entries: vec![
                Entry { name: "DLC: EP1".into(), state: EntryState::Unmanaged },
                Entry::enabled("cet folder"),
                Entry::enabled("old r4x"),
                Entry::enabled("gone"),
                Entry::enabled("keep folder"),
                Entry::disabled("My Tweak"),
            ],
        };

        let p = plan(&m, &st, &current);
        assert_eq!(
            p.actions,
            [
                Action::Update { id: "cet".into(), from_folder: "cet folder".into() },
                Action::Rename { id: "r4x".into(), from_folder: "old r4x".into() },
                Action::Remove { id: "gone".into(), folder: "gone".into() },
            ]
        );
        assert_eq!(p.download_size, 5);
        let names: Vec<_> = p.modlist.entries.iter().map(|e| e.name.as_str()).collect();
        assert_eq!(names, ["DLC: EP1", "cet folder", "r4x folder", "keep folder", USER_SEPARATOR_FOLDER, "My Tweak"], "the player's mod goes to their section");
        assert_eq!(p.modlist.get("My Tweak").unwrap().state, EntryState::Disabled);
    }

    #[test]
    fn up_to_date_is_stable() {
        let m = manifest(vec![ModEntry::Mod(spec("cet", "h"))]);
        let st = state(Some("base"), &[("cet", "cet folder", "h")]);
        let first = plan(&m, &st, &ModList::default());
        let second = plan(&m, &st, &first.modlist);
        assert!(second.is_up_to_date(), "{second:?}");
    }

    #[test]
    fn damaged_mods_and_base_are_downloaded_again() {
        let m = manifest(vec![ModEntry::Mod(spec("cet", "h")), ModEntry::Mod(spec("r4x", "new")), ModEntry::Mod(spec("ok", "o"))]);
        let mut st = state(Some("base"), &[("cet", "cet folder", "h"), ("r4x", "r4x folder", "old"), ("ok", "ok folder", "o")]);
        st.base_damaged = true;
        st.mods.get_mut("cet").unwrap().damaged = true;
        st.mods.get_mut("r4x").unwrap().damaged = true;

        let p = plan(&m, &st, &ModList::default());
        assert_eq!(
            p.actions,
            [
                Action::Base,
                Action::Repair { id: "cet".into(), from_folder: "cet folder".into() },
                Action::Update { id: "r4x".into(), from_folder: "r4x folder".into() },
            ],
            "a damaged mod with a newer package is just updated"
        );
        assert_eq!(p.download_size, 15);
    }

    #[test]
    fn players_entries_go_over_the_build() {
        let m = manifest(vec![
            ModEntry::Separator { title: "Weapons".into(), color: None },
            ModEntry::Mod(spec("gun", "g")),
            ModEntry::Mod(spec("new", "n")),
            ModEntry::Mod(optional("knife", "k", true)),
            ModEntry::Separator { title: "Cars".into(), color: None },
            ModEntry::Mod(spec("car", "c")),
        ]);
        let mut st = state(Some("base"), &[("gun", "old gun", "g"), ("gone", "gone", "x"), ("car", "car folder", "c")]);
        st.removed = ["knife".to_string()].into();
        let current = ModList {
            entries: vec![
                Entry::enabled("At Top"),
                Entry::separator("Weapons"),
                Entry::enabled("My Sight"),
                Entry::enabled("old gun"),
                Entry::disabled("My Ammo"),
                Entry::enabled("gone"),
                Entry::enabled("knife folder"),
                Entry::separator("My Stuff in MO2"),
                Entry::enabled("In It"),
                Entry::separator("Cars"),
                Entry::enabled("car folder"),
                Entry::separator(USER_SEPARATOR),
                Entry::enabled("Mine"),
            ],
        };

        let p = plan(&m, &st, &current);
        let names: Vec<_> = p.modlist.entries.iter().map(|e| e.name.as_str()).collect();
        assert_eq!(
            names,
            [
                "Weapons_separator",
                "gun folder",
                "new folder",
                "knife folder",
                "Cars_separator",
                "car folder",
                USER_SEPARATOR_FOLDER,
                "At Top",
                "My Sight",
                "My Ammo",
                "My Stuff in MO2_separator",
                "In It",
                "Mine",
            ],
            "the player's go down in their order; their version of a build mod keeps its place"
        );
        assert_eq!(p.modlist.get("My Ammo").unwrap().state, EntryState::Disabled);

        let st = State { mods: state(Some("base"), &[("gun", "gun folder", "g"), ("new", "new folder", "n"), ("car", "car folder", "c")]).mods, ..st };
        assert!(plan(&m, &st, &p.modlist).is_up_to_date(), "the player's places are not an update");
    }

    const USER_SEPARATOR_FOLDER: &str = "LYNO USER MODS_separator";

    fn optional(id: &str, hash: &str, enabled: bool) -> ModSpec {
        ModSpec { optional: true, enabled, ..spec(id, hash) }
    }

    #[test]
    fn going_to_another_build_takes_its_switches() {
        let m = manifest(vec![ModEntry::Mod(optional("hd", "h", true)), ModEntry::Mod(optional("lut", "l", false))]);
        let st = state(Some("base"), &[("hd", "old hd", "old"), ("lut", "lut folder", "l")]);
        let current = ModList { entries: vec![Entry::disabled("old hd"), Entry::enabled("lut folder"), Entry::disabled("Mine")] };
        let p = plan(&m, &st, &as_published(&m, &st, &current));
        assert_eq!(p.modlist.entries, [Entry::enabled("hd folder"), Entry::disabled("lut folder"), Entry::separator(USER_SEPARATOR), Entry::disabled("Mine")]);
    }

    #[test]
    fn optional_mods_keep_the_players_choice() {
        let m = manifest(vec![
            ModEntry::Mod(spec("cet", "h")),
            ModEntry::Mod(optional("hd", "new", true)),
            ModEntry::Mod(optional("lut", "l", false)),
            ModEntry::Mod(optional("fresh", "f", true)),
        ]);
        let st = state(Some("base"), &[("cet", "cet folder", "h"), ("hd", "old hd", "old"), ("lut", "lut folder", "l")]);
        // The player switched CET and HD off and the LUT on in MO2.
        let current = ModList {
            entries: vec![Entry::disabled("cet folder"), Entry::disabled("old hd"), Entry::enabled("lut folder")],
        };

        let p = plan(&m, &st, &current);
        let state_of = |name: &str| p.modlist.get(name).unwrap().state;
        assert_eq!(state_of("cet folder"), EntryState::Enabled, "required mods follow the manifest");
        assert_eq!(state_of("hd folder"), EntryState::Disabled, "choice survives an update with a rename");
        assert_eq!(state_of("lut folder"), EntryState::Enabled);
        assert_eq!(state_of("fresh folder"), EntryState::Enabled, "new optional mod gets the author's default");
    }

    #[test]
    fn removed_optional_mods_stay_away() {
        let m = manifest(vec![
            ModEntry::Mod(spec("cet", "h")),
            ModEntry::Mod(optional("hd", "new", true)),
            ModEntry::Mod(optional("lut", "l", true)),
        ]);
        let mut st = state(Some("base"), &[("cet", "cet folder", "h")]);
        st.removed = ["hd".to_string(), "cet".to_string()].into();
        let current = ModList { entries: vec![Entry::enabled("cet folder"), Entry::enabled("hd folder")] };

        let p = plan(&m, &st, &current);
        assert_eq!(p.actions, [Action::Install { id: "lut".into() }], "an update of a removed mod is not for this player");
        let names: Vec<_> = p.modlist.entries.iter().map(|e| e.name.as_str()).collect();
        assert_eq!(
            names,
            ["cet folder", "hd folder", "lut folder"],
            "a core mod ignores the mark; a folder by the removed mod's name is the player's own and stays"
        );
    }

    #[test]
    fn a_new_fomod_choice_installs_the_mod_again() {
        let fomod = |default: Option<&str>| crate::manifest::FomodSpec { config: crate::manifest::tests::package("cfg"), default: default.map(Into::into) };
        let m = manifest(vec![ModEntry::Mod(ModSpec { fomod: Some(fomod(Some("author"))), ..spec("hud", "h") })]);
        let mut st = state(Some("base"), &[("hud", "hud folder", "h")]);
        let list = ModList { entries: vec![Entry::enabled("hud folder")] };
        st.mods.get_mut("hud").unwrap().fomod = Some("author".into());
        assert!(plan(&m, &st, &list).is_up_to_date());

        st.fomod.insert("hud".into(), "mine".into());
        assert_eq!(plan(&m, &st, &list).actions, [Action::Update { id: "hud".into(), from_folder: "hud folder".into() }]);
        st.mods.get_mut("hud").unwrap().fomod = Some("mine".into());
        assert!(plan(&m, &st, &list).is_up_to_date());

        let m = manifest(vec![ModEntry::Mod(ModSpec { fomod: Some(fomod(None)), ..spec("hud", "h") })]);
        let mut st = state(Some("base"), &[("hud", "hud folder", "h")]);
        assert!(plan(&m, &st, &list).is_up_to_date(), "installed with the installer's defaults, none asked");
        st.mods.get_mut("hud").unwrap().fomod = Some("mine".into());
        assert!(plan(&m, &st, &list).is_up_to_date(), "the author dropped their choice: the player's stays");
    }

    #[test]
    fn set_enabled_toggles_only_installed_optional_mods() {
        let m = manifest(vec![ModEntry::Mod(spec("cet", "h")), ModEntry::Mod(optional("hd", "h", true))]);
        let st = state(Some("base"), &[("cet", "cet folder", "h"), ("hd", "hd folder", "h")]);
        let mut list = plan(&m, &st, &ModList::default()).modlist;

        set_enabled(&m, &st, &mut list, "hd", false).unwrap();
        assert_eq!(list.get("hd folder").unwrap().state, EntryState::Disabled);
        assert!(plan(&m, &st, &list).is_up_to_date(), "the choice is not an update");

        assert!(set_enabled(&m, &st, &mut list, "cet", false).is_err());
        assert!(set_enabled(&m, &state(Some("base"), &[]), &mut list, "hd", true).is_err());
        assert!(set_enabled(&m, &st, &mut list, "nope", true).is_err());
    }

    #[test]
    fn ownership_index_matches_is_players() {
        let m = manifest(vec![
            ModEntry::Separator { title: "Core".into(), color: None },
            ModEntry::Mod(spec("cet", "h")),
            ModEntry::Mod(optional("opt", "h2", true)),
        ]);
        let mut st = state(Some("base"), &[("cet", "cet folder", "h")]);
        st.removed.insert("opt".into());
        st.separators.insert("OldSep_separator".into());
        let ownership = Ownership::new(&m, &st);
        let samples = [
            Entry::enabled("cet folder"),
            Entry::enabled("opt folder"),
            Entry::separator("Core"),
            Entry::separator("OldSep"),
            Entry::enabled("PlayerMod"),
            Entry { name: "DLC".into(), state: EntryState::Unmanaged },
        ];
        for e in &samples {
            assert_eq!(ownership.is_players(e), is_players(&m, &st, e), "{}", e.name);
        }
    }

    #[test]
    fn external_mo2_plans_mo2_action_before_base() {
        let mut m = manifest(vec![ModEntry::Mod(spec("cet", "h1"))]);
        m.mo2 = Some(crate::manifest::Mo2Spec { url: "https://example.invalid/mo2.7z".into(), size: 80 });
        let p = plan(&m, &State::default(), &ModList::default());
        assert_eq!(p.actions, [Action::Mo2, Action::Base, Action::Install { id: "cet".into() }]);
        assert_eq!(p.download_size, 90);

        let mut st = state(Some("base"), &[("cet", "cet folder", "h1")]);
        st.mo2_version = Some("2.5.2".into());
        let list = ModList { entries: vec![Entry::enabled("cet folder")] };
        assert!(plan(&m, &st, &list).is_up_to_date());

        st.mo2_damaged = true;
        assert_eq!(plan(&m, &st, &list).actions, [Action::Mo2]);
    }

    #[test]
    fn disabled_optional_mods_are_skipped_until_picked_required_or_wanted_for_coop() {
        let mut coop_mod = optional("nightcoop", "nc", false);
        coop_mod.coop = Some(true);
        let mut dep = optional("dep", "d", false);
        dep.coop = Some(false);
        let mut opt_on_demand = optional("extra", "e", false);
        opt_on_demand.requires = vec!["dep".into()];
        let m = manifest(vec![
            ModEntry::Mod(spec("cet", "c")),
            ModEntry::Mod(dep),
            ModEntry::Mod(opt_on_demand),
            ModEntry::Mod(coop_mod),
        ]);

        let p = plan(&m, &State::default(), &ModList::default());
        assert_eq!(p.actions, [Action::Base, Action::Install { id: "cet".into() }]);
        assert_eq!(p.modlist.entries, [Entry::enabled("cet folder")]);

        let mut st = state(Some("base"), &[("cet", "cet folder", "c")]);
        let list = ModList { entries: vec![Entry::enabled("cet folder")] };
        assert!(plan(&m, &st, &list).is_up_to_date());

        request_enable(&m, &mut st, "extra").unwrap();
        let p = plan(&m, &st, &list);
        assert_eq!(p.actions, [Action::Install { id: "dep".into() }, Action::Install { id: "extra".into() }]);
        assert_eq!(p.modlist.get("dep folder").unwrap().state, EntryState::Enabled);
        assert_eq!(p.modlist.get("extra folder").unwrap().state, EntryState::Enabled);

        let mut coop_st = state(Some("base"), &[("cet", "cet folder", "c")]);
        coop_st.want_coop = true;
        let p = plan(&m, &coop_st, &list);
        assert_eq!(p.actions, [Action::Install { id: "nightcoop".into() }]);
        assert_eq!(p.modlist.get("nightcoop folder").unwrap().state, EntryState::Disabled);
    }
}
