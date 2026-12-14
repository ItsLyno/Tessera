//! The build's install wizard: pages of optional mods the author laid out, groups the player
//! picks one of, presets. The player's picks become the usual records of optional mods: an
//! unpicked mod that isn't installed is [`State::removed`] and never downloaded, an installed
//! one is switched off in `modlist.txt`, a picked one not installed yet is [`State::picked`] so it
//! comes in enabled whatever the author's default.

use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::download::Downloader;
use crate::fomod;
use crate::manifest::{Manifest, ModSpec};
use crate::mo2::Instance;
use crate::modlist::{EntryState, ModList};
use crate::plan;
use crate::state::State;
use crate::{Error, Result};

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Wizard {
    pub pages: Vec<Page>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub presets: Vec<Preset>,
    /// Mods whose FOMOD options the player picks: they ship as their archive ([`crate::manifest::FomodSpec`]).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub fomod: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Page {
    pub title: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub description: String,
    pub items: Vec<Item>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Item {
    Mod {
        id: String,
    },
    Group {
        title: String,
        #[serde(default, skip_serializing_if = "String::is_empty")]
        description: String,
        pick: Pick,
        mods: Vec<String>,
    },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Pick {
    Any,
    One,
    AtMostOne,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Preset {
    pub name: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub description: String,
    /// The wizard's mods this preset has on.
    pub mods: Vec<String>,
}

/// The wizard's mods the player has on.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Choices {
    pub mods: BTreeSet<String>,
    /// FOMOD choices by mod id ([`crate::fomod::encode_saved`]).
    #[serde(default)]
    pub fomod: BTreeMap<String, String>,
}

impl Item {
    pub fn mods(&self) -> &[String] {
        match self {
            Item::Mod { id } => std::slice::from_ref(id),
            Item::Group { mods, .. } => mods,
        }
    }
}

impl Wizard {
    pub fn mod_ids(&self) -> impl Iterator<Item = &String> {
        self.pages.iter().flat_map(|p| &p.items).flat_map(Item::mods)
    }

    fn groups(&self) -> impl Iterator<Item = (&str, Pick, &[String])> {
        self.pages.iter().flat_map(|p| &p.items).filter_map(|i| match i {
            Item::Group { title, pick, mods, .. } => Some((title.as_str(), *pick, mods.as_slice())),
            Item::Mod { .. } => None,
        })
    }

    pub fn validate(&self, manifest: &Manifest) -> Result<()> {
        let specs: HashMap<&str, &ModSpec> = manifest.mod_specs().map(|m| (m.id.as_str(), m)).collect();
        let mut seen = HashSet::new();
        for id in self.mod_ids() {
            let spec = specs.get(id.as_str()).ok_or_else(|| invalid(format!("в сборке нет мода {id}")))?;
            if !spec.optional {
                return Err(invalid(format!("{id} — обязательный мод сборки, его нельзя выбрать")));
            }
            if !seen.insert(id.as_str()) {
                return Err(invalid(format!("{id} встречается дважды")));
            }
        }
        if let Some(id) = self.fomod.iter().find(|id| !specs.get(id.as_str()).is_some_and(|s| s.fomod.is_some())) {
            return Err(invalid(format!("{id} не везёт установщик FOMOD")));
        }
        for (title, pick, mods) in self.groups() {
            let least = if pick == Pick::Any { 1 } else { 2 };
            if mods.len() < least {
                return Err(invalid(format!("в группе «{title}» не из чего выбирать")));
            }
        }
        for preset in &self.presets {
            if let Some(id) = preset.mods.iter().find(|id| !seen.contains(id.as_str())) {
                return Err(invalid(format!("пресет «{}»: мода {id} нет в мастере", preset.name)));
            }
            let picked = preset.mods.iter().cloned().collect();
            self.check(&picked).map_err(|e| invalid(format!("пресет «{}»: {e}", preset.name)))?;
        }
        Ok(())
    }

    /// Picks that break no group: "one of" has exactly one, "at most one" no more.
    pub fn check(&self, picked: &BTreeSet<String>) -> Result<()> {
        for (title, pick, mods) in self.groups() {
            let count = mods.iter().filter(|m| picked.contains(*m)).count();
            match pick {
                Pick::One if count != 1 => return Err(Error::Manifest(format!("в группе «{title}» выберите один вариант"))),
                Pick::AtMostOne if count > 1 => return Err(Error::Manifest(format!("в группе «{title}» можно выбрать только один вариант"))),
                _ => {}
            }
        }
        Ok(())
    }
}

/// The author's draft, kept with their instance and put into the manifest by [`crate::publish::build`].
pub fn draft_path(root: &Path) -> PathBuf {
    root.join(".lyno").join("wizard.json")
}

pub fn load_draft(root: &Path) -> Result<Option<Wizard>> {
    let path = draft_path(root);
    match std::fs::read_to_string(&path) {
        Ok(text) => Ok(Some(serde_json::from_str(&text)?)),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(Error::io(&path, e)),
    }
}

pub fn save_draft(root: &Path, wizard: &Wizard) -> Result<()> {
    let path = draft_path(root);
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(|e| Error::io(dir, e))?;
    }
    let tmp = path.with_extension("json.tmp");
    std::fs::write(&tmp, serde_json::to_string_pretty(wizard)?).map_err(|e| Error::io(&tmp, e))?;
    std::fs::rename(&tmp, &path).map_err(|e| Error::io(&path, e))
}

impl Wizard {
    /// The draft for a build of `mods` (id, optional): mods since gone or made core leave it, a
    /// group left with one mod becomes that mod, a preset that breaks a group is dropped. Packing
    /// takes hours; a draft one edit behind the mod list must not fail it at the end.
    pub fn fit<'a>(&self, mods: impl IntoIterator<Item = (&'a str, bool)>) -> (Option<Wizard>, Vec<String>) {
        let optional: HashMap<&str, bool> = mods.into_iter().collect();
        let mut warnings = Vec::new();
        let mut seen = HashSet::new();
        let mut keep = |id: &String, warnings: &mut Vec<String>| match optional.get(id.as_str()) {
            None => {
                warnings.push(format!("install wizard: {id} is not in the build, left out"));
                false
            }
            Some(false) => {
                warnings.push(format!("install wizard: {id} is a core mod, players can't leave it out"));
                false
            }
            Some(true) if !seen.insert(id.clone()) => {
                warnings.push(format!("install wizard: {id} is asked twice, the second time left out"));
                false
            }
            Some(true) => true,
        };
        let mut pages = Vec::new();
        for page in &self.pages {
            let mut items = Vec::new();
            for item in &page.items {
                match item {
                    Item::Mod { id } => {
                        if keep(id, &mut warnings) {
                            items.push(item.clone());
                        }
                    }
                    Item::Group { title, description, pick, mods } => {
                        let mods: Vec<String> = mods.iter().filter(|id| keep(id, &mut warnings)).cloned().collect();
                        match mods.as_slice() {
                            [] => {}
                            [id] if *pick != Pick::Any => items.push(Item::Mod { id: id.clone() }),
                            _ => items.push(Item::Group { title: title.clone(), description: description.clone(), pick: *pick, mods }),
                        }
                    }
                }
            }
            if !items.is_empty() {
                pages.push(Page { title: page.title.clone(), description: page.description.clone(), items });
            }
        }
        let fomod: Vec<String> = self
            .fomod
            .iter()
            .filter(|id| {
                let known = optional.contains_key(id.as_str());
                if !known {
                    warnings.push(format!("install wizard: {id} has a FOMOD choice but is not in the build"));
                }
                known
            })
            .cloned()
            .collect();
        let mut wizard = Wizard { pages, presets: Vec::new(), fomod };
        for preset in &self.presets {
            let (mods, gone): (Vec<String>, Vec<String>) = preset.mods.iter().cloned().partition(|id| seen.contains(id));
            warnings.extend(gone.iter().map(|id| format!("install wizard: preset {:?}: {id} is not asked, left out", preset.name)));
            match wizard.check(&mods.iter().cloned().collect()) {
                Ok(()) => wizard.presets.push(Preset { mods, ..preset.clone() }),
                Err(e) => warnings.push(format!("install wizard: preset {:?} left out: {e}", preset.name)),
            }
        }
        (Some(wizard).filter(|w| !w.pages.is_empty() || !w.fomod.is_empty()), warnings)
    }
}

/// The FOMOD installer of a build mod and its images, from its config package: downloaded once
/// into `.lyno/fomod-config/`, a few KB, so the wizard asks before the mod itself is downloaded.
pub fn fomod_config(inst: &Instance, dl: &Downloader, spec: &ModSpec) -> Result<(fomod::Installer, HashMap<String, String>)> {
    let config = &spec.fomod.as_ref().ok_or_else(|| Error::Fomod(format!("{} has no FOMOD installer", spec.name)))?.config;
    let dir = inst.root().join(".lyno").join("fomod-config").join(&config.hash[..config.hash.len().min(16)]);
    if !dir.join(fomod::CONFIG_FILE).is_file() {
        let parts_dir = dir.with_extension("parts");
        std::fs::create_dir_all(&parts_dir).map_err(|e| Error::io(&parts_dir, e))?;
        let mut paths = Vec::with_capacity(config.parts.len());
        for (i, part) in config.parts.iter().enumerate() {
            let dest = parts_dir.join(format!("{i:03}"));
            dl.fetch_part(part, &dest, &|| false, &mut |_| {})?;
            paths.push(dest);
        }
        crate::package::unpack(&paths, &dir, &config.hash)?;
        std::fs::remove_dir_all(&parts_dir).map_err(|e| Error::io(&parts_dir, e))?;
    }
    let read = |name: &str| std::fs::read(dir.join(name)).map_err(|e| Error::io(dir.join(name), e));
    let installer = fomod::Installer::parse(&read(fomod::CONFIG_FILE)?)?;
    let images = serde_json::from_slice(&read(fomod::IMAGES_FILE)?)?;
    Ok((installer, images))
}

/// What the wizard starts from: installed mods as they are switched, the rest as the author has them.
pub fn current(manifest: &Manifest, state: &State, list: &ModList) -> Choices {
    let Some(wizard) = &manifest.wizard else { return Choices::default() };
    let asked: HashSet<&str> = wizard.mod_ids().map(String::as_str).collect();
    let mods = manifest
        .mod_specs()
        .filter(|m| asked.contains(m.id.as_str()) && !plan::is_removed(m, state) && plan::is_enabled(m, state, list))
        .map(|m| m.id.clone())
        .collect();
    let fomod = manifest
        .mod_specs()
        .filter_map(|m| Some((m.id.clone(), plan::fomod_choice(m, state)?.to_owned())))
        .collect();
    Choices { mods, fomod }
}

/// Turns the player's picks into the records the update reads, see the module docs. Mods the
/// picked ones and the build's other enabled mods require are picked too.
pub fn apply(manifest: &Manifest, state: &mut State, list: &mut ModList, choices: &Choices) -> Result<()> {
    let wizard = manifest.wizard.as_ref().ok_or_else(|| Error::Manifest("у сборки нет мастера установки".into()))?;
    wizard.check(&choices.mods)?;
    let asked: HashSet<&str> = wizard.mod_ids().map(String::as_str).collect();
    let mut on: HashSet<&str> = manifest
        .mod_specs()
        .filter(|m| {
            if asked.contains(m.id.as_str()) {
                choices.mods.contains(&m.id)
            } else {
                !plan::is_removed(m, state) && plan::is_enabled(m, state, list)
            }
        })
        .map(|m| m.id.as_str())
        .collect();
    loop {
        let before = on.len();
        let needed: Vec<&str> =
            manifest.mod_specs().filter(|m| on.contains(m.id.as_str())).flat_map(|m| m.requires.iter().map(String::as_str)).collect();
        on.extend(needed);
        if before == on.len() {
            break;
        }
    }
    for spec in manifest.mod_specs().filter(|m| on.contains(m.id.as_str()) || asked.contains(m.id.as_str())) {
        let enabled = on.contains(spec.id.as_str());
        match state.mods.get(&spec.id) {
            Some(installed) => {
                if let Some(e) = list.entries.iter_mut().find(|e| e.name == installed.folder) {
                    e.state = if enabled { EntryState::Enabled } else { EntryState::Disabled };
                }
            }
            None if enabled => {
                state.picked.insert(spec.id.clone());
            }
            None => {
                state.picked.remove(&spec.id);
                state.removed.insert(spec.id.clone());
            }
        }
        if enabled {
            state.removed.remove(&spec.id);
        }
    }
    for spec in manifest.mod_specs().filter(|m| m.fomod.is_some()) {
        if let Some(choice) = choices.fomod.get(&spec.id) {
            state.fomod.insert(spec.id.clone(), choice.clone());
        }
    }
    Ok(())
}

/// The wizard's mods `installed` (the manifest of the build on disk) didn't have: an update asks
/// about these.
pub fn pending(manifest: &Manifest, installed: &Manifest) -> Vec<String> {
    let Some(wizard) = &manifest.wizard else { return Vec::new() };
    let known: HashSet<&str> = installed.mod_specs().map(|m| m.id.as_str()).collect();
    let mut asked: Vec<String> = Vec::new();
    for id in wizard.mod_ids().chain(&wizard.fomod) {
        if !known.contains(id.as_str()) && !asked.contains(id) {
            asked.push(id.clone());
        }
    }
    asked
}

fn invalid(message: String) -> Error {
    Error::Manifest(format!("Мастер установки: {message}"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::manifest::tests::{manifest, spec};
    use crate::manifest::ModEntry;
    use crate::modlist::Entry;
    use crate::state::InstalledMod;

    fn optional(id: &str, enabled: bool) -> ModEntry {
        ModEntry::Mod(ModSpec { optional: true, enabled, ..spec(id, id) })
    }

    fn group(pick: Pick, mods: &[&str]) -> Item {
        Item::Group { title: "Цвет".into(), description: String::new(), pick, mods: mods.iter().map(|m| m.to_string()).collect() }
    }

    fn one_mod(id: &str) -> Item {
        Item::Mod { id: id.into() }
    }

    fn wizard(items: Vec<Item>) -> Wizard {
        Wizard { pages: vec![Page { title: "Графика".into(), description: String::new(), items }], ..Default::default() }
    }

    fn build(mods: Vec<ModEntry>, items: Vec<Item>) -> Manifest {
        Manifest { wizard: Some(wizard(items)), ..manifest(mods) }
    }

    fn picks(ids: &[&str]) -> Choices {
        Choices { mods: ids.iter().map(|s| s.to_string()).collect(), ..Default::default() }
    }

    fn installed(st: &mut State, id: &str) {
        st.mods.insert(id.into(), InstalledMod { folder: format!("{id} folder"), hash: id.into(), damaged: false, reset_settings: false, fomod: None });
    }

    #[test]
    fn validate_rejects_what_the_wizard_cannot_ask() {
        let mods = vec![ModEntry::Mod(spec("cet", "cet")), optional("hd", true), optional("lut", false), optional("sky", false)];
        assert!(build(mods.clone(), vec![one_mod("hd"), group(Pick::One, &["lut", "sky"])]).validate().is_ok());

        let error = |items| build(mods.clone(), items).validate().unwrap_err().to_string();
        assert!(error(vec![one_mod("cet")]).contains("cet"), "a core mod is not a choice");
        assert!(error(vec![one_mod("nope")]).contains("nope"));
        assert!(error(vec![one_mod("hd"), group(Pick::Any, &["hd", "lut"])]).contains("hd"), "a mod is asked once");
        assert!(error(vec![group(Pick::One, &["lut"])]).contains("Цвет"), "one of one is no choice");

        let mut m = build(mods.clone(), vec![group(Pick::One, &["lut", "sky"])]);
        m.wizard.as_mut().unwrap().presets = vec![Preset { name: "Всё".into(), description: String::new(), mods: vec!["lut".into(), "sky".into()] }];
        assert!(m.validate().unwrap_err().to_string().contains("Всё"), "a preset keeps the groups' rules");
    }

    #[test]
    fn check_counts_picks_in_groups() {
        let w = wizard(vec![group(Pick::One, &["a", "b"]), group(Pick::AtMostOne, &["c", "d"])]);
        let set = |ids: &[&str]| picks(ids).mods;
        assert!(w.check(&set(&["a"])).is_ok());
        assert!(w.check(&set(&["a", "c"])).is_ok());
        assert!(w.check(&set(&[])).is_err());
        assert!(w.check(&set(&["a", "b"])).is_err());
        assert!(w.check(&set(&["a", "c", "d"])).is_err());
    }

    #[test]
    fn first_install_downloads_only_the_picks() {
        let m = build(
            vec![ModEntry::Mod(spec("cet", "cet")), optional("hd", true), optional("lut", false), optional("other", false)],
            vec![one_mod("hd"), one_mod("lut")],
        );
        let mut st = State::default();
        let mut list = ModList::default();
        assert_eq!(current(&m, &st, &list), picks(&["hd"]), "the author's defaults");

        apply(&m, &mut st, &mut list, &picks(&["lut"])).unwrap();
        let p = plan::plan(&m, &st, &list);
        let installs: Vec<_> = p.actions.iter().filter_map(|a| match a { plan::Action::Install { id } => Some(id.as_str()), _ => None }).collect();
        assert_eq!(installs, ["cet", "lut", "other"], "an unpicked mod is not downloaded, one off the wizard is");
        assert_eq!(p.modlist.get("lut folder").unwrap().state, EntryState::Enabled, "picked against the author's default");
        assert_eq!(p.modlist.get("other folder").unwrap().state, EntryState::Disabled);
    }

    #[test]
    fn later_the_wizard_switches_installed_mods_and_brings_back_removed_ones() {
        let m = build(vec![optional("hd", true), optional("lut", false)], vec![one_mod("hd"), one_mod("lut")]);
        let mut st = State { base_hash: Some("base".into()), ..Default::default() };
        installed(&mut st, "hd");
        st.removed.insert("lut".into());
        let mut list = ModList { entries: vec![Entry::enabled("hd folder")] };
        assert_eq!(current(&m, &st, &list), picks(&["hd"]));

        apply(&m, &mut st, &mut list, &picks(&["lut"])).unwrap();
        assert_eq!(list.get("hd folder").unwrap().state, EntryState::Disabled, "installed and unpicked: switched off, kept");
        assert!(!st.removed.contains("hd"));
        assert!(!st.removed.contains("lut"));
        let p = plan::plan(&m, &st, &list);
        assert_eq!(p.actions, [plan::Action::Install { id: "lut".into() }]);
        assert_eq!(p.modlist.get("lut folder").unwrap().state, EntryState::Enabled);
        assert_eq!(current(&m, &st, &list), picks(&["lut"]), "a pick waiting for its download counts");
    }

    #[test]
    fn requirements_come_with_the_pick() {
        let mut gameplay = ModSpec { optional: true, enabled: false, ..spec("gameplay", "g") };
        gameplay.requires = vec!["library".into()];
        let mut core = spec("core", "c");
        core.requires = vec!["runtime".into()];
        let m = build(
            vec![optional("library", false), optional("runtime", false), ModEntry::Mod(gameplay), ModEntry::Mod(core)],
            vec![one_mod("library"), one_mod("runtime"), one_mod("gameplay")],
        );
        let mut st = State::default();
        let mut list = ModList::default();
        apply(&m, &mut st, &mut list, &picks(&["gameplay"])).unwrap();
        assert_eq!(st.removed, BTreeSet::new(), "the gameplay mod needs the library, the core mod the runtime");
    }

    #[test]
    fn apply_refuses_picks_that_break_a_group() {
        let m = build(vec![optional("a", true), optional("b", false)], vec![group(Pick::One, &["a", "b"])]);
        let mut st = State::default();
        assert!(apply(&m, &mut st, &mut ModList::default(), &picks(&[])).is_err());
        assert_eq!(st, State::default());
    }

    #[test]
    fn fit_follows_the_mod_list() {
        let mut draft = wizard(vec![one_mod("gone"), one_mod("cet"), group(Pick::One, &["lut", "sky", "fog"]), group(Pick::Any, &["old"])]);
        draft.pages.push(Page { title: "Пусто".into(), description: String::new(), items: vec![one_mod("older")] });
        draft.presets = vec![
            Preset { name: "Без неба".into(), description: String::new(), mods: vec!["lut".into(), "gone".into()] },
            Preset { name: "Ничего".into(), description: String::new(), mods: vec![] },
        ];
        let (fitted, warnings) = draft.fit([("cet", false), ("lut", true), ("fog", true)]);
        let fitted = fitted.unwrap();
        assert_eq!(fitted.pages.len(), 1, "an empty page goes");
        assert_eq!(fitted.pages[0].items, [group(Pick::One, &["lut", "fog"])]);
        assert_eq!(fitted.presets.len(), 1);
        assert_eq!(fitted.presets[0].mods, ["lut"]);
        assert_eq!(warnings.len(), 7, "{warnings:?}");
        assert!(warnings.iter().any(|w| w.contains("Ничего")));

        let lone = wizard(vec![group(Pick::One, &["lut", "sky"])]).fit([("lut", true)]);
        assert_eq!(lone.0, Some(wizard(vec![one_mod("lut")])), "one of one is that mod");
        assert_eq!(wizard(vec![one_mod("gone")]).fit([]).0, None, "nothing left to ask");
        assert_eq!(wizard(vec![one_mod("lut")]).fit([("lut", true)]), (Some(wizard(vec![one_mod("lut")])), vec![]));
    }

    #[test]
    fn draft_roundtrips_next_to_the_instance() {
        let dir = tempfile::tempdir().unwrap();
        assert_eq!(load_draft(dir.path()).unwrap(), None);
        let w = wizard(vec![one_mod("hd"), group(Pick::AtMostOne, &["a", "b"])]);
        save_draft(dir.path(), &w).unwrap();
        assert_eq!(load_draft(dir.path()).unwrap(), Some(w));
    }

    #[test]
    fn pending_is_what_the_installed_build_did_not_have() {
        let old = build(vec![optional("hd", true), optional("lut", true)], vec![one_mod("hd")]);
        let new = build(
            vec![optional("hd", true), optional("lut", true), optional("sky", true)],
            vec![one_mod("hd"), one_mod("lut"), one_mod("sky")],
        );
        assert_eq!(pending(&new, &old), ["sky"], "lut was in the build already, with the author's default");
        assert_eq!(pending(&old, &old), Vec::<String>::new());
        let mut with_ui = new.clone();
        with_ui.mods.push(ModEntry::Mod(spec("ui", "ui")));
        with_ui.wizard.as_mut().unwrap().fomod = vec!["ui".into(), "hd".into()];
        assert_eq!(pending(&with_ui, &old), ["sky", "ui"], "a new FOMOD mod on no page is asked too");
    }
}
