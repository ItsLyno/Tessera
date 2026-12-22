use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

use lyno_core::backup::{self, BackupList, BackupScope, BackupSummary, BackupTrigger, CreateRequest, Event, GcReport, Store};
use lyno_core::games::Game;
use lyno_core::install;
use lyno_core::mo2::Instance;
use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, State as TauriState};

use crate::commands::{err, installed_manifest, not_in_coop, profile, running_processes, snapshot, CmdResult};
use crate::settings::{self, Settings};
use crate::AppState;

pub(crate) const BACKUP_RUNNING: &str = "Дождитесь окончания резервного копирования";

#[derive(Clone, Copy, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum BackupAction {
    Create,
    Restore,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct BackupFinished {
    ok: bool,
    action: BackupAction,
    error: Option<String>,
}

pub(crate) fn store_for(app: &AppHandle, game_id: &str) -> CmdResult<Store> {
    let data_dir = app.path().app_local_data_dir().map_err(err)?;
    Ok(Store::new(settings::backups_dir(&data_dir, game_id)))
}

fn active_instance_name(settings: &Settings, game: &Game) -> String {
    settings.active().map_or_else(|| game.name.clone(), |i| i.name.clone())
}

fn default_backup_name(settings: &Settings, game: &Game) -> String {
    let base = active_instance_name(settings, game);
    let now = time::OffsetDateTime::now_utc();
    format!("{base} ({:04}-{:02}-{:02} {:02}:{:02})", now.year(), u8::from(now.month()), now.day(), now.hour(), now.minute())
}

fn acquire_backup_slot(state: &AppState) -> CmdResult<Arc<AtomicBool>> {
    if state.update.lock().unwrap().is_some() {
        return Err("Дождитесь окончания обновления сборки".into());
    }
    if state.verify.lock().unwrap().is_some() {
        return Err("Дождитесь окончания проверки файлов".into());
    }
    if state.author_job.lock().unwrap().is_some() {
        return Err("Дождитесь окончания операции автора".into());
    }
    let mut slot = state.backup.lock().unwrap();
    if slot.is_some() {
        return Err(BACKUP_RUNNING.into());
    }
    let cancel = Arc::new(AtomicBool::new(false));
    *slot = Some(cancel.clone());
    Ok(cancel)
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn run_auto_backup_if_needed(
    store: &Store,
    inst: &Instance,
    game: &Game,
    settings: &Settings,
    installed_version: Option<&str>,
    target_version: &str,
    trigger: BackupTrigger,
    cancel: &AtomicBool,
    on_event: &mut dyn FnMut(install::Event),
) -> lyno_core::Result<Option<BackupSummary>> {
    let Some(current_version) = installed_version else {
        return Ok(None);
    };
    if current_version == target_version {
        return Ok(None);
    }
    let cfg = settings.backup_settings();
    if !cfg.auto_before_update {
        return Ok(None);
    }
    let name = match trigger {
        BackupTrigger::AutoSwitch => format!("Автобекап перед переходом на {target_version}"),
        _ => format!("Автобекап перед обновлением до {target_version}"),
    };
    let req = CreateRequest {
        name,
        game: game.id.clone(),
        instance_name: active_instance_name(settings, game),
        scope: cfg.auto_scope,
        trigger,
    };
    let summary = backup::create(store, inst, game, &req, cancel, &mut |ev| match ev {
        Event::Step { index, total, label } => on_event(install::Event::Step { index, total, label: format!("Бекап: {label}") }),
        Event::Bytes { done, total } => on_event(install::Event::Bytes { done, total }),
        Event::Done => {}
    })?;
    let keep = cfg.auto_keep.max(1) as usize;
    backup::prune_auto(store, inst.root(), keep)?;
    Ok(Some(summary))
}

#[tauri::command]
pub async fn backup_list(app: AppHandle) -> CmdResult<BackupList> {
    let game_id = app.state::<AppState>().game().id.clone();
    let store = store_for(&app, &game_id)?;
    tauri::async_runtime::spawn_blocking(move || backup::list(&store)).await.map_err(err)?.map_err(err)
}

#[tauri::command]
pub fn backup_create(app: AppHandle, name: Option<String>, scope: BackupScope) -> CmdResult<()> {
    let state = app.state::<AppState>();
    let settings = state.settings.lock().unwrap().clone();
    let game = state.game();
    let inst = Instance::new(&settings.instance_dir);
    if !inst.is_installed() {
        return Err("Mod Organizer 2 не установлен для этой игры".into());
    }
    if running_processes(&state) != (false, false) {
        return Err("Закройте игру и Mod Organizer 2 перед созданием бекапа".into());
    }
    let store = store_for(&app, &game.id)?;
    let cancel = acquire_backup_slot(&state)?;
    let label = name
        .map(|s| s.trim().to_owned())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| default_backup_name(&settings, game));
    let req = CreateRequest {
        name: label,
        game: game.id.clone(),
        instance_name: active_instance_name(&settings, game),
        scope,
        trigger: BackupTrigger::Manual,
    };

    std::thread::spawn(move || {
        log::info!("backup create started for {}: {:?}", game.id, req.scope);
        let mut last_emit = std::time::Instant::now() - std::time::Duration::from_secs(1);
        let result = backup::create(&store, &inst, game, &req, &cancel, &mut |ev| {
            let is_bytes = matches!(ev, Event::Bytes { .. });
            if !is_bytes || last_emit.elapsed().as_millis() >= 100 {
                last_emit = std::time::Instant::now();
                let _ = app.emit("backup-progress", ev);
            }
        });
        *app.state::<AppState>().backup.lock().unwrap() = None;
        let finished = match result {
            Ok(s) => {
                log::info!("backup {} created ({} files, {} bytes stored)", s.id, s.total_files, s.stored_bytes);
                BackupFinished { ok: true, action: BackupAction::Create, error: None }
            }
            Err(lyno_core::Error::Cancelled) => {
                log::info!("backup create cancelled");
                BackupFinished { ok: false, action: BackupAction::Create, error: None }
            }
            Err(e) => {
                log::error!("backup create failed: {e}");
                BackupFinished { ok: false, action: BackupAction::Create, error: Some(e.to_string()) }
            }
        };
        let _ = app.emit("backup-finished", finished);
    });
    Ok(())
}

#[tauri::command]
pub fn backup_restore(app: AppHandle, id: u64, backup_before: bool) -> CmdResult<()> {
    let state = app.state::<AppState>();
    let settings = state.settings.lock().unwrap().clone();
    let game = state.game();
    let inst = Instance::new(&settings.instance_dir);
    if !inst.is_installed() {
        return Err("Mod Organizer 2 не установлен для этой игры".into());
    }
    not_in_coop(&inst)?;
    if running_processes(&state) != (false, false) {
        return Err("Закройте игру и Mod Organizer 2 перед восстановлением бекапа".into());
    }
    let store = store_for(&app, &game.id)?;
    let cancel = acquire_backup_slot(&state)?;
    crate::commands::clear_undo_for_instance(&state, &inst);
    let instance_name = active_instance_name(&settings, game);
    let game_dir = settings.game_dir().map(std::path::Path::to_owned);

    std::thread::spawn(move || {
        log::info!("backup restore {} started for {}", id, game.id);
        let mut last_emit = std::time::Instant::now() - std::time::Duration::from_secs(1);
        let mut emit = |ev: Event| {
            let is_bytes = matches!(ev, Event::Bytes { .. });
            if !is_bytes || last_emit.elapsed().as_millis() >= 100 {
                last_emit = std::time::Instant::now();
                let _ = app.emit("backup-progress", ev);
            }
        };
        let result = (|| -> lyno_core::Result<()> {
            let prof = profile(&inst);
            snapshot(&inst, &prof, "Перед восстановлением бекапа", false);
            if backup_before {
                let target_scope = backup::list(&store)?
                    .backups
                    .into_iter()
                    .find(|b| b.id == id)
                    .map_or(BackupScope::Full, |b| b.scope);
                let req = CreateRequest {
                    name: "Перед восстановлением бекапа".into(),
                    game: game.id.clone(),
                    instance_name,
                    scope: target_scope,
                    trigger: BackupTrigger::AutoBeforeRestore,
                };
                backup::create(&store, &inst, game, &req, &cancel, &mut |ev| match ev {
                    Event::Step { index, total, label } => emit(Event::Step { index, total, label: format!("Бекап текущего состояния: {label}") }),
                    Event::Bytes { done, total } => emit(Event::Bytes { done, total }),
                    Event::Done => {}
                })?;
            }
            let manifest = installed_manifest(&inst);
            backup::restore(&store, &inst, game, id, manifest.as_ref(), &cancel, &mut emit)?;
            if let Some(dir) = game_dir.as_deref().filter(|_| inst.ini_path().is_file()) {
                let _ = inst.set_game_path(dir);
            }
            crate::cache::disk().clear();
            Ok(())
        })();
        *app.state::<AppState>().backup.lock().unwrap() = None;
        let finished = match result {
            Ok(()) => {
                log::info!("backup {} restored", id);
                BackupFinished { ok: true, action: BackupAction::Restore, error: None }
            }
            Err(lyno_core::Error::Cancelled) => {
                log::info!("backup restore cancelled");
                BackupFinished { ok: false, action: BackupAction::Restore, error: None }
            }
            Err(e) => {
                log::error!("backup restore failed: {e}");
                BackupFinished { ok: false, action: BackupAction::Restore, error: Some(e.to_string()) }
            }
        };
        let _ = app.emit("backup-finished", finished);
    });
    Ok(())
}

#[tauri::command]
pub async fn backup_delete(app: AppHandle, id: u64) -> CmdResult<GcReport> {
    let state = app.state::<AppState>();
    if state.backup.lock().unwrap().is_some() {
        return Err(BACKUP_RUNNING.into());
    }
    let game_id = state.game().id.clone();
    let store = store_for(&app, &game_id)?;
    tauri::async_runtime::spawn_blocking(move || backup::delete(&store, id)).await.map_err(err)?.map_err(err)
}

#[tauri::command]
pub fn backup_cancel(state: TauriState<'_, AppState>) {
    if let Some(flag) = state.backup.lock().unwrap().as_ref() {
        flag.store(true, Ordering::Relaxed);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::settings::{BackupSettings, InstanceEntry};

    fn temp_dir(label: &str) -> std::path::PathBuf {
        let nanos = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos();
        let dir = std::env::temp_dir().join(format!("tessera-backup-{label}-{nanos}"));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn auto_backup_skips_initial_install_and_rotates_on_updates() {
        let root = temp_dir("auto");
        let inst_dir = root.join("inst");
        let inst = Instance::new(&inst_dir);
        std::fs::create_dir_all(inst.profile_dir("LYNO")).unwrap();
        std::fs::write(inst.ini_path(), "[General]\r\ngameName=Cyberpunk 2077\r\n").unwrap();
        std::fs::write(inst.modlist_path("LYNO"), "+ModA\r\n").unwrap();
        std::fs::create_dir_all(inst.mods_dir().join("ModA")).unwrap();
        std::fs::write(inst.mods_dir().join("ModA/a.txt"), "v1").unwrap();

        let store = Store::new(root.join("backups/cyberpunk2077"));
        let game = lyno_core::games::cyberpunk();
        let cancel = AtomicBool::new(false);
        let mut settings = Settings::load_or_default(&root.join("missing.json"), &root, |_| None);
        settings.instance_dir = inst_dir.clone();
        settings.instances = vec![InstanceEntry {
            name: "LYNO//HARDWIRED".into(),
            dir: inst_dir.clone(),
            game: "cyberpunk2077".into(),
            modpack: game.modpack.as_ref().map(|m| m.manifest.clone()),
        }];
        settings.backup.insert(
            "cyberpunk2077".into(),
            BackupSettings { auto_before_update: true, auto_scope: BackupScope::ConfigOnly, auto_keep: 2 },
        );

        assert!(run_auto_backup_if_needed(&store, &inst, game, &settings, None, "1.0.0", BackupTrigger::AutoUpdate, &cancel, &mut |_| {}).unwrap().is_none());
        assert!(run_auto_backup_if_needed(&store, &inst, game, &settings, Some("1.0.0"), "1.0.0", BackupTrigger::AutoUpdate, &cancel, &mut |_| {}).unwrap().is_none());

        let manual = backup::create(
            &store,
            &inst,
            game,
            &CreateRequest {
                name: "Manual".into(),
                game: game.id.clone(),
                instance_name: "LYNO//HARDWIRED".into(),
                scope: BackupScope::ConfigOnly,
                trigger: BackupTrigger::Manual,
            },
            &cancel,
            &mut |_| {},
        )
        .unwrap();

        let b1 = run_auto_backup_if_needed(&store, &inst, game, &settings, Some("1.0.0"), "1.1.0", BackupTrigger::AutoUpdate, &cancel, &mut |_| {}).unwrap().unwrap();
        let b2 = run_auto_backup_if_needed(&store, &inst, game, &settings, Some("1.1.0"), "1.2.0", BackupTrigger::AutoUpdate, &cancel, &mut |_| {}).unwrap().unwrap();
        let b3 = run_auto_backup_if_needed(&store, &inst, game, &settings, Some("1.2.0"), "1.0.0", BackupTrigger::AutoSwitch, &cancel, &mut |_| {}).unwrap().unwrap();

        let ids: Vec<u64> = backup::list(&store).unwrap().backups.into_iter().map(|b| b.id).collect();
        assert!(ids.contains(&manual.id));
        assert!(ids.contains(&b3.id));
        assert!(ids.contains(&b2.id));
        assert!(!ids.contains(&b1.id));

        settings.backup.get_mut("cyberpunk2077").unwrap().auto_before_update = false;
        assert!(run_auto_backup_if_needed(&store, &inst, game, &settings, Some("1.0.0"), "2.0.0", BackupTrigger::AutoUpdate, &cancel, &mut |_| {}).unwrap().is_none());

        let _ = std::fs::remove_dir_all(&root);
    }
}
