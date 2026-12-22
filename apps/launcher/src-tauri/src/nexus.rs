//! Nexus Mods in the launcher: the player's account, version tracking of
//! mods from Nexus, downloads from nxm links (the launcher can take over
//! "Mod Manager Download" from MO2 or Vortex), and installs of archives from
//! MO2's downloads or the player's disk.
//!
//! Jobs run one at a time in a queue: Nexus serves free accounts one file at
//! a time anyway, and installs must not overlap in `modlist.txt`.
//!
//! What MO2 would ask, a job asks too and parks, the queue moving on: a
//! FOMOD installer (`Choosing`; the wizard asks `nexus_fomod_eval` for every
//! click, the rules live in `lyno_core::fomod`), an archive no rule
//! recognizes (`ChoosingRoot`), or MO2 / the game running (`WaitingMo2`: MO2
//! rewrites `modlist.txt` on exit, so the install waits for it to close and
//! then runs by itself). The answer puts the job back in the queue.

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use lyno_core::archive::Root;
use lyno_core::download::Downloader;
use lyno_core::fomod::{Evaluated, Outline, Selection};
use lyno_core::games::{Catalog, Game};
use lyno_core::meta::ModMeta;
use lyno_core::mod_cards::{image_mime, ModCard};
use lyno_core::mo2::Instance;
use lyno_core::mod_install::{self, BuildMod, Context, Download, DownloadItem, Fomod, Outcome, Progress, Target};
use lyno_core::library::LibraryPage;
use lyno_core::nexus::{CatalogFacets, CatalogMod, CatalogPage, CatalogQuery, CollectionQuery, FileInfo, NexusApi, RateLimit, Requirement, User};
use lyno_core::nexus_sso;
use lyno_core::nxm::{self, HandlerStatus, NxmLink};
use lyno_core::tracking::{self, Cache, Need, Status, Tracked};
use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, State as TauriState};

use crate::browser::PopupTracker;
use crate::commands::{err, in_coop, installed_manifest, profile, running_processes, snapshot, CmdResult};
use crate::secrets::{self, Secret};
use crate::settings::AutoInstallMode;
use crate::AppState;

/// Slug of the launcher's application registered with Nexus, for SSO. Set at
/// build time (`LYNO_NEXUS_APP`) once Nexus approves the application; until
/// then players log in with a personal API key.
const SSO_APP: Option<&str> = option_env!("LYNO_NEXUS_APP");

/// How often parked installs look whether MO2 and the game are closed.
const MO2_POLL: Duration = Duration::from_secs(2);

#[derive(Default)]
struct WebDownloadQueue {
    items: Vec<WebDownloadItem>,
}

impl WebDownloadQueue {
    fn enqueue(&mut self, incoming: Vec<WebDownloadItem>) -> Option<WebDownloadItem> {
        let was_empty = self.items.is_empty();
        for item in incoming {
            let exists = self.items.iter().any(|x| x.mod_id == item.mod_id && x.file_id == item.file_id && x.game.eq_ignore_ascii_case(&item.game));
            if !exists {
                self.items.push(item);
            }
        }
        if was_empty { self.items.first().cloned() } else { None }
    }

    fn take(&mut self, mod_id: u64, file_id: u64) -> (bool, Option<WebDownloadItem>) {
        let pos = self
            .items
            .iter()
            .position(|x| x.mod_id == mod_id && x.file_id == Some(file_id))
            .or_else(|| self.items.iter().position(|x| x.mod_id == mod_id && x.file_id.is_none()))
            .or((!self.items.is_empty()).then_some(0));
        let install = pos.is_some_and(|p| {
            let item = self.items.remove(p);
            item.install && item.mod_id == mod_id
        });
        (install, self.items.first().cloned())
    }

    fn clear(&mut self) {
        self.items.clear();
    }
}

#[derive(Default)]
pub struct NexusState {
    /// The account behind the saved key, once validated in this session.
    account: Mutex<Option<User>>,
    check: Mutex<Option<Arc<AtomicBool>>>,
    sso: Mutex<Option<Arc<AtomicBool>>>,
    jobs: Mutex<Vec<Job>>,
    worker: AtomicBool,
    /// A thread waits for MO2 to close for `WaitingMo2` jobs.
    watcher: AtomicBool,
    next_id: AtomicU64,
    rate_limit: Mutex<Option<RateLimit>>,
    /// Archives of parked jobs, by job id.
    parked: Mutex<HashMap<u64, Arc<Parked>>>,
    web_queue: Mutex<WebDownloadQueue>,
    popup: PopupTracker,
    translations: Mutex<HashMap<(String, String), String>>,
}

/// An archive waiting for the player or for MO2 to close.
struct Parked {
    archive: PathBuf,
    download: Download,
    target: Target,
    fomod: Option<Fomod>,
}

/// Stores the latest allowance and tells the footer.
fn record_limit(app: &AppHandle, limit: RateLimit) {
    if limit == RateLimit::default() {
        return;
    }
    *app.state::<AppState>().nexus.rate_limit.lock().unwrap() = Some(limit);
    let _ = app.emit("nexus-limits", limit);
}

/// Requests left on the account, from the last answer of Nexus in this session.
#[tauri::command]
pub fn nexus_limits(state: TauriState<'_, AppState>) -> Option<RateLimit> {
    *state.nexus.rate_limit.lock().unwrap()
}

fn now() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_secs())
}

fn api() -> CmdResult<NexusApi> {
    secrets::get(Secret::NexusKey).map(|k| NexusApi::new(&k)).ok_or_else(|| "Войдите в Nexus Mods на вкладке «Nexus»".into())
}

/// Nexus refusals in the player's words.
fn nexus_error(e: &lyno_core::Error) -> String {
    match e {
        lyno_core::Error::Nexus { status: 401, .. } => "Ключ Nexus больше не действует: войдите заново на вкладке «Nexus»".into(),
        lyno_core::Error::Nexus { status: 403, message } => format!(
            "Nexus не дал скачать файл{}. Без Premium скачивание идёт только по кнопке «Mod Manager Download» на сайте.",
            if message.is_empty() { String::new() } else { format!(" ({message})") }
        ),
        lyno_core::Error::Nexus { status: 410, .. } => {
            "Ссылка на скачивание устарела: нажмите «Mod Manager Download» на сайте ещё раз".into()
        }
        lyno_core::Error::Nexus { status: 429, .. } => {
            "Исчерпан лимит запросов к Nexus API. Попробуйте через час.".into()
        }
        lyno_core::Error::Nexus { status, message } => format!("Nexus ответил ошибкой {status}: {message}"),
        lyno_core::Error::Download(m) => format!("Не удалось связаться с Nexus: {m}"),
        e => e.to_string(),
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NexusStatus {
    key_saved: bool,
    account: Option<User>,
    /// The saved key could not be checked (offline) or no longer works.
    account_error: Option<String>,
    /// "Log in with Nexus" works: the launcher has an application slug.
    sso: bool,
    handler: HandlerStatus,
}

fn handler() -> HandlerStatus {
    std::env::current_exe().map(|exe| nxm::handler_status(&exe)).unwrap_or_default()
}

/// The account behind the saved key; validates it once per session.
#[tauri::command]
pub async fn nexus_status(app: AppHandle) -> CmdResult<NexusStatus> {
    let state = app.state::<AppState>();
    let key = secrets::get(Secret::NexusKey);
    let mut account = state.nexus.account.lock().unwrap().clone();
    let mut account_error = None;
    if let (Some(key), None) = (&key, &account) {
        let key = key.clone();
        let checked = tauri::async_runtime::spawn_blocking(move || {
            let api = NexusApi::new(&key);
            (api.validate(), api.rate_limit())
        })
        .await
        .map_err(err)?;
        record_limit(&app, checked.1);
        match checked.0 {
            Ok(user) => {
                *state.nexus.account.lock().unwrap() = Some(user.clone());
                account = Some(user);
            }
            Err(e) => {
                log::warn!("nexus key: {e}");
                account_error = Some(nexus_error(&e));
            }
        }
    }
    Ok(NexusStatus { key_saved: key.is_some(), account, account_error, sso: SSO_APP.is_some(), handler: handler() })
}

/// Checks a personal API key and saves it in Credential Manager.
#[tauri::command]
pub async fn nexus_set_key(app: AppHandle, key: String) -> CmdResult<NexusStatus> {
    let key = key.trim().to_owned();
    if key.is_empty() {
        return Err("Вставьте ключ API".into());
    }
    let check = key.clone();
    let user = tauri::async_runtime::spawn_blocking(move || NexusApi::new(&check).validate())
        .await
        .map_err(err)?
        .map_err(|e| match e {
            lyno_core::Error::Nexus { status: 401, .. } => "Nexus не принял ключ: проверьте, что он скопирован целиком".into(),
            e => nexus_error(&e),
        })?;
    secrets::set(Secret::NexusKey, &key).map_err(|e| format!("Не удалось сохранить в диспетчер учётных данных Windows: {e}"))?;
    log::info!("nexus: logged in as {} (premium {})", user.name, user.premium);
    *app.state::<AppState>().nexus.account.lock().unwrap() = Some(user);
    nexus_status(app).await
}

#[tauri::command]
pub fn nexus_logout(state: TauriState<'_, AppState>) -> CmdResult<()> {
    *state.nexus.account.lock().unwrap() = None;
    secrets::delete(Secret::NexusKey)
}

/// "Log in with Nexus": opens the approval page in the browser and waits for
/// the key. `nexus_sso_cancel` stops waiting.
#[tauri::command]
pub async fn nexus_sso_login(app: AppHandle) -> CmdResult<NexusStatus> {
    let slug = SSO_APP.ok_or("Вход через Nexus пока недоступен: вставьте ключ API")?;
    let cancel = Arc::new(AtomicBool::new(false));
    *app.state::<AppState>().nexus.sso.lock().unwrap() = Some(cancel.clone());
    let result = tauri::async_runtime::spawn_blocking(move || {
        let open = |url: &str| {
            tauri_plugin_opener::open_url(url, None::<&str>).map_err(|e| lyno_core::Error::Download(e.to_string()))
        };
        nexus_sso::login(nexus_sso::SSO_URL, slug, &open, &|| cancel.load(Ordering::Relaxed), nexus_sso::LOGIN_TIMEOUT)
    })
    .await
    .map_err(err)?;
    *app.state::<AppState>().nexus.sso.lock().unwrap() = None;
    match result {
        Ok(key) => nexus_set_key(app, key).await,
        Err(lyno_core::Error::Cancelled) => nexus_status(app).await,
        Err(e) => {
            log::warn!("nexus sso: {e}");
            Err(format!("Не удалось войти через Nexus: {e}"))
        }
    }
}

#[tauri::command]
pub fn nexus_sso_cancel(state: TauriState<'_, AppState>) {
    if let Some(flag) = state.nexus.sso.lock().unwrap().as_ref() {
        flag.store(true, Ordering::Relaxed);
    }
}

/// Makes the launcher the program that opens nxm links.
#[tauri::command]
pub fn nxm_register() -> CmdResult<HandlerStatus> {
    let exe = std::env::current_exe().map_err(err)?;
    nxm::register(&exe).map_err(|e| format!("Не удалось зарегистрировать обработчик ссылок nxm://: {e}"))?;
    log::info!("nxm links now open {}", exe.display());
    Ok(handler())
}

/// Gives nxm links back to the previous handler (MO2, Vortex).
#[tauri::command]
pub fn nxm_unregister() -> CmdResult<HandlerStatus> {
    nxm::unregister().map_err(|e| format!("Не удалось вернуть ссылки nxm:// прежней программе: {e}"))?;
    log::info!("nxm links handed back");
    Ok(handler())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ModUpdateRow {
    folder: String,
    game: String,
    mod_id: u64,
    version: Option<String>,
    personal: bool,
    /// Installed by the build: a player gets its updates with the build.
    managed: bool,
    /// The launcher may update it from Nexus: the player's own mod, or any in author mode.
    can_update: bool,
    status: Status,
    /// Files tab, scrolled to the new file when known.
    page_url: String,
    /// Requirements on its Nexus page the list doesn't meet; empty for a disabled mod.
    needs: Vec<Need>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdatesView {
    mods: Vec<ModUpdateRow>,
    /// Mods without a Nexus page in `meta.ini`.
    untracked: Vec<String>,
    /// Unix seconds of the oldest check; `None` when some mod was never checked.
    checked_at: Option<u64>,
    rate_limit: Option<RateLimit>,
}

fn view(state: &AppState, tracked: Vec<Tracked>, untracked: Vec<String>, cache: &Cache) -> UpdatesView {
    let author = state.settings.lock().unwrap().author_mode;
    let index = tracking::TrackingIndex::new(&tracked);
    let mods = tracked
        .iter()
        .map(|t| {
            let status = tracking::status(t, cache.get(&t.game, t.mod_id));
            let needs = match cache.requirements(&t.game, t.mod_id) {
                Some(r) if t.enabled => index.needs(&t.game, t.mod_id, r),
                _ => Vec::new(),
            };
            ModUpdateRow {
                needs,
                folder: t.folder.clone(),
                game: t.game.clone(),
                mod_id: t.mod_id,
                version: t.version.clone(),
                personal: t.personal,
                managed: t.managed,
                can_update: t.personal || author,
                page_url: nxm::file_page(&t.game, t.mod_id),
                status,
            }
        })
        .collect();
    UpdatesView {
        checked_at: cache.oldest(&tracked),
        mods,
        untracked,
        rate_limit: *state.nexus.rate_limit.lock().unwrap(),
    }
}

fn instance(state: &AppState) -> CmdResult<(Instance, String)> {
    let inst = Instance::new(&state.settings.lock().unwrap().instance_dir);
    let profile = profile(&inst);
    if !inst.modlist_path(&profile).is_file() {
        return Err("Mod Organizer 2 не установлен".into());
    }
    Ok((inst, profile))
}

fn cached_tracked_mods(inst: &Instance, game: &Game, profile: &str) -> lyno_core::Result<(Vec<Tracked>, Vec<String>)> {
    let disk = crate::cache::disk();
    let list = disk.modlist(&inst.modlist_path(profile))?;
    let metas = disk.scan_mods(inst)?;
    let st = disk.state(inst)?;
    Ok(tracking::tracked_mods_from(&list, &metas, &st, game))
}

#[tauri::command]
pub async fn nexus_updates(app: AppHandle) -> CmdResult<UpdatesView> {
    let state = app.state::<AppState>();
    let (inst, profile) = instance(&state)?;
    let game = state.game();
    let (tracked, untracked, nexus_cache) = tauri::async_runtime::spawn_blocking(move || -> CmdResult<_> {
        let (tracked, untracked) = cached_tracked_mods(&inst, game, &profile).map_err(err)?;
        let nexus_cache = crate::cache::disk().nexus_cache(&inst);
        Ok((tracked, untracked, nexus_cache))
    })
    .await
    .map_err(err)??;
    Ok(view(&state, tracked, untracked, &nexus_cache))
}

#[derive(Clone, Serialize)]
struct CheckProgress {
    done: usize,
    total: usize,
}

/// Asks Nexus about mods whose files changed since the last check (`force`:
/// about every mod). Progress arrives as `nexus-check` events; `None` when cancelled.
#[tauri::command]
pub async fn nexus_check(app: AppHandle, force: bool) -> CmdResult<Option<UpdatesView>> {
    let state = app.state::<AppState>();
    let api = api()?;
    let (inst, profile) = instance(&state)?;
    let cancel = Arc::new(AtomicBool::new(false));
    {
        let mut slot = state.nexus.check.lock().unwrap();
        if slot.is_some() {
            return Err("Проверка уже идёт".into());
        }
        *slot = Some(cancel.clone());
    }
    let handle = app.clone();
    let game = app.state::<AppState>().game();
    let result = tauri::async_runtime::spawn_blocking(move || {
        let (tracked, untracked) = tracking::tracked_mods(&inst, game, &profile)?;
        let mut cache = Cache::load(&Cache::path(&inst));
        let result = tracking::check(&api, &mut cache, &tracked, now(), force, &|| cancel.load(Ordering::Relaxed), &mut |done, total| {
            let _ = handle.emit("nexus-check", CheckProgress { done, total });
        });
        let limit = api.rate_limit();
        result.map(|()| (tracked, untracked, cache, limit))
    })
    .await
    .map_err(err)?;
    *state.nexus.check.lock().unwrap() = None;
    match result {
        Ok((tracked, untracked, cache, limit)) => {
            record_limit(&app, limit);
            let view = view(&state, tracked, untracked, &cache);
            let updates = view.mods.iter().filter(|m| matches!(m.status, Status::Update { .. })).count();
            log::info!("nexus check: {} mod(s), {updates} update(s), rate limit {limit:?}", view.mods.len());
            Ok(Some(view))
        }
        Err(lyno_core::Error::Cancelled) => Ok(None),
        Err(e) => {
            log::warn!("nexus check: {e}");
            Err(nexus_error(&e))
        }
    }
}

#[tauri::command]
pub fn nexus_check_cancel(state: TauriState<'_, AppState>) {
    if let Some(flag) = state.nexus.check.lock().unwrap().as_ref() {
        flag.store(true, Ordering::Relaxed);
    }
}

#[derive(Clone, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum JobState {
    Queued,
    Downloading { done: u64, total: u64 },
    #[serde(rename_all = "camelCase")]
    Retry { attempt: u32, delay_secs: u64, error: String },
    /// Waiting for a build update or an integrity check to finish.
    Waiting,
    /// MO2 or the game is running: the install follows once they close.
    WaitingMo2,
    Installing,
    /// A FOMOD installer waits for the player's choice.
    Choosing,
    /// No rule recognizes the archive: the player picks the mod's folder.
    ChoosingRoot,
    Done { outcome: Outcome },
    Failed { error: String },
    Cancelled,
}

impl JobState {
    fn is_final(&self) -> bool {
        matches!(self, JobState::Done { .. } | JobState::Failed { .. } | JobState::Cancelled)
    }

    /// Parked: nothing runs, the job waits for the player or for MO2.
    fn is_parked(&self) -> bool {
        matches!(self, JobState::WaitingMo2 | JobState::Choosing | JobState::ChoosingRoot)
    }
}

/// What a queued job does when the worker takes it.
#[derive(Clone)]
enum Work {
    /// Download the file of an nxm link into MO2's downloads.
    Fetch { link: NxmLink, install: bool },
    /// Install an archive from MO2's downloads or the player's disk.
    Install { archive: PathBuf, after: Option<String>, dest: Dest },
    /// Install the parked archive as it is (it waited for MO2 to close).
    Resume,
    /// Install the parked FOMOD archive with this choice.
    Fomod(Selection),
    /// Install this folder of the parked archive as the mod.
    Root(String),
}

/// Which folder an archive install goes to.
#[derive(Clone)]
enum Dest {
    /// The archive's own: the mod it is another version of, else a new one.
    Own,
    /// Over this mod folder (a reinstall), whatever the archive's own target.
    Folder(String),
    /// A new mod of this name, next to the one it would replace (another variant of the page).
    Named(String),
}

#[derive(Clone, Copy, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Source {
    Nexus,
    /// An archive from MO2's downloads or the player's disk.
    File,
}

/// One file to download and install, as the UI shows it.
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Job {
    id: u64,
    source: Source,
    game: String,
    mod_id: u64,
    file_id: u64,
    /// Mod page title once known; the archive's name for a file.
    title: Option<String>,
    file_title: Option<String>,
    version: Option<String>,
    /// The installed mod folder this file replaces.
    replaces: Option<String>,
    /// Once done: requirements on the mod's page the list doesn't meet.
    needs: Vec<Need>,
    state: JobState,
    #[serde(skip)]
    work: Option<Work>,
    #[serde(skip)]
    cancel: Arc<AtomicBool>,
}

impl Job {
    fn new(id: u64, source: Source, work: Option<Work>, state: JobState) -> Self {
        Job {
            id,
            source,
            game: String::new(),
            mod_id: 0,
            file_id: 0,
            title: None,
            file_title: None,
            version: None,
            replaces: None,
            needs: Vec::new(),
            state,
            work,
            cancel: Arc::new(AtomicBool::new(false)),
        }
    }

    fn describe(&mut self, dl: &Download) {
        self.game = dl.game.clone();
        self.mod_id = dl.mod_id;
        self.file_id = dl.file_id;
        self.title = Some(dl.mod_name.clone()).filter(|t| !t.is_empty()).or_else(|| Some(dl.file_name.clone()));
        self.file_title = Some(dl.file_title.clone()).filter(|t| !t.is_empty());
        self.version = dl.version.clone();
    }
}

fn update_job(app: &AppHandle, id: u64, f: impl FnOnce(&mut Job)) {
    let state = app.state::<AppState>();
    let snapshot = {
        let mut jobs = state.nexus.jobs.lock().unwrap();
        let Some(job) = jobs.iter_mut().find(|j| j.id == id) else { return };
        f(job);
        job.clone()
    };
    let _ = app.emit("nexus-job", snapshot);
}

fn push_job(app: &AppHandle, f: impl FnOnce(u64) -> Job) -> u64 {
    let state = app.state::<AppState>();
    let id = state.nexus.next_id.fetch_add(1, Ordering::Relaxed) + 1;
    let job = f(id);
    let queued = matches!(job.state, JobState::Queued);
    state.nexus.jobs.lock().unwrap().push(job.clone());
    let _ = app.emit("nexus-job", job);
    if queued {
        start_worker(app);
    }
    id
}

fn enqueue(app: &AppHandle, link: NxmLink, install: bool) -> u64 {
    push_job(app, |id| {
        let mut job = Job::new(id, Source::Nexus, None, JobState::Queued);
        (job.game, job.mod_id, job.file_id) = (link.game.clone(), link.mod_id, link.file_id);
        job.work = Some(Work::Fetch { link, install });
        job
    })
}

fn start_worker(app: &AppHandle) {
    if !app.state::<AppState>().nexus.worker.swap(true, Ordering::SeqCst) {
        let app = app.clone();
        std::thread::spawn(move || work(&app));
    }
}

/// Puts `WaitingMo2` jobs back in the queue once MO2 and the game are closed.
fn start_watcher(app: &AppHandle) {
    if app.state::<AppState>().nexus.watcher.swap(true, Ordering::SeqCst) {
        return;
    }
    let app = app.clone();
    std::thread::spawn(move || {
        let state = app.state::<AppState>();
        loop {
            std::thread::sleep(MO2_POLL);
            let waiting: Vec<u64> =
                state.nexus.jobs.lock().unwrap().iter().filter(|j| matches!(j.state, JobState::WaitingMo2)).map(|j| j.id).collect();
            if waiting.is_empty() {
                state.nexus.watcher.store(false, Ordering::SeqCst);
                // A job parked between the look and the flag would wait forever.
                let again = state.nexus.jobs.lock().unwrap().iter().any(|j| matches!(j.state, JobState::WaitingMo2));
                if again && !state.nexus.watcher.swap(true, Ordering::SeqCst) {
                    continue;
                }
                return;
            }
            if running_processes(&app.state::<AppState>()) == (false, false) {
                log::info!("MO2 and the game are closed: {} waiting install(s) resume", waiting.len());
                for id in waiting {
                    update_job(&app, id, |j| j.state = JobState::Queued);
                }
                start_worker(&app);
            }
        }
    });
}

/// An nxm link from the command line: the launcher was started for it, or a
/// second launcher passed it on (see `tauri_plugin_single_instance`).
pub fn receive(app: &AppHandle, url: &str) {
    log::info!("nxm link received: {}", url.split('?').next().unwrap_or(url));
    let _ = app.emit("nexus-link", ());
    match NxmLink::parse(url) {
        Ok(link) => {
            let state = app.state::<AppState>();
            match other_game(&state.games, state.game(), &link.game) {
                None => {
                    let install = advance_popup_queue(app, link.mod_id, link.file_id);
                    enqueue(app, link, install);
                }
                Some(error) => {
                    let id = push_job(app, |id| Job::new(id, Source::Nexus, None, JobState::Failed { error }));
                    log::warn!("nxm job {id} for {} rejected: {} is shown", link.game, state.game().id);
                }
            }
        }
        Err(e) => {
            log::warn!("{e}");
            let error = if NxmLink::is_collection(url) {
                "Коллекции Nexus лаунчер не устанавливает: установите их через Vortex или MO2".to_owned()
            } else {
                format!("Непонятная ссылка: {url}")
            };
            let id = push_job(app, |id| Job::new(id, Source::Nexus, None, JobState::Failed { error }));
            log::warn!("nxm job {id} rejected");
        }
    }
}

/// A link for another game than the one shown would install into the wrong MO2.
fn other_game(games: &Catalog, active: &Game, domain: &str) -> Option<String> {
    if domain.eq_ignore_ascii_case(&active.nexus) {
        return None;
    }
    Some(match games.games.iter().find(|g| g.nexus.eq_ignore_ascii_case(domain)) {
        Some(g) => format!("Это мод для {}, а в лаунчере открыта {}: переключитесь на {} и скачайте его ещё раз", g.name, active.name, g.name),
        None => format!("Это мод для игры «{domain}», которой лаунчер не знает"),
    })
}

/// Where a job is after a run.
enum Next {
    Done(Outcome),
    Parked(JobState),
}

/// Runs queued jobs until none is left.
fn work(app: &AppHandle) {
    let state = app.state::<AppState>();
    loop {
        let next = {
            let jobs = state.nexus.jobs.lock().unwrap();
            jobs.iter().find(|j| matches!(j.state, JobState::Queued)).cloned()
        };
        let Some(job) = next else {
            state.nexus.worker.store(false, Ordering::SeqCst);
            // A job queued between the look and the flag would wait forever.
            let queued = state.nexus.jobs.lock().unwrap().iter().any(|j| matches!(j.state, JobState::Queued));
            if queued && !state.nexus.worker.swap(true, Ordering::SeqCst) {
                continue;
            }
            return;
        };
        let new_state = match run_job(app, &job) {
            Ok(Ok(Next::Parked(parked))) => parked,
            Ok(Ok(Next::Done(outcome))) => {
                log::info!("job {} ({:?}): {outcome:?}", job.id, job.title);
                let needs = job_needs(app, job.id);
                update_job(app, job.id, |j| j.needs = needs);
                let _ = app.emit("nexus-changed", ());
                JobState::Done { outcome }
            }
            Ok(Err(BuildMod(folder))) => JobState::Failed { error: build_mod_error(&folder) },
            Err(lyno_core::Error::Cancelled) => JobState::Cancelled,
            Err(e) => {
                log::error!("job {} ({:?}): {e}", job.id, job.title);
                // An install may stop after it changed the list or the state: the UI reads them again.
                let _ = app.emit("nexus-changed", ());
                JobState::Failed { error: job_error(&e) }
            }
        };
        if !new_state.is_parked() {
            state.nexus.parked.lock().unwrap().remove(&job.id);
        }
        if matches!(new_state, JobState::WaitingMo2) {
            start_watcher(app);
        }
        update_job(app, job.id, |j| j.state = new_state);
    }
}

/// What the mod a job brought needs that the list doesn't have: asked right
/// away, the player is about to install or start it. Recorded in the cache, so
/// the mod list shows it too.
fn job_needs(app: &AppHandle, id: u64) -> Vec<Need> {
    let state = app.state::<AppState>();
    let Some((game, mod_id)) = state.nexus.jobs.lock().unwrap().iter().find(|j| j.id == id).map(|j| (j.game.clone(), j.mod_id)) else {
        return Vec::new();
    };
    if mod_id == 0 {
        return Vec::new();
    }
    let inst = Instance::new(&state.settings.lock().unwrap().instance_dir);
    let ask = || -> lyno_core::Result<Vec<Need>> {
        let api = NexusApi::new(&secrets::get(Secret::NexusKey).unwrap_or_default());
        let reqs = api.requirements(&game, &[mod_id])?.remove(&mod_id).unwrap_or_default();
        let mut cache = Cache::load(&Cache::path(&inst));
        cache.record_requirements(&game, mod_id, reqs.clone());
        cache.save()?;
        let (tracked, _) = cached_tracked_mods(&inst, app.state::<AppState>().game(), &profile(&inst))?;
        Ok(tracking::needs(&game, mod_id, &reqs, &tracked))
    };
    ask().unwrap_or_else(|e| {
        log::warn!("requirements of {game}/{mod_id}: {e}");
        Vec::new()
    })
}

fn build_mod_error(folder: &str) -> String {
    format!("«{folder}» — основа сборки: от него зависят другие моды, поэтому его версию задаёт сборка")
}

fn job_error(e: &lyno_core::Error) -> String {
    match e {
        lyno_core::Error::Fomod(m) => format!("Не удалось установить: {m}"),
        lyno_core::Error::Parse { message, .. } => format!("Не удалось прочитать архив: {message}"),
        e => nexus_error(e),
    }
}

fn auto_install_target(mode: AutoInstallMode, coop: bool, target: Target) -> Option<Target> {
    if coop {
        return None;
    }
    match (mode, target) {
        (AutoInstallMode::Off, _) => None,
        (AutoInstallMode::NewOnly, t @ Target::New { .. }) => Some(t),
        (AutoInstallMode::NewOnly, _) => None,
        (AutoInstallMode::ReplaceUpdates, t @ (Target::New { .. } | Target::Replace(_))) => Some(t),
        (AutoInstallMode::ReplaceUpdates, Target::Own { .. }) => None,
    }
}

pub(crate) fn busy(state: &AppState) -> bool {
    state.update.lock().unwrap().is_some() || state.verify.lock().unwrap().is_some() || state.author_job.lock().unwrap().is_some()
}

fn run_job(app: &AppHandle, job: &Job) -> lyno_core::Result<Result<Next, BuildMod>> {
    let state = app.state::<AppState>();
    let work = job.work.clone().ok_or(lyno_core::Error::Cancelled)?;
    let settings = state.settings.lock().unwrap().clone();
    let inst = Instance::new(&settings.instance_dir);
    if !inst.is_installed() {
        return Err(lyno_core::Error::Manifest("Сначала установите Mod Organizer 2".into()));
    }
    let cancel = job.cancel.clone();
    let cancelled = || cancel.load(Ordering::Relaxed);
    // Installs write into the instance an update or a check is reading.
    if busy(&state) {
        update_job(app, job.id, |j| j.state = JobState::Waiting);
        while busy(&state) {
            if cancelled() {
                return Err(lyno_core::Error::Cancelled);
            }
            std::thread::sleep(Duration::from_millis(500));
        }
    }
    let (game, mo2) = running_processes(&app.state::<AppState>());
    let mo2_running = game || mo2;
    let profile = profile(&inst);
    let id = job.id;

    let parked = || app.state::<AppState>().nexus.parked.lock().unwrap().get(&id).cloned().ok_or(lyno_core::Error::Cancelled);
    let outcome = match work {
        Work::Fetch { link, install } => {
            let key = secrets::get(Secret::NexusKey).ok_or_else(|| lyno_core::Error::Nexus { status: 401, message: String::new() })?;
            let api = NexusApi::new(&key);
            let installed = installed_manifest(&inst);
            let game = app.state::<AppState>().game();
            let ctx = Context { inst: &inst, game, profile: &profile, author: settings.author_mode, manifest: installed.as_ref(), now: now() };
            let mut last_emit = std::time::Instant::now() - Duration::from_secs(1);
            let result = mod_install::fetch(&api, &Downloader::new(), &ctx, &link, &cancelled, &mut |p| match p {
                Progress::Resolved { mod_name, file_title, version, size, replaces } => update_job(app, id, |j| {
                    j.title = Some(mod_name);
                    j.file_title = Some(file_title);
                    j.version = version;
                    j.replaces = replaces;
                    j.state = JobState::Downloading { done: 0, total: size };
                }),
                Progress::Bytes { done, total } => {
                    if last_emit.elapsed() >= Duration::from_millis(150) || done == total {
                        last_emit = std::time::Instant::now();
                        update_job(app, id, |j| j.state = JobState::Downloading { done, total });
                    }
                }
                Progress::Retry { attempt, delay_secs, error } => {
                    log::warn!("job {id}: {error}; attempt {attempt} in {delay_secs} s");
                    update_job(app, id, |j| j.state = JobState::Retry { attempt, delay_secs, error })
                }
            });
            record_limit(app, api.rate_limit());
            match result? {
                Ok((download, outcome)) => {
                    let mode = if install { AutoInstallMode::ReplaceUpdates } else { settings.auto_install() };
                    if mode != AutoInstallMode::Off {
                        let archive = inst.downloads_dir().join(mod_install::folder_name(&download.file_name));
                        let target = match mod_install::target_for(&inst, game, &profile, &download, settings.author_mode, installed.as_ref(), None)? {
                            Ok(t) => auto_install_target(mode, in_coop(&inst), t),
                            Err(build_mod) => return Ok(Err(build_mod)),
                        };
                        if let Some(target) = target {
                            if let Target::Replace(folder) = &target {
                                update_job(app, id, |j| j.replaces = Some(folder.clone()));
                            }
                            let (game_now, mo2_now) = running_processes(&app.state::<AppState>());
                            if game_now || mo2_now {
                                let parked = Parked { archive, download, target, fomod: None };
                                app.state::<AppState>().nexus.parked.lock().unwrap().insert(id, Arc::new(parked));
                                update_job(app, id, |j| j.work = Some(Work::Resume));
                                return Ok(Ok(Next::Parked(JobState::WaitingMo2)));
                            }
                            update_job(app, id, |j| j.state = JobState::Installing);
                            snapshot(&inst, &profile, &install_label(&download), true);
                            let (outcome, fomod) = mod_install::install_with_fomod(&inst, game, &profile, &archive, &download, &target)?;
                            return Ok(Ok(park(app, id, &inst, download, outcome, fomod)));
                        }
                    }
                    return Ok(Ok(Next::Done(outcome)));
                }
                Err(build_mod) => return Ok(Err(build_mod)),
            }
        }
        Work::Install { archive, after, dest } => {
            let download = mod_install::download_for(app.state::<AppState>().game(), &archive);
            update_job(app, id, |j| j.describe(&download));
            let target = match dest {
                Dest::Folder(folder) => Target::Replace(folder),
                Dest::Named(name) => Target::New { personal: !settings.author_mode, after, name: Some(name) },
                Dest::Own => match mod_install::target_for(&inst, app.state::<AppState>().game(), &profile, &download, settings.author_mode, installed_manifest(&inst).as_ref(), after)? {
                    Ok(t) => t,
                    Err(build_mod) => return Ok(Err(build_mod)),
                },
            };
            if let Target::Replace(folder) = &target {
                update_job(app, id, |j| j.replaces = Some(folder.clone()));
            }
            if mo2_running {
                let parked = Parked { archive, download, target, fomod: None };
                app.state::<AppState>().nexus.parked.lock().unwrap().insert(id, Arc::new(parked));
                update_job(app, id, |j| j.work = Some(Work::Resume));
                return Ok(Ok(Next::Parked(JobState::WaitingMo2)));
            }
            update_job(app, id, |j| j.state = JobState::Installing);
            snapshot(&inst, &profile, &install_label(&download), true);
            let (outcome, fomod) = mod_install::install_with_fomod(&inst, app.state::<AppState>().game(), &profile, &archive, &download, &target)?;
            return Ok(Ok(park(app, id, &inst, download, outcome, fomod)));
        }
        _ if mo2_running => return Ok(Ok(Next::Parked(JobState::WaitingMo2))),
        Work::Resume => {
            let p = parked()?;
            update_job(app, id, |j| j.state = JobState::Installing);
            snapshot(&inst, &profile, &install_label(&p.download), true);
            let (outcome, fomod) = mod_install::install_with_fomod(&inst, app.state::<AppState>().game(), &profile, &p.archive, &p.download, &p.target)?;
            return Ok(Ok(park(app, id, &inst, p.download.clone(), outcome, fomod)));
        }
        Work::Fomod(choice) => {
            let p = parked()?;
            let fomod = p.fomod.as_ref().ok_or(lyno_core::Error::Cancelled)?;
            update_job(app, id, |j| j.state = JobState::Installing);
            snapshot(&inst, &profile, &install_label(&p.download), true);
            mod_install::install_fomod(&inst, &profile, fomod, &p.download, &p.target, &choice)?
        }
        Work::Root(root) => {
            let p = parked()?;
            update_job(app, id, |j| j.state = JobState::Installing);
            snapshot(&inst, &profile, &install_label(&p.download), true);
            mod_install::install_root(&inst, app.state::<AppState>().game(), &profile, &p.archive, &p.download, &p.target, &root)?
        }
    };
    Ok(Ok(Next::Done(outcome)))
}

fn install_label(download: &Download) -> String {
    format!("Перед установкой «{}»", download.folder())
}

fn park(app: &AppHandle, id: u64, inst: &Instance, download: Download, outcome: Outcome, fomod: Option<Fomod>) -> Next {
    let (archive, target, state, work) = match &outcome {
        Outcome::Deferred { archive, target } => (archive, target, JobState::WaitingMo2, Work::Resume),
        Outcome::Manual { archive, target } => (archive, target, JobState::ChoosingRoot, Work::Resume),
        Outcome::Fomod { archive, target } => {
            let parsed = match fomod {
                Some(f) => Ok(f),
                None => mod_install::open_fomod(inst, app.state::<AppState>().game(), archive, target),
            };
            match parsed {
                Ok(fomod) => {
                    let parked = Parked { archive: archive.clone(), download, target: target.clone(), fomod: Some(fomod) };
                    app.state::<AppState>().nexus.parked.lock().unwrap().insert(id, Arc::new(parked));
                    return Next::Parked(JobState::Choosing);
                }
                Err(e) => {
                    log::warn!("FOMOD {}: {e}", archive.display());
                    (archive, target, JobState::ChoosingRoot, Work::Resume)
                }
            }
        }
        _ => return Next::Done(outcome),
    };
    let parked = Parked { archive: archive.clone(), download, target: target.clone(), fomod: None };
    app.state::<AppState>().nexus.parked.lock().unwrap().insert(id, Arc::new(parked));
    update_job(app, id, |j| j.work = Some(work));
    Next::Parked(state)
}

#[tauri::command]
pub fn nexus_jobs(state: TauriState<'_, AppState>) -> Vec<Job> {
    state.nexus.jobs.lock().unwrap().clone()
}

#[tauri::command]
pub fn nexus_cancel_job(app: AppHandle, id: u64) {
    let state = app.state::<AppState>();
    let idle = {
        let jobs = state.nexus.jobs.lock().unwrap();
        let Some(job) = jobs.iter().find(|j| j.id == id) else { return };
        job.cancel.store(true, Ordering::Relaxed);
        matches!(job.state, JobState::Queued) || job.state.is_parked()
    };
    // A running job notices the flag; a queued one never starts. A parked
    // archive stays in MO2's downloads, where it can still be installed.
    if idle {
        state.nexus.parked.lock().unwrap().remove(&id);
        update_job(&app, id, |j| j.state = JobState::Cancelled);
    }
}

/// Forgets finished jobs.
#[tauri::command]
pub fn nexus_clear_jobs(state: TauriState<'_, AppState>) {
    state.nexus.jobs.lock().unwrap().retain(|j| !j.state.is_final());
}

/// Downloads an update for a Premium account: the API gives the link without
/// a visit to the site. Free accounts get the files page instead (UI).
#[tauri::command]
pub fn nexus_download(app: AppHandle, game: String, mod_id: u64, file_id: u64, install: bool) -> CmdResult<u64> {
    let premium = app.state::<AppState>().nexus.account.lock().unwrap().as_ref().is_some_and(|a| a.premium);
    if !premium {
        return Err("Без Premium Nexus отдаёт файлы только по кнопке «Mod Manager Download» на сайте".into());
    }
    Ok(enqueue(&app, NxmLink { game, mod_id, file_id, key: None, expires: None }, install))
}

fn catalog_api() -> NexusApi {
    NexusApi::new(&secrets::get(Secret::NexusKey).unwrap_or_default())
}

#[tauri::command]
pub async fn nexus_catalog(app: AppHandle, query: CatalogQuery) -> CmdResult<CatalogPage> {
    let game = app.state::<AppState>().game().nexus.clone();
    let api = catalog_api();
    let (page, limit) = tauri::async_runtime::spawn_blocking(move || (api.catalog(&game, &query), api.rate_limit()))
        .await
        .map_err(err)?;
    record_limit(&app, limit);
    page.map_err(|e| nexus_error(&e))
}

#[tauri::command]
pub async fn nexus_catalog_facets(app: AppHandle, adult: bool) -> CmdResult<CatalogFacets> {
    let game = app.state::<AppState>().game().nexus.clone();
    let api = catalog_api();
    let (facets, limit) = tauri::async_runtime::spawn_blocking(move || (api.catalog_facets(&game, adult), api.rate_limit()))
        .await
        .map_err(err)?;
    record_limit(&app, limit);
    facets.map_err(|e| nexus_error(&e))
}

#[tauri::command]
pub async fn library_collections(app: AppHandle, query: CollectionQuery) -> CmdResult<LibraryPage> {
    let game = app.state::<AppState>().game().nexus.clone();
    let api = catalog_api();
    let (page, limit) = tauri::async_runtime::spawn_blocking(move || (api.collections(&game, &query), api.rate_limit()))
        .await
        .map_err(err)?;
    record_limit(&app, limit);
    page.map_err(|e| nexus_error(&e))
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum RequirementState {
    Installed { folder: String },
    Disabled { folder: String },
    Missing,
    External,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CatalogRequirement {
    pub mod_id: Option<u64>,
    pub name: String,
    pub url: String,
    pub notes: String,
    pub state: RequirementState,
}

fn catalog_requirements(game: &str, mod_id: u64, reqs: &[Requirement], tracked: &[Tracked]) -> Vec<CatalogRequirement> {
    reqs.iter()
        .filter(|r| r.mod_id != Some(mod_id))
        .map(|r| {
            let state = match r.mod_id {
                None => RequirementState::External,
                Some(id) => {
                    let mut matches = tracked.iter().filter(|t| t.mod_id == id && t.game.eq_ignore_ascii_case(game));
                    if let Some(on) = matches.clone().find(|t| t.enabled) {
                        RequirementState::Installed { folder: on.folder.clone() }
                    } else if let Some(off) = matches.next() {
                        RequirementState::Disabled { folder: off.folder.clone() }
                    } else {
                        RequirementState::Missing
                    }
                }
            };
            CatalogRequirement {
                mod_id: r.mod_id,
                name: r.name.clone(),
                url: r.url.clone(),
                notes: r.notes.clone(),
                state,
            }
        })
        .collect()
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CatalogDetails {
    mod_info: Option<CatalogMod>,
    description: String,
    files: Vec<FileInfo>,
    requirements: Vec<CatalogRequirement>,
}

#[tauri::command]
pub async fn translate_text(app: AppHandle, text: String, target_lang: String) -> CmdResult<String> {
    let key = (target_lang.clone(), text.clone());
    if let Some(cached) = app.state::<AppState>().nexus.translations.lock().unwrap().get(&key).cloned() {
        return Ok(cached);
    }
    let translated = tauri::async_runtime::spawn_blocking(move || lyno_core::translate::translate_bbcode(&text, &target_lang))
        .await
        .map_err(err)?
        .map_err(err)?;
    let state = app.state::<AppState>();
    let mut cache = state.nexus.translations.lock().unwrap();
    if cache.len() >= 100 {
        cache.clear();
    }
    cache.insert(key, translated.clone());
    Ok(translated)
}

#[tauri::command]
pub async fn nexus_catalog_mod(app: AppHandle, mod_id: u64) -> CmdResult<CatalogDetails> {
    let state = app.state::<AppState>();
    let game_def = state.game();
    let game = game_def.nexus.clone();
    let inst = instance(&state).ok();
    let api = catalog_api();
    let result = tauri::async_runtime::spawn_blocking(move || -> lyno_core::Result<_> {
        let details = api.mod_details(&game, mod_id)?;
        let files = api.catalog_files(&game, mod_id, details.game_id).unwrap_or_else(|e| {
            log::warn!("catalog files {game}/{mod_id}: {e}");
            Vec::new()
        });
        let tracked = inst
            .and_then(|(inst, profile)| cached_tracked_mods(&inst, game_def, &profile).ok())
            .map(|(t, _)| t)
            .unwrap_or_default();
        let requirements = catalog_requirements(&game, mod_id, &details.requirements, &tracked);
        Ok((CatalogDetails { mod_info: details.mod_info, description: details.description, files, requirements }, api.rate_limit()))
    })
    .await
    .map_err(err)?;
    let (details, limit) = result.map_err(|e| nexus_error(&e))?;
    record_limit(&app, limit);
    Ok(details)
}

#[tauri::command]
pub async fn nexus_mod_cards(app: AppHandle, game: String, mod_ids: Vec<u64>) -> CmdResult<Vec<ModCard>> {
    tauri::async_runtime::spawn_blocking(move || {
        let store = app.state::<AppState>().mod_cards.clone();
        let now = now();
        let known = store.known(&game, &mod_ids, now).map_err(err)?;
        if !known.stale.is_empty() {
            let (app, game) = (app.clone(), game.clone());
            std::thread::spawn(move || {
                if let Err(e) = fetch_mod_cards(&app, &game, &known.stale, now) {
                    log::warn!("mod cards of {game}: {e}");
                }
            });
        }
        if known.missing.is_empty() {
            return Ok(known.cards);
        }
        match fetch_mod_cards(&app, &game, &known.missing, now) {
            Ok(()) => Ok(store.known(&game, &mod_ids, now).map_err(err)?.cards),
            Err(e) if known.cards.is_empty() => Err(nexus_error(&e)),
            Err(e) => {
                log::warn!("mod cards of {game}: {e}");
                Ok(known.cards)
            }
        }
    })
    .await
    .map_err(err)?
}

fn fetch_mod_cards(app: &AppHandle, game: &str, mod_ids: &[u64], now: u64) -> lyno_core::Result<()> {
    let api = catalog_api();
    let found = api.mod_cards(game, mod_ids);
    record_limit(app, api.rate_limit());
    app.state::<AppState>().mod_cards.remember(game, mod_ids, found?, now)
}

pub const MOD_COVER_SCHEME: &str = "modcover";

pub fn mod_cover(app: &AppHandle, path: &str) -> tauri::http::Response<Vec<u8>> {
    let respond = |status: u16, mime: &str, body: Vec<u8>| {
        tauri::http::Response::builder()
            .status(status)
            .header("Content-Type", mime)
            .header("Cache-Control", if status == 200 { "max-age=31536000, immutable" } else { "no-store" })
            .body(body)
            .unwrap_or_default()
    };
    let Some((game, mod_id)) = parse_mod_cover(path) else { return respond(400, "text/plain", Vec::new()) };
    match app.state::<AppState>().mod_cards.cover(game, mod_id, |url| Downloader::new().get_bytes(url)) {
        Ok(Some(bytes)) => respond(200, image_mime(&bytes).unwrap_or("application/octet-stream"), bytes),
        Ok(None) => respond(404, "text/plain", Vec::new()),
        Err(e) => {
            log::warn!("cover of {game}/{mod_id}: {e}");
            respond(502, "text/plain", Vec::new())
        }
    }
}

fn parse_mod_cover(path: &str) -> Option<(&str, u64)> {
    let (game, mod_id) = path.trim_start_matches('/').rsplit_once('.')?;
    Some((game, mod_id.parse().ok()?))
}

#[derive(Debug, Clone, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ResolveMod {
    pub mod_id: u64,
    pub title: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WebDownloadItem {
    pub game: String,
    pub mod_id: u64,
    pub file_id: Option<u64>,
    pub title: String,
    #[serde(default)]
    pub install: bool,
}

#[tauri::command]
pub async fn nexus_resolve_downloads(app: AppHandle, mods: Vec<ResolveMod>) -> CmdResult<Vec<WebDownloadItem>> {
    let game = app.state::<AppState>().game().nexus.clone();
    let api = catalog_api();
    let result = tauri::async_runtime::spawn_blocking(move || -> lyno_core::Result<_> {
        let mut out = Vec::new();
        for m in mods {
            let game_id = if api.has_key() { None } else { api.mod_details(&game, m.mod_id)?.game_id };
            let files = api.catalog_files(&game, m.mod_id, game_id)?;
            if let Some(first) = files.first() {
                out.push(WebDownloadItem { game: game.clone(), mod_id: m.mod_id, file_id: Some(first.file_id), title: m.title, install: false });
            }
        }
        Ok((out, api.rate_limit()))
    })
    .await
    .map_err(err)?;
    let (items, limit) = result.map_err(|e| nexus_error(&e))?;
    record_limit(&app, limit);
    Ok(items)
}

fn open_popup_for(app: &AppHandle, item: &WebDownloadItem) -> CmdResult<()> {
    let url = match item.file_id {
        Some(file_id) => nxm::file_download_page(&item.game, item.mod_id, file_id),
        None => nxm::file_page(&item.game, item.mod_id),
    };
    let app_close = app.clone();
    app.state::<AppState>().nexus.popup.open(app, &url, move || {
        app_close.state::<AppState>().nexus.web_queue.lock().unwrap().clear();
        let _ = app_close.emit("nexus-web-queue", Vec::<WebDownloadItem>::new());
    })
}

fn advance_popup_queue(app: &AppHandle, mod_id: u64, file_id: u64) -> bool {
    let state = app.state::<AppState>();
    let had_items = !state.nexus.web_queue.lock().unwrap().items.is_empty();
    if !had_items && !state.nexus.popup.is_open() {
        return false;
    }
    state.nexus.popup.close();
    let (install, next, snap) = {
        let mut q = state.nexus.web_queue.lock().unwrap();
        let (install, next) = q.take(mod_id, file_id);
        (install, next, q.items.clone())
    };
    let _ = app.emit("nexus-web-queue", &snap);
    if let Some(item) = next {
        if let Err(e) = open_popup_for(app, &item) {
            log::warn!("nexus popup next item: {e}");
        }
    } else if let Some(main) = app.get_webview_window("main") {
        let _ = main.unminimize();
        let _ = main.set_focus();
    }
    install
}

#[tauri::command]
pub fn nexus_web_queue(state: TauriState<'_, AppState>) -> Vec<WebDownloadItem> {
    state.nexus.web_queue.lock().unwrap().items.clone()
}

#[tauri::command]
pub async fn nexus_open_download(app: AppHandle, items: Vec<WebDownloadItem>) -> CmdResult<()> {
    if items.is_empty() {
        return Ok(());
    }
    let state = app.state::<AppState>();
    let (start_item, first_item, snapshot) = {
        let mut q = state.nexus.web_queue.lock().unwrap();
        let start = q.enqueue(items);
        (start, q.items.first().cloned(), q.items.clone())
    };
    let _ = app.emit("nexus-web-queue", &snapshot);
    let to_open = start_item.or_else(|| (!state.nexus.popup.is_open()).then_some(first_item).flatten());
    if let Some(item) = to_open {
        open_popup_for(&app, &item)?;
    }
    Ok(())
}

/// The newest archives of MO2's downloads, for the downloads list.
#[tauri::command]
pub async fn downloads_recent(app: AppHandle) -> CmdResult<Vec<DownloadItem>> {
    let (inst, _) = instance(&app.state::<AppState>())?;
    let game = app.state::<AppState>().game();
    tauri::async_runtime::spawn_blocking(move || mod_install::recent_downloads(&inst, game, 40)).await.map_err(err)?.map_err(err)
}

/// Deletes an archive of MO2's downloads with its `.meta`.
#[tauri::command]
pub fn delete_download(app: AppHandle, file: String) -> CmdResult<()> {
    let (inst, _) = instance(&app.state::<AppState>())?;
    mod_install::delete_download(&inst, &file).map_err(|e| {
        log::error!("delete download {file:?}: {e}");
        format!("Не удалось удалить загрузку: {e}")
    })?;
    log::info!("deleted download {file:?}");
    Ok(())
}

/// An archive of the downloads list (a file name in MO2's downloads) or a
/// path dropped from Explorer.
fn archive_path(inst: &Instance, file: &str) -> CmdResult<PathBuf> {
    let path = PathBuf::from(file);
    let archive = match path.is_absolute() {
        true => path,
        false if file.contains(['/', '\\']) => return Err(format!("Непонятный путь: {file}")),
        false => inst.downloads_dir().join(file),
    };
    if !archive.is_file() {
        return Err(format!("Файл не найден: {}", archive.display()));
    }
    Ok(archive)
}

/// What installing an archive would replace, asked before the install: a new
/// version of an installed mod goes over its folder, which the player confirms.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ArchiveTarget {
    mod_name: String,
    /// Folder name of the archive as a new mod: what a separate install offers.
    folder: String,
    version: Option<String>,
    /// The installed mod folder the archive goes over.
    replaces: Option<String>,
    /// That folder is an optional build mod: the player's version takes its place for good.
    build: bool,
    installed_version: Option<String>,
}

#[tauri::command]
pub async fn archive_target(app: AppHandle, file: String) -> CmdResult<ArchiveTarget> {
    let state = app.state::<AppState>();
    let (inst, profile) = instance(&state)?;
    let author = state.settings.lock().unwrap().author_mode;
    tauri::async_runtime::spawn_blocking(move || {
        let archive = archive_path(&inst, &file)?;
        let download = mod_install::download_for(app.state::<AppState>().game(), &archive);
        // A player's core build mod: no name to ask for, not even a separate one beside it.
        let (replaces, build) = match mod_install::target_for(&inst, app.state::<AppState>().game(), &profile, &download, author, installed_manifest(&inst).as_ref(), None).map_err(err)? {
            Ok(Target::Replace(folder)) => (Some(folder), false),
            Ok(Target::Own { folder, .. }) => (Some(folder), true),
            Ok(Target::New { .. }) => (None, false),
            Err(BuildMod(folder)) => return Err(build_mod_error(&folder)),
        };
        let installed_version = replaces
            .as_ref()
            .and_then(|f| ModMeta::load(&inst.mods_dir().join(f).join("meta.ini")).ok())
            .and_then(|m| m.version);
        Ok(ArchiveTarget {
            folder: mod_install::folder_name(&download.folder()),
            mod_name: download.mod_name,
            version: download.version.as_deref().map(lyno_core::meta::display_version),
            replaces,
            build,
            installed_version,
        })
    })
    .await
    .map_err(err)?
}

/// Installs an archive: a file name in MO2's downloads (the downloads list)
/// or a path dropped from Explorer. `after`: the list entry it was dropped
/// below (`None`: the end of the player's section). `name`: a new mod of this
/// folder name instead of the one the archive would replace.
#[tauri::command]
pub fn install_archive(app: AppHandle, file: String, after: Option<String>, name: Option<String>) -> CmdResult<u64> {
    let (inst, _) = instance(&app.state::<AppState>())?;
    crate::commands::not_in_coop(&inst)?;
    let archive = archive_path(&inst, &file)?;
    log::info!("install {} (after {after:?}, name {name:?})", archive.display());
    let dest = match name.filter(|n| !n.trim().is_empty()) {
        Some(name) => Dest::Named(name),
        None => Dest::Own,
    };
    Ok(push_job(&app, |id| {
        let mut job = Job::new(id, Source::File, Some(Work::Install { archive: archive.clone(), after, dest }), JobState::Queued);
        job.title = archive.file_name().map(|n| n.to_string_lossy().into_owned());
        job
    }))
}

/// Installs a mod again from the archive it came from, over its folder. A
/// player's build mod is repaired instead (`start_repair`): its package is the build's.
#[tauri::command]
pub fn reinstall_mod(app: AppHandle, folder: String) -> CmdResult<u64> {
    let state = app.state::<AppState>();
    let (inst, _) = instance(&state)?;
    crate::commands::not_in_coop(&inst)?;
    let author = state.settings.lock().unwrap().author_mode;
    if !author && lyno_core::state::State::load(&lyno_core::install::state_path(&inst)).map_err(err)?.is_managed_folder(&folder) {
        return Err("Мод сборки переустанавливается починкой".into());
    }
    let archive = mod_install::source_archive(&inst, &folder)
        .ok_or("Архива этого мода нет в загрузках Mod Organizer 2: скачайте мод заново и перетащите его в список")?;
    log::info!("reinstall {folder:?} from {}", archive.display());
    Ok(push_job(&app, |id| {
        let mut job = Job::new(id, Source::File, Some(Work::Install { archive: archive.clone(), after: None, dest: Dest::Folder(folder.clone()) }), JobState::Queued);
        job.title = Some(folder.clone());
        job
    }))
}

fn parked(app: &AppHandle, id: u64) -> CmdResult<Arc<Parked>> {
    app.state::<AppState>().nexus.parked.lock().unwrap().get(&id).cloned().ok_or_else(|| "Установка уже закрыта: начните её заново".into())
}

fn requeue(app: &AppHandle, id: u64, work: Work) {
    update_job(app, id, |j| {
        j.work = Some(work);
        j.state = JobState::Queued;
    });
    start_worker(app);
}

/// Folders of a `ChoosingRoot` archive, to pick the mod from.
#[tauri::command]
pub async fn install_roots(app: AppHandle, id: u64) -> CmdResult<Vec<Root>> {
    let p = parked(&app, id)?;
    let game = app.state::<AppState>().game();
    tauri::async_runtime::spawn_blocking(move || mod_install::roots(game, &p.archive)).await.map_err(err)?.map_err(|e| job_error(&e))
}

/// Installs the folder `root` of a `ChoosingRoot` archive as the mod.
#[tauri::command]
pub fn install_set_root(app: AppHandle, id: u64, root: String) -> CmdResult<()> {
    parked(&app, id)?;
    requeue(&app, id, Work::Root(root));
    Ok(())
}

/// The FOMOD wizard of a job: the installer, its images and the first state.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FomodWizard {
    pub(crate) outline: Outline,
    /// `data:` URLs by installer path.
    pub(crate) images: HashMap<String, String>,
    /// The choice of the installed version this file replaces.
    pub(crate) previous: Option<Selection>,
    pub(crate) state: Evaluated,
}

fn fomod_of(app: &AppHandle, id: u64) -> CmdResult<(Arc<Parked>, Instance, String)> {
    let p = parked(app, id)?;
    if p.fomod.is_none() {
        return Err("У этого архива нет установщика FOMOD".into());
    }
    let (inst, profile) = instance(&app.state::<AppState>())?;
    Ok((p, inst, profile))
}

#[tauri::command]
pub async fn nexus_fomod(app: AppHandle, id: u64) -> CmdResult<FomodWizard> {
    let (p, inst, profile) = fomod_of(&app, id)?;
    tauri::async_runtime::spawn_blocking(move || {
        let fomod = p.fomod.as_ref().expect("checked");
        // Images of a solid 7z need its stream read up to them: worth a log line, not a failure.
        let images = fomod.images().unwrap_or_else(|e| {
            log::warn!("FOMOD images: {e}");
            HashMap::new()
        });
        let selection = fomod.previous.clone().unwrap_or_default();
        let state = fomod.installer.evaluate(&selection, &mod_install::file_states(&inst, &profile));
        FomodWizard { outline: fomod.installer.outline(), images, previous: fomod.previous.clone(), state }
    })
    .await
    .map_err(err)
}

/// The wizard after a click: visible steps, plugin types and the selection
/// with the installer's rules applied.
#[tauri::command]
pub fn nexus_fomod_eval(app: AppHandle, id: u64, selection: Selection) -> CmdResult<Evaluated> {
    let (p, inst, profile) = fomod_of(&app, id)?;
    Ok(p.fomod.as_ref().expect("checked").installer.evaluate(&selection, &mod_install::file_states(&inst, &profile)))
}

/// Puts the job back in the queue to install `selection`; with MO2 open it
/// waits for MO2 to close.
#[tauri::command]
pub fn nexus_fomod_install(app: AppHandle, id: u64, selection: Selection) -> CmdResult<()> {
    let (p, inst, profile) = fomod_of(&app, id)?;
    let installer = &p.fomod.as_ref().expect("checked").installer;
    let ev = installer.evaluate(&selection, &mod_install::file_states(&inst, &profile));
    if let Some(step) = ev.valid.iter().position(|v| !v) {
        return Err(format!("Шаг «{}»: выберите варианты", installer.steps[step].name));
    }
    requeue(&app, id, Work::Fomod(selection));
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_cover_address_is_the_game_and_the_mod() {
        assert_eq!(parse_mod_cover("/cyberpunk2077.107"), Some(("cyberpunk2077", 107)));
        assert_eq!(parse_mod_cover("/cyberpunk2077"), None);
        assert_eq!(parse_mod_cover("/cyberpunk2077.x"), None);
    }

    #[test]
    fn links_go_only_to_the_game_shown() {
        let games = Catalog::load(std::path::Path::new("/nonexistent/plugins"));
        let cyberpunk = games.get("cyberpunk2077").unwrap();
        assert_eq!(other_game(&games, cyberpunk, "Cyberpunk2077"), None);
        assert!(other_game(&games, cyberpunk, "skyrimspecialedition").unwrap().contains("«skyrimspecialedition»"));
    }

    #[test]
    fn auto_install_respects_mode_coop_and_build_mods() {
        use crate::settings::AutoInstallMode;
        let new_target = || Target::New { personal: true, after: None, name: None };
        let replace_target = || Target::Replace("My Mod".into());
        let own_target = || Target::Own { folder: "Build Mod".into(), id: "mod-1".into() };

        assert_eq!(auto_install_target(AutoInstallMode::Off, false, new_target()), None);
        assert_eq!(auto_install_target(AutoInstallMode::NewOnly, false, new_target()), Some(new_target()));
        assert_eq!(auto_install_target(AutoInstallMode::NewOnly, false, replace_target()), None);
        assert_eq!(auto_install_target(AutoInstallMode::NewOnly, false, own_target()), None);
        assert_eq!(auto_install_target(AutoInstallMode::ReplaceUpdates, false, new_target()), Some(new_target()));
        assert_eq!(auto_install_target(AutoInstallMode::ReplaceUpdates, false, replace_target()), Some(replace_target()));
        assert_eq!(auto_install_target(AutoInstallMode::ReplaceUpdates, false, own_target()), None);
        assert_eq!(auto_install_target(AutoInstallMode::ReplaceUpdates, true, new_target()), None);
        assert_eq!(auto_install_target(AutoInstallMode::ReplaceUpdates, true, replace_target()), None);
    }

    #[test]
    fn maps_catalog_requirements_against_installed_and_disabled_mods() {
        let tracked = vec![
            Tracked { folder: "CET".into(), game: "cyberpunk2077".into(), mod_id: 107, file_id: None, version: None, personal: false, managed: true, enabled: true },
            Tracked { folder: "RED4ext".into(), game: "cyberpunk2077".into(), mod_id: 2380, file_id: None, version: None, personal: true, managed: false, enabled: false },
        ];
        let reqs = vec![
            Requirement { mod_id: Some(999), name: "Self".into(), url: "".into(), notes: "".into() },
            Requirement { mod_id: Some(107), name: "CET".into(), url: "https://nexusmods.com/cyberpunk2077/mods/107".into(), notes: "".into() },
            Requirement { mod_id: Some(2380), name: "RED4ext".into(), url: "https://nexusmods.com/cyberpunk2077/mods/2380".into(), notes: "".into() },
            Requirement { mod_id: Some(4197), name: "ArchiveXL".into(), url: "https://nexusmods.com/cyberpunk2077/mods/4197".into(), notes: "Need it".into() },
            Requirement { mod_id: None, name: "ReShade".into(), url: "https://reshade.me".into(), notes: "".into() },
        ];
        let mapped = catalog_requirements("cyberpunk2077", 999, &reqs, &tracked);
        assert_eq!(mapped.len(), 4);
        assert_eq!(mapped[0].state, RequirementState::Installed { folder: "CET".into() });
        assert_eq!(mapped[1].state, RequirementState::Disabled { folder: "RED4ext".into() });
        assert_eq!(mapped[2].state, RequirementState::Missing);
        assert_eq!(mapped[3].state, RequirementState::External);
    }

    #[test]
    fn web_download_queue_deduplicates_and_advances() {
        let item = |mod_id, file_id, title: &str| WebDownloadItem { game: "cyberpunk2077".into(), mod_id, file_id: Some(file_id), title: title.into(), install: false };
        let mut q = WebDownloadQueue::default();
        assert_eq!(q.enqueue(vec![item(1, 10, "A"), item(2, 20, "B"), item(1, 10, "A dup")]), Some(item(1, 10, "A")));
        assert_eq!(q.enqueue(vec![item(3, 30, "C")]), None);
        assert_eq!(q.take(1, 10).1, Some(item(2, 20, "B")));
        assert_eq!(q.take(2, 20).1, Some(item(3, 30, "C")));
        assert_eq!(q.take(3, 30).1, None);
    }

    #[test]
    fn web_download_queue_tells_which_links_install_as_updates() {
        let item = |mod_id, file_id, install| WebDownloadItem { game: "cyberpunk2077".into(), mod_id, file_id: Some(file_id).filter(|&f| f != 0), title: String::new(), install };
        let mut q = WebDownloadQueue::default();
        q.enqueue(vec![item(1, 10, true), item(2, 0, true), item(3, 30, false), item(4, 40, true)]);
        assert_eq!(q.take(1, 10), (true, Some(item(2, 0, true))));
        assert_eq!(q.take(2, 25), (true, Some(item(3, 30, false))));
        assert_eq!(q.take(3, 30), (false, Some(item(4, 40, true))));
        assert_eq!(q.take(9, 90), (false, None));
    }
}
