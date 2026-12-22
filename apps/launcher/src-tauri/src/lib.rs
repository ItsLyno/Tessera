mod author;
mod backup;
mod browser;
mod cache;
mod commands;
mod library;
mod lock_window;
mod nexus;
mod requires;
mod secrets;
mod settings;
mod window_glass;

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::AtomicBool;
use std::sync::{Arc, Mutex};

use lyno_core::games::{Catalog, Game};
use lyno_core::manifest::Manifest;
use lyno_core::mo2::Instance;
use lyno_core::undo;
use tauri::Manager;

pub struct AppState {
    settings: Mutex<settings::Settings>,
    /// Games built in and from `plugins/` of the data folder.
    games: Catalog,
    /// `settings.active_game` from `games`: its own lock, so it can be read while settings are held.
    game: Mutex<&'static Game>,
    settings_path: std::path::PathBuf,
    /// Last manifest fetched from GitHub.
    manifest: Mutex<Option<Manifest>>,
    /// Cancel flag of the running update, if any.
    update: Mutex<Option<Arc<AtomicBool>>>,
    /// Cancel flag of the running integrity check, if any.
    verify: Mutex<Option<Arc<AtomicBool>>>,
    /// Cancel flag of the running author build or publish, if any.
    author_job: Mutex<Option<Arc<AtomicBool>>>,
    backup: Mutex<Option<Arc<AtomicBool>>>,
    /// Build of this session waiting to be published.
    built: Mutex<Option<author::BuiltRelease>>,
    /// Launcher release found by the last update check.
    launcher_update: Mutex<Option<tauri_plugin_updater::Update>>,
    nexus: nexus::NexusState,
    mod_cards: Arc<lyno_core::mod_cards::ModCards>,
    /// When the game last started (launched here, or first seen running): its logs are the last run's.
    last_launch: Mutex<Option<std::time::SystemTime>>,
    undo: Mutex<HashMap<(PathBuf, String), undo::Stack>>,
}

impl AppState {
    /// The game the launcher shows.
    fn game(&self) -> &'static Game {
        *self.game.lock().unwrap()
    }
}

/// One rotated file is kept so a report still covers the session before
/// the one that hit the size limit.
fn log_plugin<R: tauri::Runtime>() -> tauri::plugin::TauriPlugin<R> {
    use tauri_plugin_log::{RotationStrategy, Target, TargetKind};
    tauri_plugin_log::Builder::new()
        .targets([Target::new(TargetKind::LogDir { file_name: Some(LOG_FILE.into()) }), Target::new(TargetKind::Stdout)])
        .level(log::LevelFilter::Info)
        .max_file_size(1024 * 1024)
        .rotation_strategy(RotationStrategy::KeepSome(1))
        .build()
}

const LOG_FILE: &str = "launcher";

/// The nxm link among command-line arguments: Windows starts the launcher
/// with the link as its argument (see `lyno_core::nxm::register`).
fn nxm_arg(args: &[String]) -> Option<&String> {
    args.iter().skip(1).find(|a| a.to_ascii_lowercase().starts_with("nxm://"))
}

pub fn run() {
    tauri::Builder::default()
        // First: a second launcher (started for an nxm link) hands its arguments
        // over to this one and exits.
        .plugin(tauri_plugin_single_instance::init(|app, args, _cwd| {
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.unminimize();
                let _ = window.set_focus();
            }
            if let Some(url) = nxm_arg(&args) {
                nexus::receive(app, url);
            }
            if let Some(link) = library::link_arg(&args) {
                library::receive_link(app, link);
            }
        }))
        .plugin(log_plugin())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .register_asynchronous_uri_scheme_protocol(nexus::MOD_COVER_SCHEME, |ctx, request, responder| {
            let app = ctx.app_handle().clone();
            tauri::async_runtime::spawn_blocking(move || responder.respond(nexus::mod_cover(&app, request.uri().path())));
        })
        .setup(|app| {
            log::info!("Tessera {} started", app.package_info().version);
            let config_dir = app.path().app_config_dir()?;
            let data_dir = app.path().app_local_data_dir()?;
            let settings_path = config_dir.join("settings.json");
            let games = Catalog::load(&data_dir.join("plugins"));
            let built_in = |id: &str| games.get(id)?.modpack.as_ref().map(|m| m.manifest.clone());
            let mut settings = settings::Settings::load_or_default(&settings_path, &data_dir, built_in);
            for e in &games.errors {
                log::error!("game plugin {}: {}", e.dir.display(), e.message);
            }
            let game = games.get(&settings.active_game).unwrap_or_else(|| {
                log::warn!("game {:?} has no plugin, showing {}", settings.active_game, games.games[0].id);
                settings.select_game(&games.games[0].id);
                games.games[0]
            });
            settings.detect_game_dir(game);
            let trash_dirs: Vec<PathBuf> = settings.instances.iter().map(|i| i.dir.clone()).collect();
            std::thread::spawn(move || {
                for dir in trash_dirs {
                    undo::purge_trash(&Instance::new(&dir));
                }
            });
            app.manage(AppState {
                settings: Mutex::new(settings),
                games,
                game: Mutex::new(game),
                settings_path,
                manifest: Mutex::new(None),
                update: Mutex::new(None),
                verify: Mutex::new(None),
                author_job: Mutex::new(None),
                backup: Mutex::new(None),
                built: Mutex::new(None),
                last_launch: Mutex::new(None),
                launcher_update: Mutex::new(None),
                nexus: nexus::NexusState::default(),
                mod_cards: Arc::new(lyno_core::mod_cards::ModCards::new(data_dir.join("covers").join("nexus"))),
                undo: Mutex::new(HashMap::new()),
            });
            let args: Vec<String> = std::env::args().collect();
            if let Some(url) = nxm_arg(&args) {
                nexus::receive(app.handle(), url);
            }
            if let Some(link) = library::link_arg(&args) {
                library::receive_link(app.handle(), link);
            }
            if !cfg!(debug_assertions) {
                if let Err(e) = std::env::current_exe().map_err(|e| e.to_string()).and_then(|exe| lyno_core::library::register_link_handler(&exe).map_err(|e| e.to_string())) {
                    log::warn!("tessera:// links: {e}");
                }
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::get_settings,
            commands::allow_background,
            window_glass::set_window_glass,
            commands::save_settings,
            commands::detect_games,
            commands::games,
            commands::game_select,
            commands::game_remove,
            commands::plugin_install,
            commands::plugin_remove,
            commands::restart,
            commands::profiles,
            commands::profile_select,
            commands::profile_create,
            commands::profile_rename,
            commands::profile_delete,
            commands::get_status,
            commands::fetch_build,
            commands::local_build,
            commands::start_update,
            commands::cancel_update,
            commands::verify_build,
            commands::cancel_verify,
            commands::start_repair,
            commands::set_mod_enabled,
            commands::remove_build_mod,
            commands::apply_install_wizard,
            commands::wizard_fomod,
            commands::setup_images,
            commands::wizard_fomod_eval,
            commands::wizard_fomod_choice,
            commands::restore_build_mod,
            commands::last_run,
            commands::build_versions,
            commands::switch_build,
            commands::mod_conflicts,
            commands::modlist_history,
            commands::modlist_restore,
            commands::modlist_undo,
            commands::modlist_redo,
            commands::modlist_undo_status,
            backup::backup_list,
            backup::backup_create,
            backup::backup_restore,
            backup::backup_delete,
            backup::backup_cancel,
            author::author_metadata,
            author::author_save_metadata,
            author::author_wizard,
            author::author_setup_images,
            author::author_setup_read_image,
            author::author_setup_nexus_image,
            author::author_setup_save_image,
            author::author_fomod_mods,
            author::author_save_wizard,
            author::author_changes,
            author::author_adopt,
            author::author_rollback,
            author::author_secrets,
            author::author_enable,
            author::author_set_secret,
            author::author_built,
            author::author_preflight,
            author::author_versions,
            author::author_revert,
            author::author_build,
            author::author_publish,
            author::author_promote,
            author::author_channels,
            author::author_cancel,
            commands::open_mod_folder,
            commands::open_folder,
            commands::set_coop,
            commands::launch_game,
            commands::stop_game,
            commands::executables,
            commands::open_mo2,
            commands::export_report,
            commands::check_launcher_update,
            commands::install_launcher_update,
            nexus::nexus_status,
            nexus::nexus_set_key,
            nexus::nexus_logout,
            nexus::nexus_sso_login,
            nexus::nexus_sso_cancel,
            nexus::nxm_register,
            nexus::nxm_unregister,
            nexus::nexus_updates,
            nexus::nexus_check,
            nexus::nexus_check_cancel,
            nexus::nexus_jobs,
            nexus::nexus_cancel_job,
            nexus::nexus_clear_jobs,
            nexus::nexus_download,
            nexus::nexus_catalog,
            nexus::nexus_catalog_facets,
            nexus::nexus_catalog_mod,
            nexus::nexus_mod_cards,
            nexus::library_collections,
            library::library_wabbajack,
            library::library_tessera,
            library::library_preview,
            library::library_add,
            library::library_remove,
            library::library_install,
            library::library_take_link,
            nexus::translate_text,
            nexus::nexus_resolve_downloads,
            nexus::nexus_open_download,
            nexus::nexus_web_queue,
            nexus::nexus_fomod,
            nexus::nexus_fomod_eval,
            nexus::nexus_fomod_install,
            nexus::nexus_limits,
            nexus::downloads_recent,
            nexus::delete_download,
            nexus::archive_target,
            nexus::install_archive,
            nexus::install_roots,
            nexus::install_set_root,
            commands::user_mods,
            commands::set_user_mod_enabled,
            commands::set_mods_enabled,
            commands::bisect_status,
            commands::bisect_start,
            commands::bisect_answer,
            commands::bisect_back,
            commands::bisect_next_round,
            commands::bisect_measure,
            commands::bisect_finish,
            commands::open_user_mod_folder,
            commands::delete_mod,
            commands::delete_mods,
            commands::rename_mod,
            commands::move_user_mod,
            commands::move_user_mods,
            commands::add_separator,
            commands::set_separator_color,
            commands::overwrite_info,
            commands::overwrite_to_mod,
            commands::move_overwrite_to_mod,
            commands::clear_overwrite_runtime,
            commands::clear_overwrite,
            commands::overwrite_logs,
            commands::read_overwrite_log,
            nexus::reinstall_mod,
            commands::default_paths,
            commands::disk_free,
            commands::instance_select,
            commands::instance_add,
            commands::instance_remove,
            commands::instance_add_build,
            commands::start_mo2_setup,
            requires::requires,
            requires::start_requires_install,
        ])
        .build(tauri::generate_context!())
        .expect("error while building Tessera")
        .run(|app, event| {
            if let tauri::RunEvent::Exit = event {
                commands::purge_all_undo(app);
            }
        });
}
