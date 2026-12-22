import { create } from "zustand";
import { wizardMode, type WizardMode } from "./components/wizard/model";

/** The author's draft in the player's wizard, with titles of mods the build doesn't list yet. */
export interface WizardPreview {
  setup: Setup;
  titles: Record<string, string>;
}
import {
  api,
  type ArchiveTarget,
  type AuthorEvent,
  type AuthorJob,
  type BackupEvent,
  type BackupFinished,
  type BackupList,
  type BackupScope,
  type BuildInfo,
  type Answers,
  type Setup,
  type BuiltRelease,
  type DownloadItem,
  type Games,
  type InstanceProfiles,
  type RequireInfo,
  type InstanceEntry,
  type LauncherUpdate,
  type ModSwitch,
  type NexusJob,
  type NexusStatus,
  type OverwriteInfo,
  type RateLimit,
  type RunReport,
  type Settings,
  type Status,
  type UndoStatus,
  type UpdateEvent,
  type UpdatesView,
  type UserRow,
  type VerifyReport,
  type WebDownloadItem,
} from "./api";

export type Page = "mods" | "catalog" | "builds" | "release";
export type SettingsTab = "game" | "backups" | "games" | "background" | "updates" | "nexus" | "tools";

export interface Progress {
  step: { index: number; total: number; label: string } | null;
  bytes: { done: number; total: number } | null;
  /** Connection lost, reconnecting (attempt number). */
  retry: { attempt: number } | null;
}

const noProgress: Progress = { step: null, bytes: null, retry: null };

/** A running author build or publish; kept here so it survives switching pages. */
export interface AuthorRun {
  job: AuthorJob;
  progress: Progress;
  /** Latest log lines, oldest first. */
  log: string[];
}

const AUTHOR_LOG_LINES = 6;

interface AppStore {
  page: Page;
  /** A tessera:// link to show on the builds page. */
  libraryLink: string | null;
  settingsTab: SettingsTab;
  settingsOpen: boolean;
  settings: Settings | null;
  status: Status | null;
  build: BuildInfo | null;
  buildError: string | null;
  progress: Progress | null;
  backups: BackupList | null;
  backupProgress: Progress | null;
  backupAction: "create" | "restore" | null;
  /** Integrity check in progress; kept here so it survives switching pages. */
  verifyProgress: Progress | null;
  verifyReport: VerifyReport | null;
  error: string | null;
  /** A warning that isn't an error, shown like one (a just-installed mod's missing requirements). */
  notice: string | null;
  info: string | null;
  undoStatus: UndoStatus;
  undoBusy: boolean;
  launcherUpdate: LauncherUpdate | null;
  authorRun: AuthorRun | null;
  built: BuiltRelease | null;
  /** Version published in this session, for the success note. */
  published: string | null;
  nexus: NexusStatus | null;
  /** Version tracking of mods from Nexus; null until loaded or without an installed build. */
  nexusUpdates: UpdatesView | null;
  /** Update check in progress: pages asked of all to ask. */
  nexusChecking: { done: number; total: number } | null;
  /** Downloads from nxm links and Premium updates, oldest first. */
  nexusJobs: NexusJob[];
  nexusWebQueue: WebDownloadItem[];
  /** Job whose FOMOD wizard is open. */
  fomodJob: number | null;
  /** Job whose "pick the mod's folder" dialog is open. */
  rootJob: number | null;
  /** Requests left on the Nexus account, from its last answer. */
  nexusLimits: RateLimit | null;
  /** Newest archives of MO2's downloads; null until loaded. */
  downloads: DownloadItem[] | null;
  /** The player's own section of the mod list; null until loaded. */
  userMods: UserRow[] | null;
  drag: { file: string; files?: string[]; label: string; x: number; y: number; move?: boolean } | null;
  overwrite: OverwriteInfo | null;
  fileOver: boolean;
  /** Errors in the logs of the game's last run, not yet dismissed. */
  runReport: RunReport | null;
  /** Games the launcher manages; null until loaded. */
  games: Games | null;
  /** The active game's instances with their MO2 profiles. */
  profileTree: InstanceProfiles[];
  /** The play button was pressed (ms since epoch); cleared once that run is looked at. */
  launchedAt: number | null;
  /** `forget`: the same errors don't show again after later runs. */
  dismissRunReport: (forget: boolean) => void;
  setPage: (page: Page) => void;
  openSettings: (tab: SettingsTab) => void;
  closeSettings: () => void;
  refreshStatus: () => Promise<void>;
  refreshGames: () => Promise<void>;
  selectGame: (id: string) => Promise<boolean>;
  removeGame: (id: string) => Promise<boolean>;
  refreshBuild: () => Promise<void>;
  saveSettings: (s: Settings) => Promise<boolean>;
  /** Opens the install wizard instead on a first install or an update with new choices, unless `skipWizard`. */
  startUpdate: (opts?: { skipWizard?: boolean }) => Promise<void>;
  /** The build's install wizard on screen. */
  wizard: WizardMode | null;
  /** The author's draft shown as players will see it; answers are not saved. */
  wizardPreview: WizardPreview | null;
  openWizard: (mode: WizardMode) => void;
  previewWizard: (preview: WizardPreview) => void;
  closeWizard: () => void;
  /** Saves the picks and starts the update when they need one. Throws for the wizard to show. */
  applyWizard: (answers: Answers) => Promise<void>;
  /** Official MO2 into a new instance; progress shows as an update's. */
  startMo2Setup: (dir?: string | null) => Promise<void>;
  requires: RequireInfo[] | null;
  refreshRequires: () => Promise<void>;
  startRequiresInstall: () => Promise<void>;
  /** Full-screen onboarding wizard opened explicitly from Settings. */
  onboardingOpen: boolean;
  /** The tour of launcher 2 was finished or closed here; players coming from older launchers have not seen it. */
  tourSeen: boolean;
  openOnboarding: () => void;
  closeOnboarding: () => void;
  setModEnabled: (id: string, enabled: boolean) => Promise<void>;
  switchMods: (changes: ModSwitch[]) => Promise<void>;
  modsFocus: ModsFocus | null;
  showInMods: (focus: ModsFocus) => void;
  verify: () => Promise<void>;
  startRepair: (ids: string[], base: boolean, resetSettings: boolean) => Promise<void>;
  /** Author: the published version of a build mod back over their edits. */
  startRollback: (id: string, folder: string, keepSettings: boolean) => Promise<void>;
  startRevert: (commit: string, beta: boolean) => Promise<void>;
  /** The player: an earlier released build instead of the latest. */
  startSwitch: (commit: string) => Promise<void>;
  onUpdateEvent: (e: UpdateEvent) => void;
  onVerifyEvent: (e: UpdateEvent) => void;
  onUpdateFinished: (ok: boolean, error: string | null) => void;
  refreshBackups: () => Promise<void>;
  startBackupCreate: (name: string | null, scope: BackupScope) => Promise<void>;
  startBackupRestore: (id: number, backupBefore: boolean) => Promise<void>;
  deleteBackup: (id: number) => Promise<void>;
  onBackupEvent: (e: BackupEvent) => void;
  onBackupFinished: (f: BackupFinished) => void;
  run: (action: () => Promise<void>) => Promise<void>;
  checkLauncherUpdate: () => Promise<void>;
  refreshBuilt: () => Promise<void>;
  startAuthorJob: (job: AuthorJob, start: () => Promise<void>) => Promise<void>;
  onAuthorEvent: (e: AuthorEvent) => void;
  refreshNexus: () => Promise<void>;
  checkNexus: (force: boolean) => Promise<void>;
  /** New versions of the build and the launcher; Nexus mods are checked from the mod list (`checkNexus`). */
  checkUpdates: () => Promise<void>;
  updatesChecking: boolean;
  /** Last update check of all three, ms since epoch. */
  lastCheck: number | null;
  onNexusJob: (job: NexusJob) => void;
  setFomodJob: (id: number | null) => void;
  setRootJob: (id: number | null) => void;
  refreshDownloads: () => Promise<void>;
  refreshUserMods: () => Promise<void>;
  refreshLocalMods: () => Promise<void>;
  undoModlist: () => Promise<void>;
  redoModlist: () => Promise<void>;
  /** Archives waiting for the player to name the mod (first one asked). */
  installAsks: InstallAsk[];
  /** A file name in MO2's downloads or a path from Explorer, installed once `answerInstall` names it. */
  installArchive: (file: string, after: string | null) => Promise<void>;
  /** Runs an `instance*` call, then reloads everything that belongs to the instance. */
  switchInstance: (op: () => Promise<void>) => Promise<boolean>;
  /** The mod's folder name; the installed mod's own goes over it. `null`: cancelled. */
  answerInstall: (name: string | null) => void;
  clearError: () => void;
}

/** MO2 deploys REDmod before the game window appears; longer than that without the game is a start that failed. */
const LAUNCH_GIVE_UP_MS = 90_000;
const SEEN_PROBLEMS = "lyno.seenProblems";
const MAX_SEEN = 200;

function seenProblems(): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(SEEN_PROBLEMS) ?? "[]");
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}

const TOUR_SEEN = "lyno-tour-2";

function loadTourSeen(): boolean {
  try {
    return localStorage.getItem(TOUR_SEEN) !== null;
  } catch {
    return false;
  }
}

function saveTourSeen() {
  try {
    localStorage.setItem(TOUR_SEEN, "1");
  } catch {
    // Not remembered: the tour shows again on the next start.
  }
}

function saveSeenProblems(keys: string[]) {
  try {
    localStorage.setItem(SEEN_PROBLEMS, JSON.stringify([...new Set(keys)].slice(-MAX_SEEN)));
  } catch {
    // Not remembered: they show again after the next run.
  }
}

export const useApp = create<AppStore>((set, get) => ({
  page: "mods",
  libraryLink: null,
  settingsTab: "game",
  settingsOpen: false,
  settings: null,
  status: null,
  build: null,
  buildError: null,
  progress: null,
  backups: null,
  backupProgress: null,
  backupAction: null,
  verifyProgress: null,
  verifyReport: null,
  error: null,
  notice: null,
  info: null,
  undoStatus: { undo: null, redo: null },
  undoBusy: false,
  launcherUpdate: null,
  authorRun: null,
  built: null,
  published: null,
  nexus: null,
  nexusUpdates: null,
  nexusChecking: null,
  lastCheck: readLastCheck(),
  updatesChecking: false,
  nexusJobs: [],
  nexusWebQueue: [],
  fomodJob: null,
  rootJob: null,
  nexusLimits: null,
  downloads: null,
  userMods: null,
  drag: null,
  overwrite: null,
  fileOver: false,
  games: null,
  profileTree: [],
  installAsks: [],
  runReport: null,
  launchedAt: null,
  onboardingOpen: false,
  openOnboarding: () => set({ onboardingOpen: true }),
  tourSeen: loadTourSeen(),
  closeOnboarding: () => {
    saveTourSeen();
    set({ onboardingOpen: false, tourSeen: true });
  },
  dismissRunReport: (forget) => {
    const report = get().runReport;
    if (forget && report) saveSeenProblems([...seenProblems(), ...report.problems.map((p) => p.key)]);
    set({ runReport: null });
  },
  setPage: (page) => set({ page, settingsOpen: false }),
  modsFocus: null,
  showInMods: (modsFocus) => set({ page: "mods", settingsOpen: false, modsFocus }),
  switchMods: async (changes) => {
    if (changes.length === 0) return;
    await get().run(async () => {
      const needsInstall = await api.setModsEnabled(changes);
      if (needsInstall) {
        await get().refreshBuild();
        await get().startUpdate();
        return;
      }
      await get().refreshLocalMods();
      void get().refreshStatus();
    });
  },
  openSettings: (settingsTab) => set({ settingsOpen: true, settingsTab }),
  closeSettings: () => set({ settingsOpen: false }),
  refreshStatus: async () => {
    try {
      const prev = get();
      const before = prev.status;
      const [settings, status, profileTree] = await Promise.all([api.getSettings(), api.getStatus(), api.profiles()]);
      const patch: Partial<AppStore> = {};
      if (JSON.stringify(prev.settings) !== JSON.stringify(settings)) patch.settings = settings;
      if (JSON.stringify(prev.status) !== JSON.stringify(status)) patch.status = status;
      if (JSON.stringify(prev.profileTree) !== JSON.stringify(profileTree)) patch.profileTree = profileTree;
      if (Object.keys(patch).length > 0) set(patch);
      const { launchedAt } = get();
      const closed = !!before?.gameRunning && !status.gameRunning;
      const gaveUp = launchedAt !== null && Date.now() - launchedAt > LAUNCH_GIVE_UP_MS && !status.gameRunning && !status.mo2Running;
      if (closed || gaveUp) {
        set({ launchedAt: null });
        const report = await api.lastRun();
        const seen = new Set(seenProblems());
        const fresh = report && (report.scriptsFailed || report.problems.some((p) => !seen.has(p.key)));
        if (fresh) set({ runReport: report });
      }
    } catch (e) {
      set({ error: String(e) });
    }
  },
  refreshBuild: async () => {
    try {
      set({ build: await api.fetchBuild(), buildError: null });
    } catch (e) {
      set({ buildError: String(e) });
    }
    // `user_mods` tells the player's mods among the build's by the manifest `fetch_build` has just loaded: a list
    // read in parallel with it (at startup) comes up without them.
    await get().refreshUserMods();
  },
  saveSettings: async (settings) => {
    try {
      const prev = get().settings;
      const authorChanged = prev !== null && (prev.authorMode !== settings.authorMode || JSON.stringify(prev.authorRepos) !== JSON.stringify(settings.authorRepos));
      await api.saveSettings(settings);
      await get().refreshStatus();
      if (authorChanged) await Promise.all([get().refreshGames(), get().refreshBuild()]);
      return true;
    } catch (e) {
      set({ error: String(e) });
      return false;
    }
  },
  startUpdate: async (opts) => {
    const { build } = get();
    const mode = opts?.skipWizard ? null : wizardMode(build?.setup ?? null, build?.installedVersion ?? null);
    if (mode) {
      set({ wizard: mode });
      return;
    }
    set({ progress: noProgress });
    try {
      await api.startUpdate();
      await get().refreshStatus();
    } catch (e) {
      set({ progress: null, error: String(e) });
    }
  },
  wizard: null,
  wizardPreview: null,
  openWizard: (mode) => set({ wizard: mode, wizardPreview: null }),
  previewWizard: (preview) => set({ wizard: "full", wizardPreview: preview }),
  closeWizard: () => set({ wizard: null, wizardPreview: null }),
  applyWizard: async (answers) => {
    const install = await api.applyInstallWizard(answers);
    set({ wizard: null });
    if (install) await get().startUpdate({ skipWizard: true });
    else await get().refreshBuild();
  },
  requires: null,
  refreshRequires: async () => {
    try {
      set({ requires: await api.requires() });
    } catch (e) {
      set({ requires: [], error: String(e) });
    }
  },
  startRequiresInstall: async () => {
    set({ progress: noProgress });
    try {
      await api.startRequiresInstall();
    } catch (e) {
      set({ progress: null, error: String(e) });
    }
  },
  startMo2Setup: async (dir) => {
    set({ progress: noProgress });
    try {
      await api.startMo2Setup(dir);
    } catch (e) {
      set({ progress: null, error: String(e) });
    }
  },
  // Patches the row in place: refetching the manifest for one switch is a round trip to GitHub.
  setModEnabled: async (id, enabled) => {
    try {
      const build = get().build;
      const row = build?.mods.find((m) => m.kind === "mod" && m.id === id);
      let needsInstall = false;
      if (get().settings?.authorMode && row?.kind === "mod") await api.setUserModEnabled(row.name, enabled);
      else needsInstall = await api.setModEnabled(id, enabled);
      if (needsInstall) {
        await get().refreshBuild();
        await get().startUpdate();
        return;
      }
      const undoStatus = await api.modlistUndoStatus().catch(() => get().undoStatus);
      if (build) {
        set({
          build: { ...build, mods: build.mods.map((m) => (m.kind === "mod" && m.id === id ? { ...m, enabled } : m)) },
          undoStatus,
        });
      } else {
        set({ undoStatus });
      }
      await get().refreshStatus();
    } catch (e) {
      set({ error: String(e) });
      // The row may be out of date (the mod changed hands in MO2 or an install): show what is there now.
      void get().refreshBuild();
      void get().refreshUserMods();
    }
  },
  verify: async () => {
    set({ verifyProgress: noProgress, verifyReport: null });
    try {
      const report = await api.verifyBuild();
      set({ verifyProgress: null, verifyReport: report });
    } catch (e) {
      set({ verifyProgress: null, error: String(e) });
    }
  },
  // Repair is an update of the marked mods; its progress shows where update progress does.
  startRepair: async (ids, base, resetSettings) => {
    set({ progress: noProgress });
    try {
      await api.startRepair(ids, base, resetSettings);
      set({ verifyReport: null, page: "mods" });
      await get().refreshStatus();
    } catch (e) {
      set({ progress: null, error: String(e) });
    }
  },
  // A rollback downloads like an update: its progress shows where update progress does.
  startRollback: async (id, folder, keepSettings) => {
    set({ progress: noProgress });
    try {
      await api.authorRollback(id, folder, keepSettings);
      set({ verifyReport: null });
      await get().refreshStatus();
    } catch (e) {
      set({ progress: null, error: String(e) });
    }
  },
  // Going to a build installs it like an update; mods the last check found edited get its files again.
  startRevert: async (commit, beta) => {
    const edited = get().verifyReport?.damaged.flatMap((d) => (d.id === null ? [] : [d.id])) ?? [];
    set({ progress: noProgress });
    try {
      await api.authorRevert(commit, beta, edited);
      set({ verifyReport: null });
      await get().refreshStatus();
    } catch (e) {
      set({ progress: null, error: String(e) });
    }
  },
  startSwitch: async (commit) => {
    set({ progress: noProgress });
    try {
      await api.switchBuild(commit);
      await get().refreshStatus();
    } catch (e) {
      set({ progress: null, error: String(e) });
    }
  },
  onUpdateEvent: (e) => {
    const p = get().progress ?? noProgress;
    if (e.kind === "step") set({ progress: { ...p, step: e } });
    // Another worker's resume reports unchanged bytes; only real progress means the connection is back.
    if (e.kind === "bytes") set({ progress: { ...p, bytes: e, retry: e.done !== p.bytes?.done ? null : p.retry } });
    if (e.kind === "retry") set({ progress: { ...p, retry: { attempt: e.attempt } } });
  },
  onVerifyEvent: (e) => {
    const p = get().verifyProgress;
    if (!p) return;
    if (e.kind === "step") set({ verifyProgress: { ...p, step: e } });
    if (e.kind === "bytes") set({ verifyProgress: { ...p, bytes: e } });
  },
  onUpdateFinished: (ok, error) => {
    set({ progress: null, error: error });
    if (ok || error) void get().refreshBuild();
    else void get().refreshUserMods();
    void get().refreshStatus();
    void get().refreshRequires();
    if (ok) void get().refreshBackups();
  },
  refreshBackups: async () => {
    try {
      set({ backups: await api.backupList() });
    } catch (e) {
      set({ error: String(e) });
    }
  },
  startBackupCreate: async (name, scope) => {
    set({ backupProgress: noProgress, backupAction: "create", error: null });
    try {
      await api.backupCreate(name, scope);
      await get().refreshStatus();
    } catch (e) {
      set({ backupProgress: null, backupAction: null, error: String(e) });
    }
  },
  startBackupRestore: async (id, backupBefore) => {
    set({ backupProgress: noProgress, backupAction: "restore", error: null });
    try {
      await api.backupRestore(id, backupBefore);
      await get().refreshStatus();
    } catch (e) {
      set({ backupProgress: null, backupAction: null, error: String(e) });
    }
  },
  deleteBackup: async (id) => {
    try {
      await api.backupDelete(id);
      await get().refreshBackups();
    } catch (e) {
      set({ error: String(e) });
    }
  },
  onBackupEvent: (e) => {
    const p = get().backupProgress ?? noProgress;
    if (e.kind === "step") set({ backupProgress: { ...p, step: e } });
    if (e.kind === "bytes") set({ backupProgress: { ...p, bytes: e } });
  },
  onBackupFinished: (f) => {
    set({
      backupProgress: null,
      backupAction: null,
      error: f.error,
      notice: f.ok ? (f.action === "restore" ? "Бекап восстановлен" : "Бекап создан") : get().notice,
    });
    void get().refreshBackups();
    void get().refreshStatus();
    if (f.ok && f.action === "restore") {
      void get().refreshLocalMods();
      void get().refreshBuild();
    }
  },
  run: async (action) => {
    try {
      await action();
    } catch (e) {
      set({ error: String(e) });
    }
  },
  // Silent: an unreachable update server must not greet the player with an error.
  checkLauncherUpdate: async () => {
    try {
      set({ launcherUpdate: await api.checkLauncherUpdate() });
    } catch {
      set({ launcherUpdate: null });
    }
  },
  refreshBuilt: async () => {
    try {
      set({ built: await api.authorBuilt() });
    } catch (e) {
      set({ error: String(e) });
    }
  },
  startAuthorJob: async (job, start) => {
    set({ authorRun: { job, progress: noProgress, log: [] }, published: null });
    try {
      await start();
    } catch (e) {
      set({ authorRun: null, error: String(e) });
    }
  },
  onAuthorEvent: (e) => {
    const run = get().authorRun;
    if (e.kind === "finished") {
      set({ authorRun: null, error: e.error });
      if (e.job === "build") void get().refreshBuilt();
      if (e.job === "publish" && e.ok) {
        set({ built: null, published: get().built?.version ?? "", verifyReport: null });
        void get().refreshBuild();
        void get().refreshStatus();
      }
      return;
    }
    if (!run) return;
    if (e.kind === "step") set({ authorRun: { ...run, progress: { ...run.progress, step: e, bytes: e.label === run.progress.step?.label ? run.progress.bytes : null } } });
    if (e.kind === "bytes") set({ authorRun: { ...run, progress: { ...run.progress, bytes: e } } });
    if (e.kind === "log") set({ authorRun: { ...run, log: [...run.log, e.line].slice(-AUTHOR_LOG_LINES) } });
  },
  // Local only: the account check and what the last update check knew. Asking Nexus is `checkNexus`.
  refreshNexus: async () => {
    try {
      const [nexus, jobs, webQueue] = await Promise.all([api.nexusStatus(), api.nexusJobs(), api.nexusWebQueue()]);
      set({ nexus, nexusJobs: jobs, nexusWebQueue: webQueue });
    } catch (e) {
      set({ error: String(e) });
    }
    try {
      set({ nexusUpdates: await api.nexusUpdates() });
    } catch {
      // No installed build yet: nothing to track.
      set({ nexusUpdates: null });
    }
  },
  checkNexus: async (force) => {
    set({ nexusChecking: { done: 0, total: 0 } });
    try {
      const view = await api.nexusCheck(force);
      if (view) set({ nexusUpdates: view });
    } catch (e) {
      set({ error: String(e) });
    } finally {
      set({ nexusChecking: null });
    }
  },
  // Both keep their errors to themselves (`buildError`, no launcher update): a timed check never pops up a toast.
  checkUpdates: async () => {
    if (get().updatesChecking) return;
    set({ updatesChecking: true });
    await Promise.all([activeInstance(get().settings)?.modpack ? get().refreshBuild() : null, get().checkLauncherUpdate(), get().refreshRequires()]);
    const at = Date.now();
    set({ updatesChecking: false, lastCheck: at });
    try {
      localStorage.setItem(LAST_CHECK_KEY, String(at));
    } catch {
      // Without storage the next start just checks again.
    }
  },
  onNexusJob: (job) => {
    const jobs = get().nexusJobs;
    const was = jobs.find((j) => j.id === job.id)?.state.kind;
    set({ nexusJobs: jobs.some((j) => j.id === job.id) ? jobs.map((j) => (j.id === job.id ? job : j)) : [...jobs, job] });
    // The player just clicked "Mod Manager Download": the installer's questions come up by themselves.
    const open = get().fomodJob === null && get().rootJob === null;
    if (job.state.kind === "choosing" && was !== "choosing" && open) set({ fomodJob: job.id });
    if (job.state.kind === "choosingRoot" && was !== "choosingRoot" && open) set({ rootJob: job.id });
    // The downloads panel is usually closed: a failure says so itself, the panel keeps it until cleared.
    if (job.state.kind === "failed" && was !== "failed") set({ error: `«${job.title ?? "Загрузка"}»: ${job.state.error}` });
    if (job.state.kind === "done" && was !== "done") {
      void get().refreshDownloads();
      void get().refreshUserMods();
      const missing = job.needs.filter((n) => n.modId !== null);
      if (missing.length > 0) {
        const names = missing.map((n) => (n.disabled ? `${n.name} (выключен)` : n.name)).join(", ");
        set({ notice: `«${job.title ?? "Мод"}» требует: ${names}. Без них мод может не работать.` });
      }
    }
  },
  setFomodJob: (id) => set({ fomodJob: id }),
  setRootJob: (id) => set({ rootJob: id }),
  // Quiet: without an installed build there is no downloads folder or list to show.
  refreshDownloads: async () => {
    try {
      set({ downloads: await api.downloadsRecent() });
    } catch {
      set({ downloads: [] });
    }
  },
  refreshUserMods: async () => {
    const [userMods, overwrite, undoStatus] = await Promise.all([
      api.userMods().catch(() => []),
      api.overwriteInfo().catch(() => null),
      api.modlistUndoStatus().catch(() => ({ undo: null, redo: null })),
    ]);
    set({ userMods, overwrite, undoStatus });
  },
  refreshLocalMods: async () => {
    const [buildRes, userMods, overwrite, undoStatus] = await Promise.all([
      api.localBuild().then(
        (b) => ({ ok: true as const, build: b }),
        () => ({ ok: false as const }),
      ),
      api.userMods().catch(() => [] as UserRow[]),
      api.overwriteInfo().catch(() => null),
      api.modlistUndoStatus().catch(() => ({ undo: null, redo: null })),
    ]);
    if (buildRes.ok) {
      set((s) => ({
        build: buildRes.build ?? (activeInstance(s.settings)?.modpack ? s.build : null),
        buildError: buildRes.build ? null : s.buildError,
        userMods,
        overwrite,
        undoStatus,
      }));
    } else {
      set({ userMods, overwrite, undoStatus });
    }
  },
  undoModlist: async () => {
    if (get().undoBusy) return;
    set({ undoBusy: true });
    try {
      const res = await api.modlistUndo();
      set({ undoStatus: res.status });
      if (res.label) {
        await get().refreshLocalMods();
        void get().refreshStatus();
        set({ info: `Отменено: ${res.label}` });
      }
    } catch (e) {
      set({ error: String(e) });
    } finally {
      set({ undoBusy: false });
    }
  },
  redoModlist: async () => {
    if (get().undoBusy) return;
    set({ undoBusy: true });
    try {
      const res = await api.modlistRedo();
      set({ undoStatus: res.status });
      if (res.label) {
        await get().refreshLocalMods();
        void get().refreshStatus();
        set({ info: `Повторено: ${res.label}` });
      }
    } catch (e) {
      set({ error: String(e) });
    } finally {
      set({ undoBusy: false });
    }
  },
  installArchive: async (file, after) => {
    // As in MO2, every install asks for the mod's name first. Unknown target (unreadable archive, no build, a core
    // build mod): nothing to ask, the install itself reports why.
    const target = await api.archiveTarget(file).catch(() => null);
    if (target) {
      set({ installAsks: [...get().installAsks, { file, after, target }] });
      return;
    }
    try {
      await api.installArchive(file, after);
    } catch (e) {
      set({ error: String(e) });
    }
  },
  answerInstall: (name) => {
    const [ask, ...rest] = get().installAsks;
    set({ installAsks: rest });
    if (!ask || name === null) return;
    // The installed mod's own name keeps the archive's target: it goes over that mod.
    const named = name === ask.target.replaces ? null : name;
    void api.installArchive(ask.file, ask.after, named).catch((e) => set({ error: String(e) }));
  },
  refreshGames: async () => {
    try {
      set({ games: await api.games() });
    } catch (e) {
      set({ error: String(e) });
    }
  },
  selectGame: async (id) => {
    const ok = await get().switchInstance(() => api.gameSelect(id));
    if (ok) void get().refreshGames();
    return ok;
  },
  removeGame: async (id) => {
    const ok = await get().switchInstance(() => api.gameRemove(id));
    if (ok) void get().refreshGames();
    return ok;
  },
  switchInstance: async (op) => {
    try {
      await op();
    } catch (e) {
      set({ error: String(e) });
      return false;
    }
    set({ build: null, buildError: null, verifyReport: null, nexusUpdates: null, requires: null, backups: null });
    await get().refreshStatus();
    void get().refreshBuild();
    void get().refreshNexus();
    void get().refreshDownloads();
    return true;
  },
  clearError: () => set({ error: null }),
}));

const LAST_CHECK_KEY = "lyno.lastUpdateCheck";

function readLastCheck(): number | null {
  try {
    return Number(localStorage.getItem(LAST_CHECK_KEY)) || null;
  } catch {
    return null;
  }
}

/** A timed update check is due: the interval passed since the last one, also across restarts. */
export function checkDue(hours: number, last: number | null): boolean {
  return hours > 0 && (last === null || Date.now() - last >= hours * 3_600_000);
}

/** The active instance; none before the first setup. */
export function activeInstance(settings: Settings | null): InstanceEntry | null {
  return settings?.instances.find((i) => i.dir === settings.instanceDir) ?? null;
}

export interface InstallAsk {
  file: string;
  after: string | null;
  target: ArchiveTarget;
}

export function isJobActive(job: NexusJob): boolean {
  return !["done", "failed", "cancelled"].includes(job.state.kind);
}

export type ModsFocus = { kind: "mod"; name: string } | { kind: "updates" };

export function modsLockReason(s: Pick<AppStore, "progress" | "backupProgress" | "status">): string | null {
  if (s.progress) return "Дождитесь окончания обновления";
  if (s.backupProgress || s.status?.backingUp) return "Дождитесь окончания резервного копирования";
  if (s.status?.gameRunning || s.status?.mo2Running) return "Закройте игру и Mod Organizer 2, чтобы включать и выключать моды";
  return null;
}

/** The pending update only downloads damaged files again, the version stays the same. */
export function isRepairOnly(build: BuildInfo | null): boolean {
  return !!build && build.repairs > 0 && build.installedVersion === build.latestVersion;
}

/** What the main button should do right now; "setup": no MO2 to start yet. */
export type PrimaryAction = "loading" | "setup" | "game" | "install" | "updating" | "play" | "running";

/** A newer build is never forced: "Play" stays, the update is offered by the notice. */
export function primaryAction(status: Status | null, build: BuildInfo | null, updating: boolean, settings: Settings | null): PrimaryAction {
  if (!status || !settings) return "loading";
  if (updating || status.updating) return "updating";
  if (status.gameRunning) return "running";
  const instance = activeInstance(settings);
  if (!instance || (!instance.modpack && !status.mo2Installed)) return "setup";
  if (instance.modpack && (!status.installedVersion || !status.mo2Installed)) return build ? "install" : "loading";
  if (!status.gameFound) return "game";
  return "play";
}
