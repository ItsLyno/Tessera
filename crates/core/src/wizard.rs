//! The build's install wizard, in the manner of a FOMOD installer for the whole build: pages of
//! questions ("Погода", "Тело"), each with choices the player picks one or several of. A choice
//! has a picture and turns on a set of optional mods, maybe none ("Без погодного мода"). A FOMOD
//! mod's own installer steps are asked on a page too ([`Item::Fomod`]): such a mod ships as its
//! archive ([`crate::manifest::FomodSpec`]).
//!
//! The answers become the usual records of optional mods: a mod no picked choice has that isn't
//! installed is [`State::removed`] and never downloaded, an installed one is switched off in
//! `modlist.txt`, one not installed yet is [`State::picked`] so it comes in enabled whatever the
//! author's default. The answers themselves are kept in [`State::answers`]: choices may share
//! mods, so the mods alone don't tell which were picked.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::download::Downloader;
use crate::fomod;
use crate::manifest::{Manifest, ModSpec, Package};
use crate::mo2::Instance;
use crate::modlist::{EntryState, ModList};
use crate::plan;
use crate::state::State;
use crate::{Error, Result};

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Setup {
    pub pages: Vec<Page>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub presets: Vec<Preset>,
    /// The pictures of choices and presets (file name → image); set by [`crate::publish::build`].
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub images: Option<Package>,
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
    Question(Question),
    /// The steps of this mod's FOMOD installer.
    #[serde(rename_all = "camelCase")]
    Fomod { mod_id: String },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Question {
    /// Stable across releases: answers are kept by it.
    pub id: String,
    pub title: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub description: String,
    pub pick: Pick,
    pub choices: Vec<Choice>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Pick {
    One,
    Many,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Choice {
    pub id: String,
    pub title: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub description: String,
    /// File name in [`Setup::images`].
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub image: Option<String>,
    /// Manifest mod ids it turns on; none for "without".
    #[serde(default)]
    pub mods: Vec<String>,
    /// Picked when the player hasn't answered.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub default: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Preset {
    pub name: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub description: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub image: Option<String>,
    /// Question id → choice ids; a question left out keeps its defaults.
    pub answers: BTreeMap<String, Vec<String>>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Answers {
    /// Question id → choice ids.
    #[serde(default)]
    pub questions: BTreeMap<String, Vec<String>>,
    /// FOMOD choices by mod id ([`crate::fomod::encode_saved`]).
    #[serde(default)]
    pub fomod: BTreeMap<String, String>,
}

impl Setup {
    pub fn questions(&self) -> impl Iterator<Item = &Question> {
        self.pages.iter().flat_map(|p| &p.items).filter_map(|i| match i {
            Item::Question(q) => Some(q),
            Item::Fomod { .. } => None,
        })
    }

    /// Mods whose FOMOD options the player picks.
    pub fn fomod_mods(&self) -> impl Iterator<Item = &String> {
        self.pages.iter().flat_map(|p| &p.items).filter_map(|i| match i {
            Item::Fomod { mod_id } => Some(mod_id),
            Item::Question(_) => None,
        })
    }

    /// Every mod some choice turns on.
    pub fn mod_ids(&self) -> HashSet<&str> {
        self.questions().flat_map(|q| &q.choices).flat_map(|c| &c.mods).map(String::as_str).collect()
    }

    /// Image file names the setup shows.
    pub fn image_names(&self) -> impl Iterator<Item = &String> {
        let choices = self.questions().flat_map(|q| &q.choices).filter_map(|c| c.image.as_ref());
        choices.chain(self.presets.iter().filter_map(|p| p.image.as_ref()))
    }

    pub fn validate(&self, manifest: &Manifest) -> Result<()> {
        let specs: HashMap<&str, &ModSpec> = manifest.mod_specs().map(|m| (m.id.as_str(), m)).collect();
        let mut questions = HashSet::new();
        for q in self.questions() {
            if !questions.insert(q.id.as_str()) {
                return Err(invalid(format!("вопрос {} повторяется", q.id)));
            }
            if q.choices.is_empty() || (q.pick == Pick::One && q.choices.len() < 2) {
                return Err(invalid(format!("в вопросе «{}» не из чего выбирать", q.title)));
            }
            let mut choices = HashSet::new();
            for c in &q.choices {
                if !choices.insert(c.id.as_str()) {
                    return Err(invalid(format!("вариант {} повторяется в вопросе «{}»", c.id, q.title)));
                }
                for m in &c.mods {
                    let spec = specs.get(m.as_str()).ok_or_else(|| invalid(format!("в сборке нет мода {m}")))?;
                    if !spec.optional {
                        return Err(invalid(format!("{m} — обязательный мод сборки, его нельзя выбрать")));
                    }
                }
            }
        }
        if let Some(m) = self.fomod_mods().find(|m| !specs.get(m.as_str()).is_some_and(|s| s.fomod.is_some())) {
            return Err(invalid(format!("{m} не везёт установщик FOMOD")));
        }
        for preset in &self.presets {
            self.check(&preset.answers).map_err(|e| invalid(format!("пресет «{}»: {e}", preset.name)))?;
        }
        Ok(())
    }

    /// Given answers that break no question: a "one of" answered has exactly one known choice.
    pub fn check(&self, answers: &BTreeMap<String, Vec<String>>) -> Result<()> {
        for (id, picked) in answers {
            let Some(q) = self.questions().find(|q| q.id == *id) else { continue };
            if let Some(c) = picked.iter().find(|c| !q.choices.iter().any(|choice| choice.id == **c)) {
                return Err(Error::Manifest(format!("в вопросе «{}» нет варианта {c}", q.title)));
            }
            if q.pick == Pick::One && picked.len() != 1 {
                return Err(Error::Manifest(format!("в вопросе «{}» выберите один вариант", q.title)));
            }
        }
        Ok(())
    }

    /// Every question's answer: the given one, else the defaults.
    pub fn resolve(&self, given: &BTreeMap<String, Vec<String>>) -> BTreeMap<String, Vec<String>> {
        self.questions()
            .map(|q| {
                let known = |c: &&String| q.choices.iter().any(|choice| choice.id == **c);
                let answer: Option<Vec<String>> = given.get(&q.id).map(|p| p.iter().filter(known).cloned().collect());
                let answer = answer.filter(|a| q.pick == Pick::Many || a.len() == 1).unwrap_or_else(|| defaults(q));
                (q.id.clone(), answer)
            })
            .collect()
    }

    /// The setup for a build of `mods` (id, optional): mods since gone or made core leave the
    /// choices, a choice left without its mods goes, a question left with nothing to pick goes, a
    /// preset that breaks a question is dropped. Packing takes hours; a draft one edit behind the
    /// mod list must not fail it at the end.
    pub fn fit<'a>(&self, mods: impl IntoIterator<Item = (&'a str, bool)>) -> (Option<Setup>, Vec<String>) {
        let known: HashMap<&str, bool> = mods.into_iter().collect();
        let mut warnings = Vec::new();
        let mut pages = Vec::new();
        for page in &self.pages {
            let mut items = Vec::new();
            for item in &page.items {
                match item {
                    Item::Question(q) => {
                        let mut choices = Vec::new();
                        for c in &q.choices {
                            let mods: Vec<String> = c
                                .mods
                                .iter()
                                .filter(|m| match known.get(m.as_str()) {
                                    None => {
                                        warnings.push(format!("install wizard: {m} is not in the build, left out of «{}»", c.title));
                                        false
                                    }
                                    Some(false) => {
                                        warnings.push(format!("install wizard: {m} is a core mod, left out of «{}»", c.title));
                                        false
                                    }
                                    Some(true) => true,
                                })
                                .cloned()
                                .collect();
                            if mods.is_empty() && !c.mods.is_empty() {
                                warnings.push(format!("install wizard: choice «{}» of «{}» has none of its mods left, left out", c.title, q.title));
                                continue;
                            }
                            choices.push(Choice { mods, ..c.clone() });
                        }
                        if choices.is_empty() || (q.pick == Pick::One && choices.len() < 2) {
                            warnings.push(format!("install wizard: question «{}» has nothing to pick, left out", q.title));
                            continue;
                        }
                        items.push(Item::Question(Question { choices, ..q.clone() }));
                    }
                    Item::Fomod { mod_id } if known.contains_key(mod_id.as_str()) => items.push(item.clone()),
                    Item::Fomod { mod_id } => warnings.push(format!("install wizard: {mod_id} has a FOMOD step but is not in the build")),
                }
            }
            if !items.is_empty() {
                pages.push(Page { items, ..page.clone() });
            }
        }
        let mut setup = Setup { pages, presets: Vec::new(), images: self.images.clone() };
        for preset in &self.presets {
            let answers: BTreeMap<String, Vec<String>> = preset
                .answers
                .iter()
                .filter_map(|(id, picked)| {
                    let q = setup.questions().find(|q| q.id == *id)?;
                    Some((id.clone(), picked.iter().filter(|c| q.choices.iter().any(|choice| choice.id == **c)).cloned().collect()))
                })
                .collect();
            match setup.check(&answers) {
                Ok(()) => setup.presets.push(Preset { answers, ..preset.clone() }),
                Err(e) => warnings.push(format!("install wizard: preset «{}» left out: {e}", preset.name)),
            }
        }
        (Some(setup).filter(|s| !s.pages.is_empty()), warnings)
    }
}

/// The author's draft and its pictures, kept with their instance and put into the manifest by
/// [`crate::publish::build`].
pub fn draft_dir(root: &Path) -> PathBuf {
    root.join(".lyno").join("setup")
}

pub fn images_dir(root: &Path) -> PathBuf {
    draft_dir(root).join("images")
}

fn draft_path(root: &Path) -> PathBuf {
    draft_dir(root).join("setup.json")
}

pub fn load_draft(root: &Path) -> Result<Option<Setup>> {
    let path = draft_path(root);
    match std::fs::read_to_string(&path) {
        Ok(text) => Ok(Some(serde_json::from_str(&text)?)),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(Error::io(&path, e)),
    }
}

pub fn save_draft(root: &Path, setup: &Setup) -> Result<()> {
    write_atomic(&draft_path(root), serde_json::to_string_pretty(setup)?.as_bytes())
}

/// Stores a picture for the draft under a name from its content; the same picture is stored once.
/// The launcher hands JPEG: it shrinks every picture before saving.
pub fn save_image(root: &Path, bytes: &[u8]) -> Result<String> {
    let name = format!("{}.jpg", &blake3::hash(bytes).to_hex()[..16]);
    let path = images_dir(root).join(&name);
    if !path.is_file() {
        write_atomic(&path, bytes)?;
    }
    Ok(name)
}

/// A picture the launcher shrank (a `data:` URL, as a canvas gives it) into the draft.
pub fn save_image_data(root: &Path, data_url: &str) -> Result<String> {
    use base64::Engine;
    let data = data_url.split_once(";base64,").map_or(data_url, |(_, d)| d);
    let bytes = base64::engine::general_purpose::STANDARD.decode(data).map_err(|e| Error::Manifest(format!("картинка не читается: {e}")))?;
    save_image(root, &bytes)
}

/// A picture file as a `data:` URL, for the launcher to shrink before [`save_image_data`].
pub fn read_image(path: &Path) -> Result<String> {
    const MAX: u64 = 40 << 20;
    let size = std::fs::metadata(path).map_err(|e| Error::io(path, e))?.len();
    if size > MAX {
        return Err(Error::Manifest("картинка больше 40 МБ".into()));
    }
    let bytes = std::fs::read(path).map_err(|e| Error::io(path, e))?;
    Ok(data_url(&path.to_string_lossy(), &bytes))
}

/// The draft's pictures by file name, for the editor.
pub fn draft_images(root: &Path) -> Result<HashMap<String, String>> {
    let dir = images_dir(root);
    let Ok(entries) = std::fs::read_dir(&dir) else { return Ok(HashMap::new()) };
    let mut out = HashMap::new();
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        if name.ends_with(".tmp") {
            continue;
        }
        let bytes = std::fs::read(entry.path()).map_err(|e| Error::io(entry.path(), e))?;
        out.insert(name.clone(), data_url(&name, &bytes));
    }
    Ok(out)
}

pub fn data_url(name: &str, bytes: &[u8]) -> String {
    use base64::Engine;
    let mime = match name.rsplit_once('.').map(|(_, e)| e.to_ascii_lowercase()).as_deref() {
        Some("png") => "image/png",
        Some("webp") => "image/webp",
        Some("gif") => "image/gif",
        _ => "image/jpeg",
    };
    format!("data:{mime};base64,{}", base64::engine::general_purpose::STANDARD.encode(bytes))
}

fn write_atomic(path: &Path, bytes: &[u8]) -> Result<()> {
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(|e| Error::io(dir, e))?;
    }
    let tmp = path.with_extension("tmp");
    std::fs::write(&tmp, bytes).map_err(|e| Error::io(&tmp, e))?;
    std::fs::rename(&tmp, path).map_err(|e| Error::io(path, e))
}

fn defaults(q: &Question) -> Vec<String> {
    let mut picked: Vec<String> = q.choices.iter().filter(|c| c.default).map(|c| c.id.clone()).collect();
    if q.pick == Pick::One {
        picked.truncate(1);
        if picked.is_empty() {
            picked.extend(q.choices.first().map(|c| c.id.clone()));
        }
    }
    picked
}

/// Downloads a small package of the setup once into `.lyno/<cache>/<hash>/`.
fn fetch(inst: &Instance, dl: &Downloader, package: &Package, cache: &str) -> Result<PathBuf> {
    let dir = inst.root().join(".lyno").join(cache).join(&package.hash[..package.hash.len().min(16)]);
    if !dir.is_dir() {
        let parts_dir = dir.with_extension("parts");
        std::fs::create_dir_all(&parts_dir).map_err(|e| Error::io(&parts_dir, e))?;
        let mut paths = Vec::with_capacity(package.parts.len());
        for (i, part) in package.parts.iter().enumerate() {
            let dest = parts_dir.join(format!("{i:03}"));
            dl.fetch_part(part, &dest, &|| false, &mut |_| {})?;
            paths.push(dest);
        }
        crate::package::unpack(&paths, &dir, &package.hash)?;
        std::fs::remove_dir_all(&parts_dir).map_err(|e| Error::io(&parts_dir, e))?;
    }
    Ok(dir)
}

/// The FOMOD installer of a build mod and its images, from its config package: a few KB, so the
/// wizard asks before the mod itself is downloaded.
pub fn fomod_config(inst: &Instance, dl: &Downloader, spec: &ModSpec) -> Result<(fomod::Installer, HashMap<String, String>)> {
    let config = &spec.fomod.as_ref().ok_or_else(|| Error::Fomod(format!("{} has no FOMOD installer", spec.name)))?.config;
    let dir = fetch(inst, dl, config, "fomod-config")?;
    let read = |name: &str| std::fs::read(dir.join(name)).map_err(|e| Error::io(dir.join(name), e));
    let installer = fomod::Installer::parse(&read(fomod::CONFIG_FILE)?)?;
    let images = serde_json::from_slice(&read(fomod::IMAGES_FILE)?)?;
    Ok((installer, images))
}

/// The setup's pictures as `data:` URLs by file name, downloaded once.
pub fn images(inst: &Instance, dl: &Downloader, setup: &Setup) -> Result<HashMap<String, String>> {
    let Some(package) = &setup.images else { return Ok(HashMap::new()) };
    let dir = fetch(inst, dl, package, "setup-images")?;
    let mut out = HashMap::new();
    for name in setup.image_names() {
        let Ok(bytes) = std::fs::read(dir.join(name)) else { continue };
        out.insert(name.clone(), data_url(name, &bytes));
    }
    Ok(out)
}

/// What the wizard starts from: the answers kept, else ones read from the mods as they are
/// switched, else (before the first install) the defaults.
pub fn current(manifest: &Manifest, state: &State, list: &ModList) -> Answers {
    let Some(setup) = &manifest.setup else { return Answers::default() };
    let mut given = BTreeMap::new();
    if state.build_version.is_some() {
        let specs: HashMap<&str, &ModSpec> = manifest.mod_specs().map(|m| (m.id.as_str(), m)).collect();
        let on = |id: &String| specs.get(id.as_str()).is_some_and(|m| !plan::is_removed(m, state) && plan::is_enabled(m, state, list));
        for q in setup.questions() {
            let all_on: Vec<&Choice> = q.choices.iter().filter(|c| !c.mods.is_empty() && c.mods.iter().all(on)).collect();
            let picked: Vec<String> = match q.pick {
                Pick::Many => all_on.iter().map(|c| c.id.clone()).collect(),
                Pick::One => all_on.first().copied().or_else(|| q.choices.iter().find(|c| c.mods.is_empty())).map(|c| c.id.clone()).into_iter().collect(),
            };
            given.insert(q.id.clone(), picked);
        }
    }
    given.extend(state.answers.clone());
    let fomod = setup
        .fomod_mods()
        .filter_map(|id| manifest.mod_specs().find(|m| m.id == *id))
        .filter_map(|m| Some((m.id.clone(), plan::fomod_choice(m, state)?.to_owned())))
        .collect();
    Answers { questions: setup.resolve(&given), fomod }
}

/// Turns the answers into the records the update reads, see the module docs. Mods the picked
/// ones and the build's other enabled mods require come too.
pub fn apply(manifest: &Manifest, state: &mut State, list: &mut ModList, answers: &Answers) -> Result<()> {
    let setup = manifest.setup.as_ref().ok_or_else(|| Error::Manifest("у сборки нет мастера установки".into()))?;
    setup.check(&answers.questions)?;
    let resolved = setup.resolve(&answers.questions);
    let asked = setup.mod_ids();
    let chosen: HashSet<&str> = setup
        .questions()
        .flat_map(|q| q.choices.iter().filter(|c| resolved[&q.id].contains(&c.id)))
        .flat_map(|c| &c.mods)
        .map(String::as_str)
        .collect();
    let mut on: HashSet<&str> = manifest
        .mod_specs()
        .filter(|m| match asked.contains(m.id.as_str()) {
            true => chosen.contains(m.id.as_str()),
            false => !plan::is_removed(m, state) && plan::is_enabled(m, state, list),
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
    for id in setup.fomod_mods() {
        let has_fomod = manifest.mod_specs().any(|m| m.id == *id && m.fomod.is_some());
        if let Some(choice) = answers.fomod.get(id).filter(|_| has_fomod) {
            state.fomod.insert(id.clone(), choice.clone());
        }
    }
    state.answers = resolved;
    Ok(())
}

/// What an update asks about: questions and FOMOD mods `installed` (the manifest of the build on
/// disk) didn't have, and questions with mods it didn't have. Question ids and FOMOD mod ids.
pub fn pending(manifest: &Manifest, installed: &Manifest) -> Vec<String> {
    let Some(setup) = &manifest.setup else { return Vec::new() };
    let old = installed.setup.as_ref();
    let old_questions: HashSet<&str> = old.into_iter().flat_map(|s| s.questions()).map(|q| q.id.as_str()).collect();
    let old_fomod: HashSet<&str> = old.into_iter().flat_map(|s| s.fomod_mods()).map(String::as_str).collect();
    let known: HashSet<&str> = installed.mod_specs().map(|m| m.id.as_str()).collect();
    setup
        .pages
        .iter()
        .flat_map(|p| &p.items)
        .filter_map(|item| match item {
            Item::Question(q) => {
                let new_mods = q.choices.iter().flat_map(|c| &c.mods).any(|m| !known.contains(m.as_str()));
                (!old_questions.contains(q.id.as_str()) || new_mods).then(|| q.id.clone())
            }
            Item::Fomod { mod_id } => (!old_fomod.contains(mod_id.as_str())).then(|| mod_id.clone()),
        })
        .collect()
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

    fn choice(id: &str, mods: &[&str]) -> Choice {
        Choice { id: id.into(), title: id.into(), description: String::new(), image: None, mods: mods.iter().map(|m| m.to_string()).collect(), default: false }
    }

    fn question(id: &str, pick: Pick, choices: Vec<Choice>) -> Item {
        Item::Question(Question { id: id.into(), title: id.into(), description: String::new(), pick, choices })
    }

    fn setup(items: Vec<Item>) -> Setup {
        Setup { pages: vec![Page { title: "Графика".into(), description: String::new(), items }], ..Default::default() }
    }

    fn build(mods: Vec<ModEntry>, items: Vec<Item>) -> Manifest {
        Manifest { setup: Some(setup(items)), ..manifest(mods) }
    }

    fn answers(pairs: &[(&str, &[&str])]) -> Answers {
        let questions = pairs.iter().map(|(q, c)| (q.to_string(), c.iter().map(|c| c.to_string()).collect())).collect();
        Answers { questions, ..Default::default() }
    }

    fn installed(st: &mut State, id: &str) {
        st.mods.insert(id.into(), InstalledMod { folder: format!("{id} folder"), hash: id.into(), damaged: false, reset_settings: false, fomod: None });
    }

    /// Weather: one of Natural Weather (two mods), Better Sky, nothing. Extras: any of HD, LUT.
    fn weather() -> Vec<Item> {
        vec![
            question("weather", Pick::One, vec![choice("natural", &["nw", "nw-lights"]), Choice { default: true, ..choice("sky", &["sky"]) }, choice("none", &[])]),
            question("extras", Pick::Many, vec![Choice { default: true, ..choice("hd", &["hd"]) }, choice("lut", &["lut"])]),
        ]
    }

    fn weather_mods() -> Vec<ModEntry> {
        let mut mods: Vec<ModEntry> = ["nw", "nw-lights", "sky", "hd", "lut"].iter().map(|id| optional(id, true)).collect();
        mods.insert(0, ModEntry::Mod(spec("cet", "cet")));
        mods
    }

    #[test]
    fn validate_rejects_what_the_wizard_cannot_ask() {
        assert!(build(weather_mods(), weather()).validate().is_ok());
        let error = |items| build(weather_mods(), items).validate().unwrap_err().to_string();
        assert!(error(vec![question("q", Pick::Many, vec![choice("c", &["cet"])])]).contains("cet"), "a core mod is no choice");
        assert!(error(vec![question("q", Pick::Many, vec![choice("c", &["nope"])])]).contains("nope"));
        assert!(error(vec![question("q", Pick::One, vec![choice("c", &["nw"])])]).contains("«q»"), "one of one is no choice");
        assert!(error(vec![question("q", Pick::Many, vec![choice("c", &["nw"]), choice("c", &["sky"])])]).contains("c"), "choice ids are unique");
        assert!(error(vec![Item::Fomod { mod_id: "nw".into() }]).contains("nw"), "a FOMOD item needs the mod's archive");

        let mut m = build(weather_mods(), weather());
        m.setup.as_mut().unwrap().presets = vec![Preset { name: "Всё".into(), description: String::new(), image: None, answers: answers(&[("weather", &["natural", "sky"])]).questions }];
        assert!(m.validate().unwrap_err().to_string().contains("Всё"), "a preset keeps the questions' rules");
    }

    #[test]
    fn unanswered_questions_take_the_defaults() {
        let s = setup(weather());
        let resolved = s.resolve(&answers(&[("extras", &["lut"]), ("gone", &["x"])]).questions);
        assert_eq!(resolved, answers(&[("weather", &["sky"]), ("extras", &["lut"])]).questions);
        assert!(s.check(&answers(&[("weather", &["natural", "sky"])]).questions).is_err());
        assert!(s.check(&answers(&[("weather", &["nope"])]).questions).is_err());
        assert!(s.check(&answers(&[("extras", &[])]).questions).is_ok(), "none of many is an answer");
    }

    #[test]
    fn first_install_downloads_only_the_picked_choices() {
        let m = build(weather_mods(), weather());
        let mut st = State::default();
        let mut list = ModList::default();
        assert_eq!(current(&m, &st, &list).questions, answers(&[("weather", &["sky"]), ("extras", &["hd"])]).questions, "the author's defaults");

        apply(&m, &mut st, &mut list, &answers(&[("weather", &["natural"]), ("extras", &[])])).unwrap();
        let p = plan::plan(&m, &st, &list);
        let installs: Vec<_> = p.actions.iter().filter_map(|a| match a { plan::Action::Install { id } => Some(id.as_str()), _ => None }).collect();
        assert_eq!(installs, ["cet", "nw", "nw-lights"], "a choice brings all its mods, the others aren't downloaded");
        assert_eq!(st.answers, answers(&[("weather", &["natural"]), ("extras", &[])]).questions);
    }

    #[test]
    fn later_answers_switch_installed_mods_and_bring_back_removed_ones() {
        let m = build(weather_mods(), weather());
        let mut st = State { base_hash: Some("base".into()), build_version: Some("1.0".into()), ..Default::default() };
        for id in ["cet", "sky", "hd"] {
            installed(&mut st, id);
        }
        st.removed.extend(["nw".to_string(), "nw-lights".to_string(), "lut".to_string()]);
        let mut list = ModList { entries: vec![Entry::enabled("cet folder"), Entry::enabled("sky folder"), Entry::enabled("hd folder")] };
        assert_eq!(current(&m, &st, &list).questions, answers(&[("weather", &["sky"]), ("extras", &["hd"])]).questions, "read from the mods");

        apply(&m, &mut st, &mut list, &answers(&[("weather", &["none"]), ("extras", &["hd", "lut"])])).unwrap();
        assert_eq!(list.get("sky folder").unwrap().state, EntryState::Disabled, "installed and not picked: off, kept");
        assert!(!st.removed.contains("lut"));
        assert_eq!(plan::plan(&m, &st, &list).actions, [plan::Action::Install { id: "lut".into() }]);
        assert_eq!(current(&m, &st, &list).questions, answers(&[("weather", &["none"]), ("extras", &["hd", "lut"])]).questions, "kept answers");
    }

    #[test]
    fn requirements_come_with_the_choice() {
        let mut gameplay = ModSpec { optional: true, enabled: false, ..spec("gameplay", "g") };
        gameplay.requires = vec!["library".into()];
        let m = build(
            vec![optional("library", false), ModEntry::Mod(gameplay)],
            vec![question("q", Pick::Many, vec![choice("lib", &["library"]), choice("game", &["gameplay"])])],
        );
        let mut st = State::default();
        apply(&m, &mut st, &mut ModList::default(), &answers(&[("q", &["game"])])).unwrap();
        assert!(st.removed.is_empty(), "the gameplay mod needs the library");
    }

    #[test]
    fn apply_refuses_answers_that_break_a_question() {
        let m = build(weather_mods(), weather());
        let mut st = State::default();
        assert!(apply(&m, &mut st, &mut ModList::default(), &answers(&[("weather", &["natural", "sky"])])).is_err());
        assert_eq!(st, State::default());
    }

    #[test]
    fn fit_follows_the_mod_list() {
        let mut draft = setup(vec![
            question("weather", Pick::One, vec![choice("natural", &["nw", "gone"]), choice("sky", &["sky"]), choice("old", &["gone"]), choice("none", &[])]),
            question("core", Pick::Many, vec![choice("cet", &["cet"])]),
            Item::Fomod { mod_id: "missing".into() },
        ]);
        draft.pages.push(Page { title: "Пусто".into(), description: String::new(), items: vec![question("q", Pick::One, vec![choice("a", &["gone"]), choice("b", &["sky2"])])] });
        draft.presets = vec![
            Preset { name: "Небо".into(), description: String::new(), image: None, answers: answers(&[("weather", &["sky"]), ("core", &["cet"])]).questions },
            Preset { name: "Старое".into(), description: String::new(), image: None, answers: answers(&[("weather", &["old"])]).questions },
        ];
        let (fitted, warnings) = draft.fit([("cet", false), ("nw", true), ("sky", true)]);
        let fitted = fitted.unwrap();
        assert_eq!(fitted.pages.len(), 1, "a page with nothing left goes");
        let Item::Question(q) = &fitted.pages[0].items[0] else { panic!() };
        assert_eq!(q.choices.iter().map(|c| c.id.as_str()).collect::<Vec<_>>(), ["natural", "sky", "none"], "a choice left without its mods goes");
        assert_eq!(q.choices[0].mods, ["nw"]);
        assert_eq!(fitted.pages[0].items.len(), 1, "a question with only core mods and an unknown FOMOD mod go");
        assert_eq!(fitted.presets.len(), 1);
        assert_eq!(fitted.presets[0].answers, answers(&[("weather", &["sky"])]).questions);
        assert!(warnings.iter().any(|w| w.contains("Старое")), "{warnings:?}");
        assert!(warnings.iter().any(|w| w.contains("missing")), "{warnings:?}");

        assert_eq!(setup(vec![question("q", Pick::Many, vec![choice("c", &["gone"])])]).fit([]).0, None, "nothing left to ask");
        assert_eq!(setup(weather()).fit(["nw", "nw-lights", "sky", "hd", "lut"].map(|id| (id, true))), (Some(setup(weather())), vec![]));
    }

    #[test]
    fn draft_and_images_live_next_to_the_instance() {
        let dir = tempfile::tempdir().unwrap();
        assert_eq!(load_draft(dir.path()).unwrap(), None);
        save_draft(dir.path(), &setup(weather())).unwrap();
        assert_eq!(load_draft(dir.path()).unwrap(), Some(setup(weather())));
        let name = save_image(dir.path(), b"JPEG").unwrap();
        assert_eq!(save_image(dir.path(), b"JPEG").unwrap(), name, "the same picture once");
        assert_eq!(std::fs::read(images_dir(dir.path()).join(&name)).unwrap(), b"JPEG");
    }

    #[test]
    fn pending_is_what_the_installed_build_did_not_ask() {
        let old = build(weather_mods(), weather());
        let mut new_mods = weather_mods();
        new_mods.push(optional("rain", true));
        let mut items = weather();
        let Item::Question(q) = &mut items[1] else { panic!() };
        q.choices.push(choice("rain", &["rain"]));
        items.push(question("body", Pick::Many, vec![choice("hd-body", &["hd"])]));
        items.push(Item::Fomod { mod_id: "ui".into() });
        let new = build(new_mods, items);
        assert_eq!(pending(&new, &old), ["extras", "body", "ui"]);
        assert_eq!(pending(&old, &old), Vec::<String>::new());
    }
}
