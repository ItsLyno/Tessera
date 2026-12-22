use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

use serde::Serialize;

use crate::files;
use crate::install;
use crate::manifest::Manifest;
use crate::meta;
use crate::mo2::Instance;
use crate::mod_install;
use crate::modlist::{EntryState, ModList};
use crate::plan;
use crate::state::{InstalledMod, State};
use crate::{Error, Result};

pub const MAX_ENTRIES: usize = 30;

static NEXT_TRASH_ID: AtomicU64 = AtomicU64::new(1);

pub fn new_trash_id() -> String {
    let n = NEXT_TRASH_ID.fetch_add(1, Ordering::Relaxed);
    format!("{}-{n}", std::process::id())
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ProfileDiff {
    pub profile: String,
    pub before: String,
    pub after: String,
}

#[derive(Debug, Clone)]
pub enum Op {
    Modlist {
        profile: String,
        before: String,
        after: String,
    },
    DeleteMod {
        folder: String,
        trash_id: String,
        profiles: Vec<ProfileDiff>,
    },
    DeleteBuildMod {
        id: String,
        folder: Option<String>,
        trash_id: String,
        installed: Option<InstalledMod>,
        was_removed: bool,
        profiles: Vec<ProfileDiff>,
    },
    RestoreBuildMod {
        id: String,
        was_removed: bool,
    },
    Rename {
        from: String,
        to: String,
    },
    AddSeparator {
        folder: String,
        trash_id: String,
        profile: String,
        before: String,
        after: String,
    },
    SeparatorColor {
        folder: String,
        before: Option<String>,
        after: Option<String>,
    },
}

impl Op {
    fn trash_id(&self) -> Option<&str> {
        match self {
            Op::DeleteMod { trash_id, .. }
            | Op::DeleteBuildMod { trash_id, .. }
            | Op::AddSeparator { trash_id, .. } => Some(trash_id),
            _ => None,
        }
    }
}

#[derive(Debug, Clone)]
pub struct Action {
    pub label: String,
    pub ops: Vec<Op>,
}

impl Action {
    pub fn single(label: impl Into<String>, op: Op) -> Self {
        Self { label: label.into(), ops: vec![op] }
    }

    fn discard_trash(&self, inst: &Instance) {
        for op in &self.ops {
            if let Some(id) = op.trash_id() {
                let dir = trash_dir(inst, id);
                if dir.exists() {
                    let _ = std::fs::remove_dir_all(&dir);
                }
            }
        }
    }
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UndoStatus {
    pub undo: Option<String>,
    pub redo: Option<String>,
}

#[derive(Debug, Default)]
pub struct Stack {
    undo: Vec<Action>,
    redo: Vec<Action>,
}

pub fn trash_root(inst: &Instance) -> PathBuf {
    inst.root().join(".lyno").join("trash")
}

fn trash_dir(inst: &Instance, trash_id: &str) -> PathBuf {
    trash_root(inst).join(trash_id)
}

fn move_to_trash(src: &Path, dst: &Path) -> Result<()> {
    if !src.exists() {
        return Ok(());
    }
    if let Some(parent) = dst.parent() {
        std::fs::create_dir_all(parent).map_err(|e| Error::io(parent, e))?;
    }
    if dst.exists() {
        if dst.is_dir() {
            std::fs::remove_dir_all(dst).map_err(|e| Error::io(dst, e))?;
        } else {
            std::fs::remove_file(dst).map_err(|e| Error::io(dst, e))?;
        }
    }
    std::fs::rename(src, dst).map_err(|e| Error::io(src, e))
}

fn restore_from_trash(src: &Path, dst: &Path, label: &str) -> Result<()> {
    if !src.exists() {
        return Ok(());
    }
    if dst.exists() {
        return Err(Error::Manifest(format!("Папка «{label}» уже существует, отменить удаление нельзя")));
    }
    if let Some(parent) = dst.parent() {
        std::fs::create_dir_all(parent).map_err(|e| Error::io(parent, e))?;
    }
    std::fs::rename(src, dst).map_err(|e| Error::io(src, e))
}

fn remove_from_profiles(inst: &Instance, folder: &str) -> Result<Vec<ProfileDiff>> {
    let dir = inst.root().join("profiles");
    let Ok(entries) = std::fs::read_dir(&dir) else { return Ok(Vec::new()) };
    let mut diffs = Vec::new();
    for entry in entries {
        let entry = entry.map_err(|e| Error::io(&dir, e))?;
        let path = entry.path().join("modlist.txt");
        if !path.is_file() {
            continue;
        }
        let before = std::fs::read_to_string(&path).map_err(|e| Error::io(&path, e))?;
        let mut list = ModList::parse(&before, &path)?;
        let len = list.entries.len();
        list.entries.retain(|e| e.name != folder);
        if list.entries.len() != len {
            list.save(&path)?;
            let after = std::fs::read_to_string(&path).map_err(|e| Error::io(&path, e))?;
            diffs.push(ProfileDiff {
                profile: entry.file_name().to_string_lossy().into_owned(),
                before,
                after,
            });
        }
    }
    Ok(diffs)
}

fn write_modlist(inst: &Instance, profile: &str, text: &str, manifest: Option<&Manifest>) -> Result<()> {
    let path = inst.modlist_path(profile);
    let mods = inst.mods_dir();
    let keep = |e: &crate::modlist::Entry| e.state == EntryState::Unmanaged || mods.join(&e.name).is_dir();
    let mut list = ModList::parse(text, &path)?;
    list.entries.retain(keep);
    if path.is_file() {
        let current = ModList::load(&path)?;
        let known: HashSet<String> = list.entries.iter().map(|e| e.name.clone()).collect();
        for e in current.entries.iter().filter(|e| !known.contains(&e.name) && keep(e)) {
            let mut e = e.clone();
            if e.state == EntryState::Enabled {
                e.state = EntryState::Disabled;
            }
            list.entries.push(e);
        }
    }
    let state = manifest.map(|_| State::load(&install::state_path(inst))).transpose()?;
    let list = match manifest.zip(state.as_ref()) {
        Some((m, s)) => plan::target_modlist(m, s, &list),
        None => list,
    };
    list.save(&path)
}

pub fn trash_remove(inst: &Instance, folder: &str) -> Result<Op> {
    let trash_id = new_trash_id();
    let dir = inst.mods_dir().join(folder);
    let dst = trash_dir(inst, &trash_id).join("mod");
    move_to_trash(&dir, &dst)?;
    let profiles = match remove_from_profiles(inst, folder) {
        Ok(p) => p,
        Err(e) => {
            let _ = restore_from_trash(&dst, &dir, folder);
            return Err(e);
        }
    };
    Ok(Op::DeleteMod { folder: folder.to_owned(), trash_id, profiles })
}

pub fn trash_remove_build_mod(inst: &Instance, manifest: &Manifest, id: &str) -> Result<Op> {
    let spec = manifest
        .mod_specs()
        .find(|m| m.id == id)
        .ok_or_else(|| Error::Manifest(format!("mod {id:?} is not in the manifest")))?;
    if !spec.optional {
        return Err(Error::Manifest(format!("mod {id:?} is not optional")));
    }
    let path = install::state_path(inst);
    let mut state = State::load(&path)?;
    let list = ModList::load(&inst.modlist_path(&manifest.profile))?;
    plan::ensure_not_required(manifest, &state, &list, id)?;

    let trash_id = new_trash_id();
    let installed = state.mods.get(id).cloned();
    let folder = installed.as_ref().map(|m| m.folder.clone());
    let mut profiles = Vec::new();
    if let Some(m) = installed.as_ref() {
        let src_dir = inst.mods_dir().join(&m.folder);
        let dst_dir = trash_dir(inst, &trash_id).join("mod");
        move_to_trash(&src_dir, &dst_dir)?;
        profiles = match remove_from_profiles(inst, &m.folder) {
            Ok(p) => p,
            Err(e) => {
                let _ = restore_from_trash(&dst_dir, &src_dir, &m.folder);
                return Err(e);
            }
        };
        let src_files = files::record_path(inst, id);
        let dst_files = trash_dir(inst, &trash_id).join("files.json");
        move_to_trash(&src_files, &dst_files)?;
        state.mods.remove(id);
    }
    let was_removed = !state.removed.insert(id.to_owned());
    state.save(&path)?;
    Ok(Op::DeleteBuildMod { id: id.to_owned(), folder, trash_id, installed, was_removed, profiles })
}

pub fn purge_trash(inst: &Instance) {
    let root = trash_root(inst);
    if root.exists() {
        let _ = std::fs::remove_dir_all(&root);
    }
}

fn apply_undo(inst: &Instance, op: &Op, manifest: Option<&Manifest>) -> Result<()> {
    match op {
        Op::Modlist { profile, before, .. } => write_modlist(inst, profile, before, manifest),
        Op::DeleteMod { folder, trash_id, profiles } => {
            let src = trash_dir(inst, trash_id).join("mod");
            let dst = inst.mods_dir().join(folder);
            restore_from_trash(&src, &dst, folder)?;
            for diff in profiles {
                write_modlist(inst, &diff.profile, &diff.before, manifest)?;
            }
            Ok(())
        }
        Op::DeleteBuildMod { id, folder, trash_id, installed, was_removed, profiles } => {
            if let Some(folder) = folder {
                let src = trash_dir(inst, trash_id).join("mod");
                let dst = inst.mods_dir().join(folder);
                restore_from_trash(&src, &dst, folder)?;
            }
            let src_files = trash_dir(inst, trash_id).join("files.json");
            if src_files.exists() {
                let dst_files = files::record_path(inst, id);
                if let Some(parent) = dst_files.parent() {
                    std::fs::create_dir_all(parent).map_err(|e| Error::io(parent, e))?;
                }
                std::fs::rename(&src_files, &dst_files).map_err(|e| Error::io(&src_files, e))?;
            }
            let state_path = install::state_path(inst);
            let mut state = State::load(&state_path)?;
            if let Some(m) = installed {
                state.mods.insert(id.clone(), m.clone());
            }
            if !was_removed {
                state.removed.remove(id);
            }
            state.save(&state_path)?;
            for diff in profiles {
                write_modlist(inst, &diff.profile, &diff.before, manifest)?;
            }
            Ok(())
        }
        Op::RestoreBuildMod { id, was_removed } => {
            if *was_removed {
                let state_path = install::state_path(inst);
                let mut state = State::load(&state_path)?;
                state.removed.insert(id.clone());
                state.save(&state_path)?;
            }
            Ok(())
        }
        Op::Rename { from, to } => rename_checked(inst, to, from),
        Op::AddSeparator { folder, trash_id, profile, before, .. } => {
            let src = inst.mods_dir().join(folder);
            let dst = trash_dir(inst, trash_id).join("mod");
            move_to_trash(&src, &dst)?;
            write_modlist(inst, profile, before, manifest)
        }
        Op::SeparatorColor { folder, before, .. } => {
            let meta_path = inst.mods_dir().join(folder).join("meta.ini");
            meta::save_color(&meta_path, before.as_deref())
        }
    }
}

fn apply_redo(inst: &Instance, op: &Op, manifest: Option<&Manifest>) -> Result<()> {
    match op {
        Op::Modlist { profile, after, .. } => write_modlist(inst, profile, after, manifest),
        Op::DeleteMod { folder, trash_id, profiles } => {
            let src = inst.mods_dir().join(folder);
            let dst = trash_dir(inst, trash_id).join("mod");
            move_to_trash(&src, &dst)?;
            for diff in profiles {
                write_modlist(inst, &diff.profile, &diff.after, manifest)?;
            }
            Ok(())
        }
        Op::DeleteBuildMod { id, folder, trash_id, installed, profiles, .. } => {
            if let Some(folder) = folder {
                let src = inst.mods_dir().join(folder);
                let dst = trash_dir(inst, trash_id).join("mod");
                move_to_trash(&src, &dst)?;
            }
            if installed.is_some() {
                let src_files = files::record_path(inst, id);
                let dst_files = trash_dir(inst, trash_id).join("files.json");
                move_to_trash(&src_files, &dst_files)?;
            }
            let state_path = install::state_path(inst);
            let mut state = State::load(&state_path)?;
            state.mods.remove(id);
            state.removed.insert(id.clone());
            state.save(&state_path)?;
            for diff in profiles {
                write_modlist(inst, &diff.profile, &diff.after, manifest)?;
            }
            Ok(())
        }
        Op::RestoreBuildMod { id, .. } => install::restore_mod(inst, id),
        Op::Rename { from, to } => rename_checked(inst, from, to),
        Op::AddSeparator { folder, trash_id, profile, after, .. } => {
            let src = trash_dir(inst, trash_id).join("mod");
            let dst = inst.mods_dir().join(folder);
            if src.exists() {
                restore_from_trash(&src, &dst, folder)?;
            } else if !dst.exists() {
                std::fs::create_dir_all(&dst).map_err(|e| Error::io(&dst, e))?;
            }
            write_modlist(inst, profile, after, manifest)
        }
        Op::SeparatorColor { folder, after, .. } => {
            let meta_path = inst.mods_dir().join(folder).join("meta.ini");
            meta::save_color(&meta_path, after.as_deref())
        }
    }
}

fn check_rename(inst: &Instance, from: &str, to: &str) -> Result<()> {
    let mods = inst.mods_dir();
    if !mods.join(from).exists() {
        return Err(Error::Manifest(format!("Папка «{from}» не найдена")));
    }
    if mods.join(to).exists() && !from.eq_ignore_ascii_case(to) {
        return Err(Error::Manifest(format!("Папка «{to}» уже существует")));
    }
    Ok(())
}

fn check_restore_folder(inst: &Instance, trash_id: &str, folder: &str) -> Result<()> {
    if trash_dir(inst, trash_id).join("mod").exists() && inst.mods_dir().join(folder).exists() {
        return Err(Error::Manifest(format!("Папка «{folder}» уже существует, отменить удаление нельзя")));
    }
    Ok(())
}

fn preflight_undo(inst: &Instance, op: &Op) -> Result<()> {
    match op {
        Op::DeleteMod { folder, trash_id, .. } => check_restore_folder(inst, trash_id, folder),
        Op::DeleteBuildMod { folder: Some(folder), trash_id, .. } => check_restore_folder(inst, trash_id, folder),
        Op::Rename { from, to } => check_rename(inst, to, from),
        _ => Ok(()),
    }
}

fn preflight_redo(inst: &Instance, op: &Op) -> Result<()> {
    match op {
        Op::Rename { from, to } => check_rename(inst, from, to),
        Op::AddSeparator { folder, trash_id, .. } => check_restore_folder(inst, trash_id, folder),
        _ => Ok(()),
    }
}

fn rename_checked(inst: &Instance, from: &str, to: &str) -> Result<()> {
    check_rename(inst, from, to)?;
    mod_install::rename(inst, from, to)
}

impl Stack {
    pub fn push(&mut self, inst: &Instance, action: Action) {
        for discarded in self.redo.drain(..) {
            discarded.discard_trash(inst);
        }
        self.undo.push(action);
        while self.undo.len() > MAX_ENTRIES {
            let oldest = self.undo.remove(0);
            oldest.discard_trash(inst);
        }
    }

    pub fn undo(&mut self, inst: &Instance, manifest: Option<&Manifest>) -> Result<Option<String>> {
        let Some(action) = self.undo.pop() else { return Ok(None) };
        for op in action.ops.iter().rev() {
            if let Err(e) = preflight_undo(inst, op) {
                self.undo.push(action);
                return Err(e);
            }
        }
        for op in action.ops.iter().rev() {
            if let Err(e) = apply_undo(inst, op, manifest) {
                self.undo.push(action);
                return Err(e);
            }
        }
        let label = action.label.clone();
        self.redo.push(action);
        Ok(Some(label))
    }

    pub fn redo(&mut self, inst: &Instance, manifest: Option<&Manifest>) -> Result<Option<String>> {
        let Some(action) = self.redo.pop() else { return Ok(None) };
        for op in &action.ops {
            if let Err(e) = preflight_redo(inst, op) {
                self.redo.push(action);
                return Err(e);
            }
        }
        for op in &action.ops {
            if let Err(e) = apply_redo(inst, op, manifest) {
                self.redo.push(action);
                return Err(e);
            }
        }
        let label = action.label.clone();
        self.undo.push(action);
        Ok(Some(label))
    }

    pub fn status(&self) -> UndoStatus {
        UndoStatus {
            undo: self.undo.last().map(|a| a.label.clone()),
            redo: self.redo.last().map(|a| a.label.clone()),
        }
    }

    pub fn clear(&mut self, inst: &Instance) {
        for action in self.undo.drain(..).chain(self.redo.drain(..)) {
            action.discard_trash(inst);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::files::{self, FileList};
    use crate::manifest::tests::{manifest, spec};
    use crate::manifest::ModEntry;
    use crate::meta::{self, ModMeta};
    use crate::mod_install;
    use crate::modlist::{Entry, EntryState, ModList};
    use crate::tree::FileEntry;

    fn setup_instance(mods: &[&str], profiles: &[&str]) -> (tempfile::TempDir, Instance) {
        let tmp = tempfile::tempdir().unwrap();
        let inst = Instance::new(tmp.path());
        for m in mods {
            let dir = inst.mods_dir().join(m);
            std::fs::create_dir_all(&dir).unwrap();
            if !m.ends_with("_separator") {
                std::fs::write(dir.join("mod.txt"), format!("data of {m}")).unwrap();
            }
        }
        for p in profiles {
            std::fs::create_dir_all(inst.profile_dir(p)).unwrap();
        }
        (tmp, inst)
    }

    fn write_list(inst: &Instance, profile: &str, entries: Vec<Entry>) -> String {
        let path = inst.modlist_path(profile);
        ModList { entries }.save(&path).unwrap();
        std::fs::read_to_string(&path).unwrap()
    }

    fn read_names(inst: &Instance, profile: &str) -> Vec<(String, EntryState)> {
        ModList::load(&inst.modlist_path(profile))
            .unwrap()
            .entries
            .into_iter()
            .map(|e| (e.name, e.state))
            .collect()
    }

    #[test]
    fn modlist_undo_redo_and_redo_clears_on_new_push() {
        let (_tmp, inst) = setup_instance(&["A", "B"], &["P"]);
        let s0 = write_list(&inst, "P", vec![Entry::enabled("A"), Entry::enabled("B")]);
        let s1 = write_list(&inst, "P", vec![Entry::disabled("A"), Entry::enabled("B")]);
        let s2 = write_list(&inst, "P", vec![Entry::disabled("A"), Entry::disabled("B")]);

        let mut stack = Stack::default();
        stack.push(&inst, Action::single("Выключение «A»", Op::Modlist { profile: "P".into(), before: s0, after: s1.clone() }));
        stack.push(&inst, Action::single("Выключение «B»", Op::Modlist { profile: "P".into(), before: s1.clone(), after: s2 }));

        assert_eq!(stack.status(), UndoStatus { undo: Some("Выключение «B»".into()), redo: None });

        assert_eq!(stack.undo(&inst, None).unwrap(), Some("Выключение «B»".into()));
        assert_eq!(read_names(&inst, "P"), [("A".into(), EntryState::Disabled), ("B".into(), EntryState::Enabled)]);
        assert_eq!(stack.status(), UndoStatus { undo: Some("Выключение «A»".into()), redo: Some("Выключение «B»".into()) });

        assert_eq!(stack.undo(&inst, None).unwrap(), Some("Выключение «A»".into()));
        assert_eq!(read_names(&inst, "P"), [("A".into(), EntryState::Enabled), ("B".into(), EntryState::Enabled)]);

        assert_eq!(stack.redo(&inst, None).unwrap(), Some("Выключение «A»".into()));
        assert_eq!(read_names(&inst, "P"), [("A".into(), EntryState::Disabled), ("B".into(), EntryState::Enabled)]);

        let s3 = write_list(&inst, "P", vec![Entry::enabled("B"), Entry::disabled("A")]);
        stack.push(&inst, Action::single("Перемещение «B»", Op::Modlist { profile: "P".into(), before: s1, after: s3 }));
        assert_eq!(stack.status().redo, None);
    }

    #[test]
    fn delete_mod_undo_restores_folder_and_all_profiles_and_redo_deletes_again() {
        let (_tmp, inst) = setup_instance(&["A", "B"], &["P1", "P2"]);
        write_list(&inst, "P1", vec![Entry::enabled("A"), Entry::disabled("B")]);
        write_list(&inst, "P2", vec![Entry::enabled("B"), Entry::enabled("A")]);

        let op = trash_remove(&inst, "A").unwrap();
        assert!(!inst.mods_dir().join("A").exists());
        assert_eq!(read_names(&inst, "P1"), [("B".into(), EntryState::Disabled)]);
        assert_eq!(read_names(&inst, "P2"), [("B".into(), EntryState::Enabled)]);

        let mut stack = Stack::default();
        stack.push(&inst, Action::single("Удаление «A»", op));

        assert_eq!(stack.undo(&inst, None).unwrap(), Some("Удаление «A»".into()));
        assert_eq!(std::fs::read_to_string(inst.mods_dir().join("A/mod.txt")).unwrap(), "data of A");
        assert_eq!(read_names(&inst, "P1"), [("A".into(), EntryState::Enabled), ("B".into(), EntryState::Disabled)]);
        assert_eq!(read_names(&inst, "P2"), [("B".into(), EntryState::Enabled), ("A".into(), EntryState::Enabled)]);

        assert_eq!(stack.redo(&inst, None).unwrap(), Some("Удаление «A»".into()));
        assert!(!inst.mods_dir().join("A").exists());
        assert_eq!(read_names(&inst, "P1"), [("B".into(), EntryState::Disabled)]);
        assert_eq!(read_names(&inst, "P2"), [("B".into(), EntryState::Enabled)]);
    }

    #[test]
    fn delete_mod_undo_fails_when_destination_folder_recreated() {
        let (_tmp, inst) = setup_instance(&["A"], &["P"]);
        write_list(&inst, "P", vec![Entry::enabled("A")]);

        let op = trash_remove(&inst, "A").unwrap();
        let mut stack = Stack::default();
        stack.push(&inst, Action::single("Удаление «A»", op));

        std::fs::create_dir_all(inst.mods_dir().join("A")).unwrap();
        assert!(stack.undo(&inst, None).is_err());
        assert_eq!(stack.status().undo.as_deref(), Some("Удаление «A»"));
    }

    #[test]
    fn delete_build_mod_undo_restores_folder_state_files_and_modlist() {
        let (_tmp, inst) = setup_instance(&["CoreMod", "OptMod"], &["LYNO"]);
        let mut opt = spec("opt", "h2");
        opt.optional = true;
        opt.name = "OptMod".into();
        let mut core = spec("core", "h1");
        core.name = "CoreMod".into();
        let m = manifest(vec![ModEntry::Mod(core), ModEntry::Mod(opt)]);

        let installed_opt = InstalledMod {
            folder: "OptMod".into(),
            hash: "h2".into(),
            damaged: false,
            reset_settings: false,
            fomod: Some("saved-choice".into()),
        };
        let state = State {
            build_version: Some("1.0".into()),
            mods: [
                ("core".into(), InstalledMod { folder: "CoreMod".into(), hash: "h1".into(), damaged: false, reset_settings: false, fomod: None }),
                ("opt".into(), installed_opt.clone()),
            ]
            .into(),
            ..Default::default()
        };
        state.save(&crate::install::state_path(&inst)).unwrap();
        let file_list = FileList::new("opt", "h2", &[(FileEntry { path: "mod.txt".into(), size: 14, mtime: 0 }, "abc".into())]);
        files::save(&inst, &file_list).unwrap();
        write_list(&inst, "LYNO", vec![Entry::enabled("CoreMod"), Entry::enabled("OptMod")]);

        let op = trash_remove_build_mod(&inst, &m, "opt").unwrap();
        assert!(!inst.mods_dir().join("OptMod").exists());
        assert!(files::load(&inst, "opt", "h2").is_none());
        let after_state = State::load(&crate::install::state_path(&inst)).unwrap();
        assert!(!after_state.mods.contains_key("opt"));
        assert!(after_state.removed.contains("opt"));

        let mut stack = Stack::default();
        stack.push(&inst, Action::single("Удаление «OptMod»", op));

        stack.undo(&inst, Some(&m)).unwrap();
        assert_eq!(std::fs::read_to_string(inst.mods_dir().join("OptMod/mod.txt")).unwrap(), "data of OptMod");
        assert_eq!(files::load(&inst, "opt", "h2"), Some(file_list.clone()));
        let restored_state = State::load(&crate::install::state_path(&inst)).unwrap();
        assert_eq!(restored_state.mods.get("opt"), Some(&installed_opt));
        assert!(!restored_state.removed.contains("opt"));
        assert_eq!(read_names(&inst, "LYNO"), [("CoreMod".into(), EntryState::Enabled), ("OptMod".into(), EntryState::Enabled)]);

        stack.redo(&inst, Some(&m)).unwrap();
        assert!(!inst.mods_dir().join("OptMod").exists());
        assert!(files::load(&inst, "opt", "h2").is_none());
        let redone_state = State::load(&crate::install::state_path(&inst)).unwrap();
        assert!(!redone_state.mods.contains_key("opt"));
        assert!(redone_state.removed.contains("opt"));
    }

    #[test]
    fn batch_delete_undoes_all_mods_in_one_step() {
        let (_tmp, inst) = setup_instance(&["A", "B", "C"], &["P"]);
        write_list(&inst, "P", vec![Entry::enabled("A"), Entry::disabled("B"), Entry::enabled("C")]);

        let op_a = trash_remove(&inst, "A").unwrap();
        let op_b = trash_remove(&inst, "B").unwrap();
        let mut stack = Stack::default();
        stack.push(&inst, Action { label: "Удаление 2 модов".into(), ops: vec![op_a, op_b] });

        assert!(!inst.mods_dir().join("A").exists());
        assert!(!inst.mods_dir().join("B").exists());

        stack.undo(&inst, None).unwrap();
        assert!(inst.mods_dir().join("A/mod.txt").is_file());
        assert!(inst.mods_dir().join("B/mod.txt").is_file());
        assert_eq!(
            read_names(&inst, "P"),
            [("A".into(), EntryState::Enabled), ("B".into(), EntryState::Disabled), ("C".into(), EntryState::Enabled)]
        );

        stack.redo(&inst, None).unwrap();
        assert!(!inst.mods_dir().join("A").exists());
        assert!(!inst.mods_dir().join("B").exists());
        assert_eq!(read_names(&inst, "P"), [("C".into(), EntryState::Enabled)]);

        std::fs::create_dir_all(inst.mods_dir().join("A")).unwrap();
        assert!(stack.undo(&inst, None).is_err());
        assert!(!inst.mods_dir().join("B").exists());
    }

    #[test]
    fn rename_separator_color_and_restore_build_mod_roundtrip() {
        let (_tmp, inst) = setup_instance(&["ModA", "Sep_separator"], &["P"]);
        write_list(&inst, "P", vec![Entry::separator("Sep"), Entry::enabled("ModA")]);
        let mut stack = Stack::default();

        mod_install::rename(&inst, "ModA", "ModB").unwrap();
        stack.push(&inst, Action::single("Переименование «ModA»", Op::Rename { from: "ModA".into(), to: "ModB".into() }));

        let before = std::fs::read_to_string(inst.modlist_path("P")).unwrap();
        let added = mod_install::add_separator(&inst, "P", "NewSep", None).unwrap();
        let after = std::fs::read_to_string(inst.modlist_path("P")).unwrap();
        stack.push(
            &inst,
            Action::single(
                "Разделитель «NewSep»",
                Op::AddSeparator { folder: added.clone(), trash_id: new_trash_id(), profile: "P".into(), before, after },
            ),
        );

        let meta_path = inst.mods_dir().join(&added).join("meta.ini");
        meta::save_color(&meta_path, Some("#ff00aa")).unwrap();
        stack.push(
            &inst,
            Action::single(
                "Цвет «NewSep»",
                Op::SeparatorColor { folder: added.clone(), before: None, after: Some("#ff00aa".into()) },
            ),
        );

        let mut st = State::default();
        st.removed.insert("opt".into());
        st.save(&crate::install::state_path(&inst)).unwrap();
        crate::install::restore_mod(&inst, "opt").unwrap();
        stack.push(&inst, Action::single("Возврат «opt»", Op::RestoreBuildMod { id: "opt".into(), was_removed: true }));

        stack.undo(&inst, None).unwrap();
        assert!(State::load(&crate::install::state_path(&inst)).unwrap().removed.contains("opt"));

        stack.undo(&inst, None).unwrap();
        assert_eq!(ModMeta::load(&meta_path).unwrap().color, None);

        stack.undo(&inst, None).unwrap();
        assert!(!inst.mods_dir().join(&added).exists());

        stack.undo(&inst, None).unwrap();
        assert!(inst.mods_dir().join("ModA").is_dir());
        assert!(!inst.mods_dir().join("ModB").exists());

        stack.redo(&inst, None).unwrap();
        assert!(inst.mods_dir().join("ModB").is_dir());

        stack.redo(&inst, None).unwrap();
        assert!(inst.mods_dir().join(&added).is_dir());

        stack.redo(&inst, None).unwrap();
        assert_eq!(ModMeta::load(&meta_path).unwrap().color.as_deref(), Some("#ff00aa"));

        stack.redo(&inst, None).unwrap();
        assert!(!State::load(&crate::install::state_path(&inst)).unwrap().removed.contains("opt"));
    }

    #[test]
    fn trash_is_cleaned_on_redo_clear_eviction_and_purge() {
        let (_tmp, inst) = setup_instance(&["A", "B", "C"], &["P"]);
        write_list(&inst, "P", vec![Entry::enabled("A"), Entry::enabled("B"), Entry::enabled("C")]);
        let mut stack = Stack::default();

        let op_a = trash_remove(&inst, "A").unwrap();
        let trash_a = match &op_a {
            Op::DeleteMod { trash_id, .. } => trash_root(&inst).join(trash_id),
            _ => unreachable!(),
        };
        assert!(trash_a.is_dir());
        stack.push(&inst, Action::single("Удаление «A»", op_a));

        for i in 0..MAX_ENTRIES {
            let s = std::fs::read_to_string(inst.modlist_path("P")).unwrap();
            stack.push(&inst, Action::single(format!("edit {i}"), Op::Modlist { profile: "P".into(), before: s.clone(), after: s }));
        }
        assert!(!trash_a.exists());

        let op_b = trash_remove(&inst, "B").unwrap();
        let trash_b = match &op_b {
            Op::DeleteMod { trash_id, .. } => trash_root(&inst).join(trash_id),
            _ => unreachable!(),
        };
        stack.push(&inst, Action::single("Удаление «B»", op_b));
        assert!(trash_b.is_dir());
        purge_trash(&inst);
        assert!(!trash_root(&inst).exists());
    }
}
