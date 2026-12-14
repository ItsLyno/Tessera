use std::collections::{BTreeMap, HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::time::SystemTime;

use serde::{Deserialize, Serialize};

use crate::games::Benchmark;
use crate::manifest::Manifest;
use crate::mo2::Instance;
use crate::modlist::{EntryState, ModList};
use crate::state::State;
use crate::{Error, Result};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Verdict {
    Bug,
    Clean,
    Skip,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Check {
    Full,
    Control,
    Split,
    Verify,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Outcome {
    Found { mods: Vec<String> },
    NotMods,
    Clear,
    Unclear { mods: Vec<String> },
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Fps {
    pub full: Option<f64>,
    pub clean: Option<f64>,
    pub last: Option<f64>,
}

const NO_EFFECT: f64 = 0.05;

impl Fps {
    fn no_effect(&self) -> bool {
        matches!((self.full, self.clean), (Some(full), Some(clean)) if clean - full < clean * NO_EFFECT)
    }

    fn slow(&self, fps: f64) -> bool {
        match (self.full, self.clean) {
            (Some(full), Some(clean)) => fps < (full + clean) / 2.0,
            _ => false,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Phase {
    #[default]
    Mods,
    Categories,
    CategoryMods { categories: Vec<String> },
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Progress {
    pub kept: Vec<String>,
    pub suspects: Vec<String>,
    pub full_checked: bool,
    pub clean: Option<usize>,
    pub bug: usize,
    pub skipped: Vec<usize>,
    pub outcome: Option<Outcome>,
    pub fps: Fps,
    #[serde(default)]
    pub phase: Phase,
}

impl Progress {
    fn new(suspects: Vec<String>, full_checked: bool, clean: Option<usize>, fps: Fps, phase: Phase) -> Self {
        Self { kept: vec![], bug: suspects.len(), suspects, full_checked, clean, skipped: vec![], outcome: None, fps, phase }
    }

    fn split(&self) -> Option<usize> {
        let lo = self.clean?;
        let middle = (lo + self.bug) / 2;
        (lo + 1..self.bug).filter(|k| !self.skipped.contains(k)).min_by_key(|k| k.abs_diff(middle))
    }

    fn settle(&mut self) {
        while self.outcome.is_none() && self.full_checked {
            let Some(lo) = self.clean else { return };
            if self.bug <= lo {
                self.outcome = Some(Outcome::Unclear { mods: [self.kept.as_slice(), &self.suspects].concat() });
            } else if self.bug == lo + 1 {
                self.kept.push(self.suspects.remove(lo));
                self.suspects.truncate(lo);
                self.bug = self.suspects.len();
                self.clean = None;
                self.skipped.clear();
            } else if self.split().is_none() {
                self.outcome = Some(Outcome::Unclear { mods: [self.kept.as_slice(), &self.suspects[lo..self.bug]].concat() });
            } else {
                return;
            }
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Session {
    pub profile: String,
    pub original: String,
    pub pool: Vec<String>,
    pub deps: BTreeMap<String, Vec<String>>,
    pub benchmark: bool,
    #[serde(default)]
    pub by_category: bool,
    #[serde(default)]
    pub categories: BTreeMap<String, Vec<String>>,
    pub off: Vec<String>,
    pub now: Progress,
    pub past: Vec<Progress>,
    #[serde(default)]
    pub run_started: Option<u64>,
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

fn closure<'a>(roots: impl IntoIterator<Item = &'a str>, deps: impl Fn(&'a str) -> &'a [String]) -> HashSet<&'a str> {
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

const UNCATEGORIZED: &str = "Без категории";

fn group_categories(list: &ModList, keep: &HashSet<String>) -> Vec<(String, Vec<String>)> {
    let mut current = UNCATEGORIZED.to_owned();
    let mut order: Vec<String> = Vec::new();
    let mut map: HashMap<String, Vec<String>> = HashMap::new();
    for entry in &list.entries {
        if let Some(title) = entry.separator_title() {
            current = title.to_owned();
            continue;
        }
        if entry.state != EntryState::Enabled || keep.contains(&entry.name) {
            continue;
        }
        if !map.contains_key(&current) {
            order.push(current.clone());
        }
        map.entry(current.clone()).or_default().push(entry.name.clone());
    }
    order.into_iter().filter_map(|name| Some((name.clone(), map.remove(&name)?))).collect()
}

pub fn category_count(list: &ModList, keep: &HashSet<String>) -> usize {
    group_categories(list, keep).len()
}

fn order_categories(cat_order: &[String], categories: &BTreeMap<String, Vec<String>>, deps: &BTreeMap<String, Vec<String>>) -> Vec<String> {
    let mut mod_to_cat: HashMap<&str, &str> = HashMap::new();
    for (cat, mods) in categories {
        for m in mods {
            mod_to_cat.insert(m.as_str(), cat.as_str());
        }
    }
    let mut cat_deps: BTreeMap<String, Vec<String>> = BTreeMap::new();
    for (cat, mods) in categories {
        let mut needed: Vec<String> = Vec::new();
        for m in mods {
            for d in deps.get(m).into_iter().flatten() {
                if let Some(&dep_cat) = mod_to_cat.get(d.as_str()) {
                    if dep_cat != cat.as_str() && !needed.iter().any(|c| c == dep_cat) {
                        needed.push(dep_cat.to_owned());
                    }
                }
            }
        }
        if !needed.is_empty() {
            cat_deps.insert(cat.clone(), needed);
        }
    }
    let refs: Vec<&str> = cat_order.iter().map(String::as_str).collect();
    dependencies_first(&refs, &cat_deps)
}

impl Session {
    pub fn start(profile: &str, original: &str, keep: &HashSet<String>, graph: &Graph, benchmark: bool, by_category: bool) -> Result<Self> {
        let list = ModList::parse(original, std::path::Path::new("modlist.txt"))?;
        let names: Vec<&str> =
            list.mods().filter(|e| e.state == EntryState::Enabled && !keep.contains(&e.name)).map(|e| e.name.as_str()).collect();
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
        let grouped = group_categories(&list, keep);
        let cat_order: Vec<String> = grouped.iter().map(|(name, _)| name.clone()).collect();
        let categories: BTreeMap<String, Vec<String>> = grouped
            .into_iter()
            .map(|(cat, members)| {
                let set: HashSet<&str> = members.iter().map(String::as_str).collect();
                let ordered: Vec<String> = pool.iter().filter(|m| set.contains(m.as_str())).cloned().collect();
                (cat, ordered)
            })
            .collect();
        let now = if by_category && categories.len() >= 2 {
            let ordered_cats = order_categories(&cat_order, &categories, &deps);
            Progress::new(ordered_cats, !benchmark, None, Fps::default(), Phase::Categories)
        } else {
            Progress::new(pool.clone(), !benchmark, None, Fps::default(), Phase::Mods)
        };
        Ok(Self {
            profile: profile.to_owned(),
            original: original.to_owned(),
            now,
            pool,
            deps,
            benchmark,
            by_category,
            categories,
            off: vec![],
            past: vec![],
            run_started: None,
        })
    }

    fn test(&self) -> Option<(Check, usize)> {
        let now = &self.now;
        if now.outcome.is_some() {
            None
        } else if !now.full_checked {
            Some((Check::Full, now.suspects.len()))
        } else if now.clean.is_none() {
            Some((if now.kept.is_empty() { Check::Control } else { Check::Verify }, 0))
        } else {
            now.split().map(|k| (Check::Split, k))
        }
    }

    pub fn check(&self) -> Option<Check> {
        self.test().map(|(c, _)| c)
    }

    fn requires(&self, m: &str) -> &[String] {
        self.deps.get(m).map_or(&[], Vec::as_slice)
    }

    pub fn enabled(&self) -> Option<HashSet<&str>> {
        let (_, k) = self.test()?;
        let active = self.now.kept.iter().chain(&self.now.suspects[..k]);
        if self.now.phase == Phase::Categories {
            let off: HashSet<&str> = self.off.iter().map(String::as_str).collect();
            let roots = active
                .filter_map(|cat| self.categories.get(cat))
                .flat_map(|mods| mods.iter().map(String::as_str))
                .filter(|m| !off.contains(m));
            Some(closure(roots, |m| self.requires(m)))
        } else {
            Some(closure(active.map(String::as_str), |m| self.requires(m)))
        }
    }

    pub fn answer(&mut self, verdict: Verdict) {
        let Some((check, k)) = self.test() else { return };
        if verdict == Verdict::Skip && check != Check::Split {
            return;
        }
        self.past.push(self.now.clone());
        let now = &mut self.now;
        match (check, verdict) {
            (Check::Full, Verdict::Bug) => now.full_checked = true,
            (Check::Full, _) => now.outcome = Some(Outcome::Clear),
            (Check::Control | Check::Verify, Verdict::Bug) => {
                now.outcome = Some(if now.kept.is_empty() { Outcome::NotMods } else { Outcome::Found { mods: now.kept.clone() } })
            }
            (Check::Control | Check::Verify, _) => now.clean = Some(0),
            (Check::Split, Verdict::Bug) => now.bug = k,
            (Check::Split, Verdict::Clean) => now.clean = Some(k),
            (Check::Split, Verdict::Skip) => now.skipped.push(k),
        }
        now.settle();
        if now.phase == Phase::Categories {
            if let Some(Outcome::Found { mods: found_cats }) = now.outcome.clone() {
                let off: HashSet<&str> = self.off.iter().map(String::as_str).collect();
                let in_found: HashSet<&str> = found_cats
                    .iter()
                    .filter_map(|cat| self.categories.get(cat))
                    .flat_map(|mods| mods.iter().map(String::as_str))
                    .filter(|m| !off.contains(m))
                    .collect();
                let cat_mods: Vec<String> = self.pool.iter().filter(|m| in_found.contains(m.as_str())).cloned().collect();
                now.phase = Phase::CategoryMods { categories: found_cats };
                if cat_mods.len() <= 1 {
                    now.outcome = Some(Outcome::Found { mods: cat_mods });
                } else {
                    now.kept.clear();
                    now.bug = cat_mods.len();
                    now.suspects = cat_mods;
                    now.full_checked = true;
                    now.clean = Some(0);
                    now.skipped.clear();
                    now.outcome = None;
                    now.settle();
                }
            }
        }
    }

    pub fn measure(&mut self, fps: f64) {
        let Some(check) = self.check() else { return };
        let mut seen = self.now.fps.clone();
        seen.last = Some(fps);
        let verdict = match check {
            Check::Full => {
                seen.full = Some(fps);
                if seen.no_effect() { Verdict::Clean } else { Verdict::Bug }
            }
            Check::Control if seen.clean.is_none() => {
                seen.clean = Some(fps);
                Verdict::Clean
            }
            _ if seen.slow(fps) => Verdict::Bug,
            _ => Verdict::Clean,
        };
        let first_control = check == Check::Control && self.now.fps.clean.is_none();
        self.answer(verdict);
        self.now.fps = seen;
        if first_control && self.now.fps.no_effect() {
            self.now.outcome = Some(Outcome::Clear);
        }
    }

    pub fn back(&mut self) -> bool {
        self.past.pop().map(|p| self.now = p).is_some()
    }

    pub fn found(&self) -> &[String] {
        match &self.now.outcome {
            Some(Outcome::Found { mods }) => mods,
            _ => &[],
        }
    }

    pub fn next_round(&mut self) -> Result<()> {
        if self.found().is_empty() {
            return Err(Error::Manifest("Сначала нужно найти мод".into()));
        }
        self.off = self.with_dependents(self.found().iter().chain(&self.off));
        let rest: Vec<String> = self.pool.iter().filter(|m| !self.off.contains(m)).cloned().collect();
        if rest.is_empty() {
            return Err(Error::Manifest("Больше нечего проверять: все моды из поиска уже выключены".into()));
        }
        let fps = Fps { clean: self.now.fps.clean, ..Fps::default() };
        self.past.push(self.now.clone());
        if self.by_category {
            let rest_set: HashSet<&str> = rest.iter().map(String::as_str).collect();
            let remaining_cats: Vec<String> = self
                .categories
                .iter()
                .filter(|(_, mods)| mods.iter().any(|m| rest_set.contains(m.as_str())))
                .map(|(cat, _)| cat.clone())
                .collect();
            if remaining_cats.len() >= 2 {
                let ordered = order_categories(&remaining_cats, &self.categories, &self.deps);
                self.now = Progress::new(ordered, false, Some(0), fps, Phase::Categories);
                return Ok(());
            }
        }
        self.now = Progress::new(rest, false, Some(0), fps, Phase::Mods);
        Ok(())
    }

    fn with_dependents<'a>(&self, mods: impl Iterator<Item = &'a String>) -> Vec<String> {
        let mods: HashSet<&str> = mods.map(String::as_str).collect();
        self.pool.iter().filter(|m| closure([m.as_str()], |m| self.requires(m)).iter().any(|d| mods.contains(d))).cloned().collect()
    }

    pub fn steps_left(&self) -> u32 {
        let now = &self.now;
        if now.outcome.is_some() {
            return 0;
        }
        let log2 = |n: usize| usize::BITS - n.saturating_sub(1).leading_zeros();
        let lo = now.clean.unwrap_or(0);
        let search = if now.bug > lo { log2(now.bug - lo) + 1 } else { 0 };
        u32::from(!now.full_checked) + u32::from(now.clean.is_none()) + search
    }

    pub fn apply(&self, list: &mut ModList) {
        let Some(enabled) = self.enabled() else { return };
        let pool: HashSet<&str> = self.pool.iter().map(String::as_str).collect();
        for e in list.entries.iter_mut().filter(|e| pool.contains(e.name.as_str())) {
            e.state = if enabled.contains(e.name.as_str()) { EntryState::Enabled } else { EntryState::Disabled };
        }
    }

    pub fn disable_found(&self, list: &mut ModList) -> Vec<String> {
        let off = self.with_dependents(self.found().iter().chain(&self.off));
        for e in list.entries.iter_mut().filter(|e| off.contains(&e.name)) {
            e.state = EntryState::Disabled;
        }
        off
    }
}

pub fn benchmark_fps(bench: &Benchmark, results: &Path, since: SystemTime) -> Option<f64> {
    let mut runs: Vec<(SystemTime, PathBuf)> = std::fs::read_dir(results)
        .ok()?
        .flatten()
        .map(|d| d.path().join(&bench.summary))
        .filter_map(|p| Some((p.metadata().ok()?.modified().ok()?, p)))
        .filter(|(t, _)| *t >= since)
        .collect();
    runs.sort_by_key(|r| std::cmp::Reverse(r.0));
    runs.iter().find_map(|(_, p)| {
        let json: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(p).ok()?).ok()?;
        find_number(&json, &bench.fps)
    })
}

fn find_number(json: &serde_json::Value, key: &str) -> Option<f64> {
    match json {
        serde_json::Value::Object(map) => map
            .iter()
            .find_map(|(k, v)| k.eq_ignore_ascii_case(key).then(|| v.as_f64()).flatten())
            .or_else(|| map.values().find_map(|v| find_number(v, key))),
        serde_json::Value::Array(items) => items.iter().find_map(|v| find_number(v, key)),
        _ => None,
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

    fn text(names: &[String]) -> String {
        ModList { entries: names.iter().map(Entry::enabled).collect() }.render()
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

    fn manual(names: &[String], graph: &Graph) -> Session {
        Session::start("P", &text(names), &HashSet::new(), graph, false, false).unwrap()
    }

    fn play(s: &mut Session, bug: impl Fn(&HashSet<&str>) -> bool) -> u32 {
        let mut steps = 0;
        while let Some(enabled) = s.enabled() {
            let verdict = if bug(&enabled) { Verdict::Bug } else { Verdict::Clean };
            s.answer(verdict);
            steps += 1;
            assert!(steps < 100, "the search never ends");
        }
        steps
    }

    fn bench(s: &mut Session, fps: impl Fn(&HashSet<&str>) -> f64) -> u32 {
        let mut steps = 0;
        while let Some(enabled) = s.enabled() {
            let measured = fps(&enabled);
            s.measure(measured);
            steps += 1;
            assert!(steps < 100, "the search never ends");
        }
        steps
    }

    fn found(s: &Session) -> Vec<String> {
        match &s.now.outcome {
            Some(Outcome::Found { mods }) => {
                let mut m = mods.clone();
                m.sort();
                m
            }
            other => panic!("nothing found: {other:?}"),
        }
    }

    #[test]
    fn finds_any_culprit_among_two_hundred_mods_and_checks_it_alone() {
        let names = mods(200);
        assert_eq!(manual(&names, &Graph::new()).steps_left(), 10);
        for culprit in &names {
            let mut s = manual(&names, &Graph::new());
            let steps = play(&mut s, |on| on.contains(culprit.as_str()));
            assert_eq!(found(&s), std::slice::from_ref(culprit));
            assert!(steps <= 10, "{culprit}: {steps} steps");
        }
    }

    #[test]
    fn the_first_step_switches_every_suspect_off() {
        let mut s = manual(&mods(8), &Graph::new());
        assert_eq!((s.check(), s.enabled().unwrap().len()), (Some(Check::Control), 0));
        s.answer(Verdict::Bug);
        assert_eq!(s.now.outcome, Some(Outcome::NotMods));
        assert!(s.enabled().is_none());
    }

    #[test]
    fn finds_a_pair_that_breaks_only_together() {
        let names = mods(40);
        for (a, b) in [("M3", "M30"), ("M0", "M39"), ("M10", "M11")] {
            let mut s = manual(&names, &Graph::new());
            play(&mut s, |on| on.contains(a) && on.contains(b));
            assert_eq!(found(&s), [a.to_owned(), b.to_owned()]);
        }
    }

    #[test]
    fn an_answer_that_does_not_repeat_is_unclear() {
        let mut s = manual(&mods(8), &Graph::new());
        let answers = std::cell::Cell::new(0);
        play(&mut s, |on| {
            answers.set(answers.get() + 1);
            !on.is_empty() && answers.get() < 5
        });
        assert!(matches!(s.now.outcome, Some(Outcome::Unclear { .. })), "{:?}", s.now.outcome);
    }

    #[test]
    fn a_skipped_step_tries_another_split() {
        let names = mods(16);
        let mut s = manual(&names, &Graph::new());
        s.answer(Verdict::Clean);
        let first: Vec<String> = s.enabled().unwrap().into_iter().map(str::to_owned).collect();
        s.answer(Verdict::Skip);
        let second: Vec<String> = s.enabled().unwrap().into_iter().map(str::to_owned).collect();
        assert_ne!(first.len(), second.len());
        play(&mut s, |on| on.contains("M5"));
        assert_eq!(found(&s), ["M5"]);
    }

    #[test]
    fn skipping_every_split_leaves_the_suspects() {
        let mut s = manual(&mods(4), &Graph::new());
        s.answer(Verdict::Clean);
        while s.check() == Some(Check::Split) {
            s.answer(Verdict::Skip);
        }
        assert_eq!(s.now.outcome, Some(Outcome::Unclear { mods: mods(4) }));
    }

    #[test]
    fn back_undoes_an_answer() {
        let mut s = manual(&mods(8), &Graph::new());
        assert!(!s.back());
        s.answer(Verdict::Clean);
        let split = s.enabled().unwrap().len();
        s.answer(Verdict::Bug);
        assert!(s.back());
        assert_eq!(s.enabled().unwrap().len(), split);
        assert!(s.back());
        assert_eq!(s.check(), Some(Check::Control));
    }

    #[test]
    fn search_goes_on_for_another_problem() {
        let names = mods(20);
        let mut s = manual(&names, &Graph::new());
        let bug = |on: &HashSet<&str>| on.contains("M4") || on.contains("M15");
        play(&mut s, bug);
        let first = found(&s);
        s.next_round().unwrap();
        assert_eq!(s.check(), Some(Check::Full), "first: is there anything left");
        play(&mut s, bug);
        let mut both = [first, found(&s)].concat();
        both.sort();
        assert_eq!(both, ["M15", "M4"]);
        s.next_round().unwrap();
        play(&mut s, bug);
        assert_eq!(s.now.outcome, Some(Outcome::Clear));
        let mut list = ModList::parse(&s.original, std::path::Path::new("m")).unwrap();
        let mut off = s.disable_found(&mut list);
        off.sort();
        assert_eq!(off, ["M15", "M4"]);
        assert_eq!(on(&list).len(), 18);
    }

    #[test]
    fn a_benchmark_finds_the_heavy_mod() {
        let names = mods(60);
        let mut s = Session::start("P", &text(&names), &HashSet::new(), &Graph::new(), true, false).unwrap();
        assert_eq!(s.check(), Some(Check::Full));
        bench(&mut s, |on| if on.contains("M42") { 40.0 } else { 70.0 } - on.len() as f64 * 0.05);
        assert_eq!(found(&s), ["M42"]);
        assert_eq!((s.now.fps.full, s.now.fps.clean), (Some(40.0 - 60.0 * 0.05), Some(70.0)));
    }

    #[test]
    fn a_benchmark_finds_what_costs_most_together() {
        let names = mods(30);
        let heavy = ["M2", "M17", "M25"];
        let mut s = Session::start("P", &text(&names), &HashSet::new(), &Graph::new(), true, false).unwrap();
        bench(&mut s, |on| 90.0 - heavy.iter().filter(|h| on.contains(*h)).count() as f64 * 10.0);
        let f = found(&s);
        assert_eq!(f.len(), 2, "{f:?}: two of the three already cost more than half");
        assert!(f.iter().all(|m| heavy.contains(&m.as_str())));
    }

    #[test]
    fn a_benchmark_says_when_mods_cost_nothing() {
        let mut s = Session::start("P", &text(&mods(30)), &HashSet::new(), &Graph::new(), true, false).unwrap();
        let steps = bench(&mut s, |on| 60.0 - on.len() as f64 * 0.01);
        assert_eq!((s.now.outcome.clone(), steps), (Some(Outcome::Clear), 2));
    }

    #[test]
    fn only_switches_mods_that_were_on_and_not_kept() {
        let original = ModList {
            entries: vec![
                Entry::separator("Sep"),
                Entry::enabled("Core"),
                Entry::disabled("Off"),
                Entry::enabled("A"),
                Entry::enabled("B"),
                Entry { name: "DLC".into(), state: EntryState::Unmanaged },
            ],
        }
        .render();
        let keep: HashSet<String> = ["Core".to_owned()].into();
        let mut s = Session::start("P", &original, &keep, &Graph::new(), false, false).unwrap();
        assert_eq!(s.pool, ["A", "B"]);
        s.answer(Verdict::Clean);
        let mut list = ModList::parse(&original, std::path::Path::new("m")).unwrap();
        list.entries.push(Entry::enabled("Installed since"));
        s.apply(&mut list);
        assert_eq!(on(&list), ["Core", "A", "Installed since"]);
        assert_eq!(list.get("Off").unwrap().state, EntryState::Disabled);
        assert_eq!(list.get("DLC").unwrap().state, EntryState::Unmanaged);
    }

    #[test]
    fn nothing_to_search_is_an_error() {
        let keep: HashSet<String> = ["A".to_owned()].into();
        let original = ModList { entries: vec![Entry::enabled("A"), Entry::disabled("B")] }.render();
        assert!(Session::start("P", &original, &keep, &Graph::new(), false, false).is_err());
    }

    #[test]
    fn a_tested_mod_keeps_its_dependencies_on() {
        let names: Vec<String> = ["Lib", "A", "B", "C", "Uses lib"].map(str::to_owned).into();
        let graph = graph_of(&[("Uses lib", &["Lib"]), ("A", &["Lib"])]);
        for culprit in &names {
            let mut s = manual(&names, &graph);
            play(&mut s, |enabled| {
                for (m, deps) in &graph {
                    if enabled.contains(m.as_str()) {
                        assert!(deps.iter().all(|d| enabled.contains(d.as_str())), "{m} on without {deps:?}");
                    }
                }
                enabled.contains(culprit.as_str())
            });
            assert!(found(&s).contains(culprit), "{culprit}: {:?}", found(&s));
        }
    }

    #[test]
    fn disabling_the_culprit_takes_its_dependents_along() {
        let names: Vec<String> = ["Lib", "A", "Uses lib", "Uses that"].map(str::to_owned).into();
        let graph = graph_of(&[("Uses lib", &["Lib"]), ("Uses that", &["Uses lib"])]);
        let mut s = manual(&names, &graph);
        play(&mut s, |on| on.contains("Lib"));
        let mut list = ModList::parse(&s.original, std::path::Path::new("m")).unwrap();
        let mut off = s.disable_found(&mut list);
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
        let installed = |folder: &str| InstalledMod { folder: folder.into(), hash: String::new(), damaged: false, reset_settings: false, fomod: None };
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
    fn reads_the_fps_of_a_benchmark_run_after_the_launch() {
        let tmp = tempfile::tempdir().unwrap();
        let run = |name: &str, json: &str| {
            let dir = tmp.path().join(name);
            std::fs::create_dir_all(&dir).unwrap();
            std::fs::write(dir.join("summary.json"), json).unwrap();
        };
        let bench = crate::games::cyberpunk().benchmark.as_ref().unwrap();
        run("benchmark_old", r#"{"Data":{"averageFps":10.0}}"#);
        let since = std::time::SystemTime::now();
        assert_eq!(benchmark_fps(bench, tmp.path(), since), None, "a run from before the launch");
        std::thread::sleep(std::time::Duration::from_millis(20));
        run("benchmark_new", r#"{"Version":1,"Data":{"AverageFPS":57.25,"minFps":31}}"#);
        assert_eq!(benchmark_fps(bench, tmp.path(), since), Some(57.25));
        run("benchmark_broken", "{");
        assert_eq!(benchmark_fps(bench, tmp.path(), since), Some(57.25));
        assert_eq!(benchmark_fps(bench, &tmp.path().join("missing"), since), None);
    }

    #[test]
    fn a_session_survives_a_restart() {
        let tmp = tempfile::tempdir().unwrap();
        let inst = Instance::new(tmp.path());
        assert!(load(&inst).is_none());
        let s = manual(&mods(4), &Graph::new());
        save(&inst, &s).unwrap();
        assert_eq!(load(&inst), Some(s));
        clear(&inst).unwrap();
        clear(&inst).unwrap();
        assert!(load(&inst).is_none());
    }

    fn categorized(cats: &[(&str, usize)]) -> String {
        let mut entries = Vec::new();
        for &(cat, count) in cats {
            entries.push(Entry::separator(cat));
            for i in 0..count {
                entries.push(Entry::enabled(format!("{cat}-{i}")));
            }
        }
        ModList { entries }.render()
    }

    #[test]
    fn category_mode_finds_category_then_narrows_to_mod() {
        let original = categorized(&[("Audio", 8), ("Visuals", 8), ("Gameplay", 8), ("UI", 8)]);
        let mut s = Session::start("P", &original, &HashSet::new(), &Graph::new(), false, true).unwrap();
        assert_eq!(s.now.phase, Phase::Categories);
        let mut saw_category_mods = false;
        while let Some(enabled) = s.enabled() {
            if matches!(s.now.phase, Phase::CategoryMods { .. }) {
                saw_category_mods = true;
            }
            let verdict = if enabled.contains("Visuals-5") { Verdict::Bug } else { Verdict::Clean };
            s.answer(verdict);
        }
        assert!(saw_category_mods);
        assert_eq!(s.now.phase, Phase::CategoryMods { categories: vec!["Visuals".into()] });
        assert_eq!(found(&s), ["Visuals-5"]);
        assert!(s.back());
        assert!(s.now.outcome.is_none());
    }

    #[test]
    fn category_mode_with_benchmark_finds_heavy_mod_in_category() {
        let original = categorized(&[("Audio", 6), ("Visuals", 6), ("Gameplay", 6), ("UI", 6)]);
        let mut s = Session::start("P", &original, &HashSet::new(), &Graph::new(), true, true).unwrap();
        assert_eq!(s.now.phase, Phase::Categories);
        bench(&mut s, |on| if on.contains("Gameplay-3") { 42.0 } else { 75.0 });
        assert_eq!(s.now.phase, Phase::CategoryMods { categories: vec!["Gameplay".into()] });
        assert_eq!(found(&s), ["Gameplay-3"]);
    }

    #[test]
    fn category_mode_with_single_mod_category_finishes_immediately() {
        let original = categorized(&[("Audio", 4), ("Solo", 1), ("UI", 4)]);
        let mut s = Session::start("P", &original, &HashSet::new(), &Graph::new(), false, true).unwrap();
        play(&mut s, |on| on.contains("Solo-0"));
        assert_eq!(s.now.phase, Phase::CategoryMods { categories: vec!["Solo".into()] });
        assert_eq!(found(&s), ["Solo-0"]);
    }

    #[test]
    fn category_mode_falls_back_to_mods_when_one_category() {
        let original = categorized(&[("Only", 5)]);
        let s = Session::start("P", &original, &HashSet::new(), &Graph::new(), false, true).unwrap();
        assert_eq!(s.now.phase, Phase::Mods);
    }
}
