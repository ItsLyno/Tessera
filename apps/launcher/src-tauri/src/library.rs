use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use lyno_core::download::Downloader;
use lyno_core::library::{self, FailedBuild, LibraryBuild, TesseraBuild, WabbajackList};
use lyno_core::mo2::Instance;
use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, State};

use crate::commands::{err, CmdResult};
use crate::AppState;

const WABBAJACK_FRESH: Duration = Duration::from_secs(6 * 3600);

static WABBAJACK: Mutex<Option<(Instant, Arc<Vec<WabbajackList>>)>> = Mutex::new(None);

#[tauri::command]
pub async fn library_wabbajack(app: AppHandle, refresh: bool) -> CmdResult<Vec<LibraryBuild>> {
    let game = app.state::<AppState>().game().nexus.clone();
    let cached = WABBAJACK.lock().unwrap().clone().filter(|(at, _)| !refresh && at.elapsed() < WABBAJACK_FRESH);
    let lists = match cached {
        Some((_, lists)) => lists,
        None => {
            let lists = tauri::async_runtime::spawn_blocking(|| library::wabbajack_lists(&Downloader::new()))
                .await
                .map_err(err)?
                .map_err(|e| format!("Не удалось загрузить списки Wabbajack: {e}"))?;
            let lists = Arc::new(lists);
            *WABBAJACK.lock().unwrap() = Some((Instant::now(), lists.clone()));
            lists
        }
    };
    Ok(library::wabbajack_builds(&lists, &game))
}

static PENDING_LINK: Mutex<Option<String>> = Mutex::new(None);

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TesseraRow {
    #[serde(flatten)]
    build: TesseraBuild,
    own: bool,
    installed: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TesseraView {
    builds: Vec<TesseraRow>,
    failed: Vec<FailedBuild>,
    registry_unavailable: bool,
}

fn row(state: &AppState, build: TesseraBuild) -> TesseraRow {
    let settings = state.settings.lock().unwrap();
    let game = state.game();
    let own = settings.library_urls.contains(&build.manifest);
    let installed = build.game == game.id
        && settings.manifest_url(game).as_deref() == Some(build.manifest.as_str())
        && settings.build_instance(&game.id).is_some_and(|e| Instance::new(&e.dir).is_installed());
    TesseraRow { build, own, installed }
}

#[tauri::command]
pub async fn library_tessera(app: AppHandle) -> CmdResult<TesseraView> {
    let own = app.state::<AppState>().settings.lock().unwrap().library_urls.clone();
    let library = tauri::async_runtime::spawn_blocking(move || library::tessera_library(&Downloader::new(), &own)).await.map_err(err)?;
    if let Some(e) = &library.registry_error {
        log::warn!("library registry: {e}");
    }
    for f in library.failed.iter().filter(|f| f.verified) {
        log::warn!("library build {}: {}", f.manifest, f.error);
    }
    let state = app.state::<AppState>();
    let game = state.game().id.clone();
    Ok(TesseraView {
        registry_unavailable: library.registry_error.is_some(),
        builds: library.builds.into_iter().filter(|b| b.game == game).map(|b| row(&state, b)).collect(),
        failed: library.failed.into_iter().filter(|f| !f.verified).collect(),
    })
}

#[tauri::command]
pub async fn library_preview(app: AppHandle, input: String) -> CmdResult<TesseraRow> {
    let url = library::manifest_url(&input).map_err(err)?;
    let build = tauri::async_runtime::spawn_blocking(move || {
        let dl = Downloader::new();
        let verified = library::verified(&dl).unwrap_or_default().contains(&url);
        library::tessera_build(&dl, &url, verified)
    })
    .await
    .map_err(err)?
    .map_err(|e| format!("Не удалось прочитать сборку: {e}"))?;
    Ok(row(&app.state::<AppState>(), build))
}

#[tauri::command]
pub fn library_add(state: State<'_, AppState>, manifest: String) -> CmdResult<()> {
    let url = library::manifest_url(&manifest).map_err(err)?;
    let mut settings = state.settings.lock().unwrap();
    if !settings.library_urls.contains(&url) {
        settings.library_urls.push(url);
        settings.save(&state.settings_path).map_err(err)?;
    }
    Ok(())
}

#[tauri::command]
pub fn library_remove(state: State<'_, AppState>, manifest: String) -> CmdResult<()> {
    let mut settings = state.settings.lock().unwrap();
    settings.library_urls.retain(|u| *u != manifest);
    settings.save(&state.settings_path).map_err(err)
}

#[tauri::command]
pub async fn library_install(app: AppHandle, manifest: String, dir: Option<PathBuf>) -> CmdResult<()> {
    let url = library::manifest_url(&manifest).map_err(err)?;
    let fetch = url.clone();
    let build = tauri::async_runtime::spawn_blocking(move || library::tessera_build(&Downloader::new(), &fetch, false))
        .await
        .map_err(err)?
        .map_err(|e| format!("Не удалось прочитать сборку: {e}"))?;
    let state = app.state::<AppState>();
    let game = state.game();
    if build.game != game.id {
        return Err(format!("«{}» — сборка для другой игры: выберите её игру и установите оттуда", build.card.name));
    }
    {
        let settings = state.settings.lock().unwrap();
        let other = settings.manifest_url(game).as_deref() != Some(url.as_str());
        if let Some(entry) = settings.build_instance(&game.id).filter(|e| other && Instance::new(&e.dir).is_installed()) {
            return Err(format!("У {} уже установлена сборка «{}»: пока у игры может быть только одна сборка", game.name, entry.name));
        }
    }
    crate::commands::add_build_instance(&app, dir, build.card.name.clone())?;
    let mut settings = state.settings.lock().unwrap();
    if let Some(entry) = settings.instances.iter_mut().find(|i| i.build && i.game == game.id) {
        entry.name = build.card.name;
    }
    settings.use_modpack(game, &url);
    settings.save(&state.settings_path).map_err(err)?;
    *state.manifest.lock().unwrap() = None;
    log::info!("library build {url} is the modpack of {}", game.id);
    Ok(())
}

pub fn receive_link(app: &AppHandle, link: &str) {
    log::info!("tessera link received");
    *PENDING_LINK.lock().unwrap() = Some(link.to_owned());
    let _ = app.emit("library-link", ());
}

#[tauri::command]
pub fn library_take_link() -> Option<String> {
    PENDING_LINK.lock().unwrap().take()
}

pub fn link_arg(args: &[String]) -> Option<&String> {
    let prefix = format!("{}://", library::LINK_SCHEME);
    args.iter().skip(1).find(|a| a.to_ascii_lowercase().starts_with(&prefix))
}
