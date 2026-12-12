use std::collections::{BTreeMap, HashMap, HashSet};
use std::path::PathBuf;

use serde::{Deserialize, Serialize};

use crate::manifest::Manifest;
use crate::mo2::Instance;
use crate::modlist::{EntryState, ModList};
use crate::state::State;
use crate::{Error, Result};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Session {
    pub profile: String,
    pub original: String,
    pub pool: Vec<String>,
    pub deps: BTreeMap<String, Vec<String>>,
    pub suspects: Vec<String>,
    pub past: Vec<Vec<String>>,
}

pub type Graph = HashMap<String, Vec<String>>;

pub fn graph(manifest: &Manifest, state: &State) -> Graph {
    let folder = |id: &str| state.mods.get(id).map(|m| m.folder.clone());
    manifest
        .mod_specs()
        .filter(|m| !crate::plan::is_removed(m, state))
        .filter_map(|m| Some((folder(&m.id)?, m.requires.iter().filter_map(|d| folder(d)).collect::<Vec<_>>())))
        .filter(|(_, deps)| !deps.is_empty())
        .collect()
}

pub fn protected(manifest: &Manifest, state: &State, graph: &Graph) -> HashSet<String> {
    let core = manifest.mod_specs().filter(|m| !m.optional).filter_map(|m| state.mods.get(&m.id)).map(|m| m.folder.as_str());
    closure(core, |m| graph.get(m).map_or(&[], Vec::as_slice)).into_iter().map(str::to_owned).collect()
}

fn closure<'a>(roots: impl IntoIterator<Item = &'a str>, deps: impl Fn(&str) -> &'a [String]) -> HashSet<&'a str> {
    let mut seen = HashSet::new();
    let mut todo: Vec<&str> = roots.into_iter().collect();
    while let Some(m) = todo.pop() {
        if seen.insert(m) {
            todo.extend(deps(m).iter().map(String::as_str));
        }
    }
    seen
}

fn dependencies_first(names: &[&str], deps: &BTreeMap<String, Vec<String>>) -> Vec<String> {
    fn visit(m: &str, deps: &BTreeMap<String, Vec<String>>, seen: &mut HashSet<String>, out: &mut Vec<String>) {
        if !seen.insert(m.to_owned()) {
            return;
        }
        for d in deps.get(m).into_iter().flatten() {
            visit(d, deps, seen, out);
        }
        out.push(m.to_owned());
    }
    let mut seen = HashSet::new();
    let mut out = Vec::with_capacity(names.len());
    for m in names {
        visit(m, deps, &mut seen, &mut out);
    }
    out
}

impl Session {
    pub fn start(profile: &str, original: &str, protected: &HashSet<String>, graph: &Graph) -> Result<Self> {
        let list = ModList::parse(original, std::path::Path::new("modlist.txt"))?;
        let names: Vec<&str> = list
            .mods()
            .filter(|e| e.state == EntryState::Enabled && !protected.contains(&e.name))
            .map(|e| e.name.as_str())
            .collect();
        if names.is_empty() {
            return Err(Error::Manifest("Нет включённых модов, среди которых можно искать".into()));
        }
        let in_pool: HashSet<&str> = names.iter().copied().collect();
        let deps: BTreeMap<String, Vec<String>> = names
            .iter()
            .filter_map(|&m| {
                let d: Vec<String> = graph.get(m)?.iter().filter(|d| in_pool.contains(d.as_str())).cloned().collect();
                (!d.is_empty()).then(|| (m.to_owned(), d))
            })
            .collect();
        let pool = dependencies_first(&names, &deps);
        Ok(Self { profile: profile.to_owned(), original: original.to_owned(), suspects: pool.clone(), pool, deps, past: vec![] })
    }

    pub fn testing(&self) -> &[String] {
        &self.suspects[..self.suspects.len() / 2]
    }

    pub fn enabled(&self) -> HashSet<&str> {
        closure(self.testing().iter().map(String::as_str), |m| self.deps.get(m).map_or(&[], Vec::as_slice))
    }

    pub fn answer(&mut self, bug: bool) {
        let half = self.suspects.len() / 2;
        if half == 0 {
            return;
        }
        self.past.push(self.suspects.clone());
        if bug {
            self.suspects.truncate(half);
        } else {
            self.suspects.drain(..half);
        }
    }

    pub fn back(&mut self) -> bool {
        self.past.pop().map(|s| self.suspects = s).is_some()
    }

    pub fn culprit(&self) -> Option<&str> {
        match self.suspects.as_slice() {
            [one] => Some(one),
            _ => None,
        }
    }

    pub fn steps_left(&self) -> u32 {
        usize::BITS - self.suspects.len().saturating_sub(1).leading_zeros()
    }

    pub fn apply(&self, list: &mut ModList) {
        let pool: HashSet<&str> = self.pool.iter().map(String::as_str).collect();
        let enabled = self.enabled();
        for e in list.entries.iter_mut().filter(|e| pool.contains(e.name.as_str())) {
            e.state = if enabled.contains(e.name.as_str()) { EntryState::Enabled } else { EntryState::Disabled };
        }
    }

    pub fn disable_culprit(&self, list: &mut ModList) -> Vec<String> {
        let Some(culprit) = self.culprit() else { return vec![] };
        let off: Vec<String> = self
            .pool
            .iter()
            .filter(|m| closure([m.as_str()], |d| self.deps.get(d).map_or(&[], Vec::as_slice)).contains(culprit))
            .cloned()
            .collect();
        for e in list.entries.iter_mut().filter(|e| off.contains(&e.name)) {
            e.state = EntryState::Disabled;
        }
        off
    }
}

fn path(inst: &Instance) -> PathBuf {
    inst.root().join(".lyno").join("bisect.json")
}

pub fn load(inst: &Instance) -> Option<Session> {
    std::fs::read_to_string(path(inst)).ok().and_then(|t| serde_json::from_str(&t).ok())
}

pub fn save(inst: &Instance, session: &Session) -> Result<()> {
    let p = path(inst);
    let dir = p.parent().expect("bisect file has a folder");
    std::fs::create_dir_all(dir).map_err(|e| Error::io(dir, e))?;
    let tmp = p.with_extension("json.tmp");
    std::fs::write(&tmp, serde_json::to_vec(session)?).map_err(|e| Error::io(&tmp, e))?;
    std::fs::rename(&tmp, &p).map_err(|e| Error::io(&p, e))
}

pub fn clear(inst: &Instance) -> Result<()> {
    let p = path(inst);
    match std::fs::remove_file(&p) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(Error::io(&p, e)),
        _ => Ok(()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::manifest::tests::{manifest, spec};
    use crate::manifest::ModEntry;
    use crate::modlist::Entry;
    use crate::state::InstalledMod;

    fn text(entries: Vec<Entry>) -> String {
        ModList { entries }.render()
    }

    fn mods(n: usize) -> Vec<String> {
        (0..n).map(|i| format!("M{i}")).collect()
    }

    fn graph_of(edges: &[(&str, &[&str])]) -> Graph {
        edges.iter().map(|(k, v)| ((*k).to_owned(), v.iter().map(|d| (*d).to_owned()).collect())).collect()
    }

    fn on(list: &ModList) -> Vec<&str> {
        list.mods().filter(|e| e.state == EntryState::Enabled).map(|e| e.name.as_str()).collect()
    }

    fn find(culprit: &str, names: &[String], graph: &Graph) -> (Session, u32) {
        let original = text(names.iter().map(Entry::enabled).collect());
        let mut s = Session::start("P", &original, &HashSet::new(), graph).unwrap();
        let mut steps = 0;
        while s.culprit().is_none() {
            let mut list = ModList::parse(&original, std::path::Path::new("m")).unwrap();
            s.apply(&mut list);
            s.answer(on(&list).contains(&culprit));
            steps += 1;
        }
        (s, steps)
    }

    #[test]
    fn finds_any_culprit_among_two_hundred_mods_in_eight_steps() {
        let names = mods(200);
        let start = Session::start("P", &text(names.iter().map(Entry::enabled).collect()), &HashSet::new(), &Graph::new()).unwrap();
        assert_eq!(start.steps_left(), 8);
        for culprit in &names {
            let (s, steps) = find(culprit, &names, &Graph::new());
            assert_eq!(s.culprit(), Some(culprit.as_str()));
            assert!(steps <= 8, "{culprit}: {steps} steps");
        }
    }

    #[test]
    fn only_switches_mods_that_were_on_and_not_protected() {
        let original = text(vec![
            Entry::separator("Sep"),
            Entry::enabled("Core"),
            Entry::disabled("Off"),
            Entry::enabled("A"),
            Entry::enabled("B"),
            Entry { name: "DLC".into(), state: EntryState::Unmanaged },
        ]);
        let protected: HashSet<String> = ["Core".to_owned()].into();
        let s = Session::start("P", &original, &protected, &Graph::new()).unwrap();
        assert_eq!(s.pool, ["A", "B"]);
        let mut list = ModList::parse(&original, std::path::Path::new("m")).unwrap();
        list.entries.push(Entry::enabled("Installed since"));
        s.apply(&mut list);
        assert_eq!(on(&list), ["Core", "A", "Installed since"]);
        assert_eq!(list.get("Off").unwrap().state, EntryState::Disabled);
        assert_eq!(list.get("DLC").unwrap().state, EntryState::Unmanaged);
    }

    #[test]
    fn nothing_to_search_is_an_error_and_one_mod_is_found_at_once() {
        let protected: HashSet<String> = ["A".to_owned()].into();
        assert!(Session::start("P", &text(vec![Entry::enabled("A"), Entry::disabled("B")]), &protected, &Graph::new()).is_err());
        let s = Session::start("P", &text(vec![Entry::enabled("A"), Entry::enabled("B")]), &protected, &Graph::new()).unwrap();
        assert_eq!((s.culprit(), s.steps_left()), (Some("B"), 0));
    }

    #[test]
    fn a_tested_mod_keeps_its_dependencies_on() {
        let names: Vec<String> = ["Lib", "A", "B", "C", "Uses lib"].map(str::to_owned).into();
        let graph = graph_of(&[("Uses lib", &["Lib"]), ("A", &["Lib"])]);
        for culprit in &names {
            let original = text(names.iter().map(Entry::enabled).collect());
            let mut s = Session::start("P", &original, &HashSet::new(), &graph).unwrap();
            while s.culprit().is_none() {
                let enabled = s.enabled();
                for (m, deps) in &graph {
                    if enabled.contains(m.as_str()) {
                        assert!(deps.iter().all(|d| enabled.contains(d.as_str())), "{m} on without {deps:?}");
                    }
                }
                s.answer(enabled.contains(culprit.as_str()));
            }
            assert_eq!(s.culprit(), Some(culprit.as_str()));
        }
    }

    #[test]
    fn back_undoes_an_answer() {
        let names = mods(8);
        let mut s = Session::start("P", &text(names.iter().map(Entry::enabled).collect()), &HashSet::new(), &Graph::new()).unwrap();
        assert!(!s.back());
        let first = s.testing().to_vec();
        s.answer(true);
        assert_eq!(s.suspects, first);
        assert!(s.back());
        assert_eq!((s.suspects.len(), s.testing()), (8, first.as_slice()));
    }

    #[test]
    fn disabling_the_culprit_takes_its_dependents_along() {
        let names: Vec<String> = ["Lib", "A", "Uses lib", "Uses that"].map(str::to_owned).into();
        let graph = graph_of(&[("Uses lib", &["Lib"]), ("Uses that", &["Uses lib"])]);
        let (s, _) = find("Lib", &names, &graph);
        let mut list = ModList::parse(&s.original, std::path::Path::new("m")).unwrap();
        let mut off = s.disable_culprit(&mut list);
        off.sort();
        assert_eq!(off, ["Lib", "Uses lib", "Uses that"]);
        assert_eq!(on(&list), ["A"]);
    }

    #[test]
    fn core_mods_and_what_they_need_are_protected() {
        let mut opt = spec("opt", "h2");
        opt.optional = true;
        let mut lib = spec("lib", "h3");
        lib.optional = true;
        let mut core = spec("cet", "h1");
        core.requires = vec!["lib".into()];
        let mut uses = spec("uses", "h4");
        uses.optional = true;
        uses.requires = vec!["opt".into()];
        let m = manifest(vec![ModEntry::Mod(core), ModEntry::Mod(lib), ModEntry::Mod(opt), ModEntry::Mod(uses)]);
        let installed = |folder: &str| InstalledMod { folder: folder.into(), hash: String::new(), damaged: false, reset_settings: false };
        let state = State {
            mods: [("cet", "CET"), ("lib", "Lib"), ("opt", "Opt"), ("uses", "Uses")]
                .map(|(id, f)| (id.to_owned(), installed(f)))
                .into(),
            ..Default::default()
        };
        let g = graph(&m, &state);
        assert_eq!(g.get("Uses").map(Vec::as_slice), Some(["Opt".to_owned()].as_slice()));
        let mut p: Vec<String> = protected(&m, &state, &g).into_iter().collect();
        p.sort();
        assert_eq!(p, ["CET", "Lib"]);
    }

    #[test]
    fn a_session_survives_a_restart() {
        let tmp = tempfile::tempdir().unwrap();
        let inst = Instance::new(tmp.path());
        assert!(load(&inst).is_none());
        let s = Session::start("P", &text(mods(4).iter().map(Entry::enabled).collect()), &HashSet::new(), &Graph::new()).unwrap();
        save(&inst, &s).unwrap();
        assert_eq!(load(&inst), Some(s));
        clear(&inst).unwrap();
        clear(&inst).unwrap();
        assert!(load(&inst).is_none());
    }
}
