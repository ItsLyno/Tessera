import { getVersion } from "@tauri-apps/api/app";
import { convertFileSrc, invoke, isTauri } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { open as tauriOpen } from "@tauri-apps/plugin-dialog";
import { openUrl as tauriOpenUrl } from "@tauri-apps/plugin-opener";
import { mock } from "./mock";

export interface InstanceEntry {
  name: string;
  dir: string;
  /** Id of the game its MO2 manages. */
  game: string;
  /** The release manifest of the build installed and updated here; null: the player's own MO2. */
  modpack: string | null;
}

export type AutoInstallMode = "off" | "newOnly" | "replaceUpdates";

export type BackupScope = "full" | "userAndConfig" | "configOnly";
export type BackupTrigger = "manual" | "autoUpdate" | "autoSwitch" | "autoBeforeRestore";

export interface BackupSettings {
  autoBeforeUpdate: boolean;
  autoScope: BackupScope;
  autoKeep: number;
}

export const DEFAULT_BACKUP_SETTINGS: BackupSettings = {
  autoBeforeUpdate: true,
  autoScope: "full",
  autoKeep: 3,
};

export interface Settings {
  /** Id of the game the launcher shows. */
  activeGame: string;
  /** The active instance, one of `instances` of the active game; none of them before its first setup. */
  instanceDir: string;
  instances: InstanceEntry[];
  games: string[];
  /** Each game's folder, by id. */
  gameDirs: Record<string, string>;
  /** The author releases from this instance: updates and repairs are off. */
  authorMode: boolean;
  /** GitHub repository the author publishes to, owner/name. */
  /** By game id, when not the repository its manifest is in (`GameInfo.repo`). */
  authorRepos: Record<string, string>;
  /** Where builds are packed; null: release-out in the launcher's data folder. */
  authorOutDir: string | null;
  /** Automatic update checks while the launcher runs; 0: off. */
  updateCheckHours: number;
  /** Follow the beta channel: builds arrive before they are released to everyone. */
  beta: boolean;
  autoInstall: Record<string, AutoInstallMode>;
  backup?: Record<string, BackupSettings>;
  /** Manifests of builds the player added to the library by link. */
  libraryUrls?: string[];
}

export function backupSettings(s: Settings): BackupSettings {
  const cfg = s.backup?.[s.activeGame];
  if (!cfg) return DEFAULT_BACKUP_SETTINGS;
  return {
    autoBeforeUpdate: cfg.autoBeforeUpdate ?? DEFAULT_BACKUP_SETTINGS.autoBeforeUpdate,
    autoScope: cfg.autoScope ?? DEFAULT_BACKUP_SETTINGS.autoScope,
    autoKeep: cfg.autoKeep ?? DEFAULT_BACKUP_SETTINGS.autoKeep,
  };
}

export function setBackupSettings(s: Settings, cfg: BackupSettings): Pick<Settings, "backup"> {
  return { backup: { ...(s.backup ?? {}), [s.activeGame]: cfg } };
}

export function autoInstallMode(s: Settings): AutoInstallMode {
  return s.autoInstall?.[s.activeGame] ?? "off";
}

export function setAutoInstallMode(s: Settings, mode: AutoInstallMode): Pick<Settings, "autoInstall"> {
  const { [s.activeGame]: _, ...others } = s.autoInstall ?? {};
  return { autoInstall: mode === "off" ? others : { ...others, [s.activeGame]: mode } };
}

export function gameDir(s: Settings): string | null {
  return s.gameDirs[s.activeGame] ?? null;
}

export function setGameDir(s: Settings, dir: string | null): Pick<Settings, "gameDirs"> {
  const { [s.activeGame]: _, ...others } = s.gameDirs;
  return { gameDirs: dir ? { ...others, [s.activeGame]: dir } : others };
}

export interface Status {
  mo2Installed: boolean;
  gameDir: string | null;
  gameFound: boolean;
  installedVersion: string | null;
  modsTotal: number;
  modsEnabled: number;
  gameRunning: boolean;
  /** Unix seconds the game process started at. */
  gameStarted: number | null;
  mo2Running: boolean;
  updating: boolean;
  backingUp: boolean;
  /** Patch of the player's Cyberpunk2077.exe. */
  gamePatch: string | null;
  /** The installed build was made for another patch. */
  gameMismatch: GameMismatch | null;
  /** The installed build has a Coop mod set: the author's, the same for every player. */
  coopAvailable: boolean;
  /** Coop is the active profile: the list and the game start work with it, and the list is not changed. */
  coopActive: boolean;
}

export interface GameMismatch {
  /** The build's patch. */
  expected: string;
  /** The player's; null when the exe's version doesn't read as a patch. */
  found: string | null;
  /** The game is newer than the build; null: unknown. */
  newer: boolean | null;
}

/** An enabled mod's files other mods ship too (`conflicts::scan`). */
export interface ModConflicts {
  /** Folder under mods/, or OVERWRITE. */
  modFolder: string;
  /** Its files the game gets though lower mods have them, by the mod they hide; nearest first. */
  wins: Overlap[];
  /** Its files a higher mod hides, by the mod whose file the game gets; nearest first. */
  loses: Overlap[];
  files: number;
  lost: number;
}

export interface Overlap {
  modFolder: string;
  files: string[];
}

export interface Conflicts {
  /** Mods with any conflict, lowest priority first, OVERWRITE last. */
  mods: string[];
  files: ModConflicts[];
  archives: ArchiveConflicts[];
  /** How the game orders archive/pc/mod/*.archive: the first loaded wins a resource. */
  archiveOrder: "alphabetical" | "mo2" | "mo2Reversed";
  /** File names of the archives sharing any resource, in the order the game loads them. */
  archiveLoad: string[];
}

/** A mod's .archive files replacing the same resources as other mods' archives. */
export interface ArchiveConflicts {
  modFolder: string;
  /** Resources the game takes from this mod's archive. */
  wins: ArchiveOverlap[];
  /** Resources of this mod's archive the game takes from the other one. */
  loses: ArchiveOverlap[];
  /** Its archives losing every resource. */
  dead: string[];
}

export interface ArchiveOverlap {
  /** This mod's archive file name. */
  archive: string;
  modFolder: string;
  /** The other mod's archive file name. */
  other: string;
  /** Path hashes, decimal (archives keep no names). */
  resources: string[];
}

/** `conflicts::OVERWRITE`: MO2's overwrite/, above every mod. */
export const OVERWRITE = "<overwrite>";

/** Errors the frameworks logged in the game's last run. */
export interface RunReport {
  /** redscript didn't compile: no script mod worked. */
  scriptsFailed: boolean;
  problems: RunProblem[];
}

export interface RunProblem {
  severity: "error" | "warning";
  /** The first message without timestamps and the game folder. */
  title: string;
  /** What it usually means and what to do, for known messages. */
  hint: string | null;
  /** redscript, RED4ext, CET, a RED4ext plugin or "CET: <mod>". */
  source: string;
  /** Relative to overwrite/, as readOverwriteLog takes it. */
  log: string;
  /** The mod the errors point at. */
  modFolder: string | null;
  samples: string[];
  count: number;
  /** The same error in another run: what "don't show again" remembers. */
  key: string;
}

/** A snapshot of the profile's mod list, taken before the launcher changed it. */
export interface HistoryRow {
  /** When it was taken, ms since epoch. */
  id: number;
  /** The change that came after it. */
  label: string;
  /** Changes right after that one, merged into it. */
  more: number;
  build: string | null;
  diff: { switched: number; off: number; gone: number; moved: boolean };
  /** Why it can't come back. */
  blocked: string | null;
}

export interface UndoStatus {
  undo: string | null;
  redo: string | null;
}

export interface UndoResult {
  label: string | null;
  status: UndoStatus;
}

export type BisectCheck = "full" | "control" | "split" | "verify";
export type BisectVerdict = "bug" | "clean" | "skip";
export type BisectOutcome =
  | { kind: "found"; mods: string[] }
  | { kind: "notMods" }
  | { kind: "clear" }
  | { kind: "unclear"; mods: string[] };
export type BisectPhase =
  | { kind: "mods" }
  | { kind: "categories" }
  | { kind: "categoryMods"; categories: string[] };

export interface BisectView {
  total: number;
  suspects: number;
  kept: string[];
  enabled: string[];
  check: BisectCheck | null;
  step: number;
  stepsLeft: number;
  outcome: BisectOutcome | null;
  off: string[];
  canBack: boolean;
  benchmark: boolean;
  fps: { full: number | null; clean: number | null; last: number | null };
  detectedFps: number | null;
  phase: BisectPhase;
  categoriesTotal: number;
  enabledCategories: string[];
}

export interface BisectStatus {
  session: BisectView | null;
  benchmark: boolean;
  candidates: string[];
  categoryCount: number;
}

export interface ChangelogEntry {
  version: string;
  date?: string;
  notes: string[];
}

export type ModRow =
  | { kind: "separator"; title: string; color: string | null }
  | {
      kind: "mod";
      id: string;
      name: string;
      title: string | null;
      version: string | null;
      author: string | null;
      nexusUrl: string | null;
      /** For an installed optional mod, the player's choice. */
      enabled: boolean;
      /** The player may switch it on or off; false for core mods (frameworks, libraries). */
      optional: boolean;
      description: string | null;
      requires: string[];
      size: number;
      outdated: boolean;
      installed: boolean;
      /** Changed by the last update (see `BuildInfo.lastUpdate`). */
      recent: "added" | "updated" | null;
      /** Marked for repair; the next update downloads it again. */
      damaged: boolean;
      /** An optional mod the player removed: updates leave it out until they bring it back. */
      removed: boolean;
      /** In the installed build: the author can take back their edits (`authorRollback`). False for a mod of the next release. */
      published: boolean;
    };

export interface AuthorMetadata {
  id: string;
  title: string;
  author: string;
  description: string;
  core: boolean;
  requires: string[];
}
export interface MetadataRow { folder: string; metadata: AuthorMetadata }

export interface LastUpdate {
  from: string;
  to: string;
  /** Folder names of mods the update removed. */
  removed: string[];
  /** The player's copies of mods the update brought into the build: switched off, still on disk. */
  ownCopies: OwnCopy[];
}

export interface OwnCopy {
  /** The build mod. */
  id: string;
  title: string;
  /** The player may switch the build's off and keep theirs. */
  optional: boolean;
  /** The player's folder. */
  folder: string;
  /** It had the build mod's folder name and was renamed to make way. */
  renamedFrom: string | null;
}

export interface BackupSummary {
  id: number;
  name: string;
  game: string;
  instanceName: string;
  instanceDir: string;
  buildVersion: string | null;
  scope: BackupScope;
  trigger: BackupTrigger;
  createdAt: number;
  totalFiles: number;
  totalBytes: number;
  storedBytes: number;
  modsCount: number;
}

export interface BackupList {
  backups: BackupSummary[];
  storeBytes: number;
  storeDir: string;
}

export interface GcReport {
  removedBlobs: number;
  freedBytes: number;
}

export type BackupEvent =
  | { kind: "step"; index: number; total: number; label: string }
  | { kind: "bytes"; done: number; total: number }
  | { kind: "done" };

export interface BackupFinished {
  ok: boolean;
  action: "create" | "restore";
  error: string | null;
}

export type Folder = "instance" | "game" | "saves" | "logs" | "downloads" | "overwrite" | "plugins" | "backups";

export interface BuildInfo {
  name: string;
  latestVersion: string;
  installedVersion: string | null;
  gameVersion: string;
  changelog: ChangelogEntry[];
  mods: ModRow[];
  upToDate: boolean;
  changes: number;
  /** Of `changes`: damaged mods and MO2 itself to download again. */
  repairs: number;
  downloadSize: number;
  /** Of downloadSize: already downloaded by an interrupted update. */
  downloaded: number;
  online: boolean;
  lastUpdate: LastUpdate | null;
  /** The build's install wizard; null without one and in author mode. */
  setup: SetupInfo | null;
  /** The build's card in the library. */
  about: About | null;
}

export interface About {
  description?: string | null;
  author?: string | null;
  cover?: string | null;
}

export type SetupPick = "one" | "many";
export interface SetupChoice {
  id: string;
  title: string;
  description?: string;
  /** File name among the setup's pictures. */
  image?: string | null;
  /** Mod ids it turns on; none for "without". */
  mods: string[];
  default?: boolean;
}
export interface SetupQuestion {
  id: string;
  title: string;
  description?: string;
  pick: SetupPick;
  choices: SetupChoice[];
}
export type SetupItem = ({ kind: "question" } & SetupQuestion) | { kind: "fomod"; modId: string };
export interface SetupPage {
  title: string;
  description?: string;
  items: SetupItem[];
}
/** Question id → choice ids. */
export type SetupAnswers = Record<string, string[]>;
export interface SetupPreset {
  name: string;
  description?: string;
  image?: string | null;
  answers: SetupAnswers;
}
export interface Setup {
  pages: SetupPage[];
  presets?: SetupPreset[];
}
export interface Answers {
  questions: SetupAnswers;
  /** FOMOD choices by mod id, as `wizardFomodChoice` encodes them. */
  fomod?: Record<string, string>;
}
export interface SetupInfo {
  setup: Setup;
  answers: Answers;
  /** Question ids and FOMOD mod ids the installed build didn't ask: the update asks about them. */
  pending: string[];
}

export interface GameInstall {
  path: string;
  store: string;
}

export interface GameInfo {
  id: string;
  name: string;
  /** The exe, from the game's folder, with `/`. */
  exe: string;
  /** `data:` URL; null: initials instead. */
  cover: string | null;
  /** `#rrggbb`; null: the launcher's own. */
  accent: string | null;
  /** Its folder: the one set, else the first found. */
  dir: string | null;
  /** Where it was found; null for a folder set by hand. */
  store: string | null;
  instances: number;
  /** Loaded from this folder of `plugins/`; null: built in. */
  plugin: string | null;
  /** The GitHub repository its modpack is published to. */
  repo: string | null;
  /** The name of the game's modpack, the build the launcher installs for it; null: none. */
  modpack: string | null;
  requires: string[];
}

export interface RequireInfo {
  name: string;
  github: string;
  installed: string | null;
  latest: string | null;
  manual: boolean;
}

export interface PluginError {
  dir: string;
  message: string;
}

export interface Games {
  /** Games on this machine first. */
  games: GameInfo[];
  errors: PluginError[];
}

export interface ProfileRow {
  name: string;
  active: boolean;
}

/** A build is one entry: its profile and Coop are the launcher's, Coop is switched next to Play. */
export interface BuildInstance {
  kind: "build";
  name: string;
  dir: string;
  active: boolean;
  installed: boolean;
}

export interface OwnInstance {
  kind: "own";
  name: string;
  dir: string;
  active: boolean;
  profiles: ProfileRow[];
}

export type InstanceProfiles = BuildInstance | OwnInstance;

export type UpdateEvent =
  | { kind: "step"; index: number; total: number; label: string }
  | { kind: "bytes"; done: number; total: number }
  /** Connection lost; downloads retry on their own. Cleared by the next progress. */
  | { kind: "retry"; attempt: number; delaySecs: number; error: string }
  | { kind: "done" };

export interface UpdateFinished {
  ok: boolean;
  error: string | null;
}

export interface Files {
  count: number;
  /** The first few paths. */
  sample: string[];
}

export type Problem =
  | { kind: "missingFolder" }
  /** Installed by an older launcher, no per-file record: changed settings can't be told from damage. */
  | { kind: "changed" }
  | { kind: "files"; missing: Files; changed: Files; added: Files };

export interface Damaged {
  /** Manifest mod id; null for MO2 and its config (the base package). */
  id: string | null;
  folder: string;
  problem: Problem;
}

export interface Customized {
  id: string;
  folder: string;
  files: Files;
}

export interface VerifyReport {
  checked: number;
  damaged: Damaged[];
  /** Mods with settings files the player changed: not damage, a repair keeps them. */
  customized: Customized[];
}

/** The author's mod list against the installed build. Folder names. */
export interface Pending {
  added: string[];
  removed: string[];
  /** [old, new] folder names of the same mod. */
  renamed: [string, string][];
  /** Switched on or off: the build ships the author's state as the default. */
  toggled: string[];
  metadata: string[];
  reordered: boolean;
  /** Separators new to the build, renamed or recolored: titles. */
  separators: string[];
  /** Under LYNO USER MODS: not shipped. */
  personal: string[];
}

export type Secret = "githubToken" | "nexusKey";

export interface SecretsStatus {
  github: boolean;
  nexus: boolean;
}

export interface BuiltRelease {
  version: string;
  gameVersion: string;
  notes: string[];
  /** New or changed packages. Empty when `restored`. */
  repacked: {
    name: string;
    changed: boolean;
    size: number;
    /** Against the published package; null for a new mod, the base, or a mod without a file record. */
    files: { changed: Files; added: Files; missing: Files; settings: Files } | null;
  }[];
  uploadSize: number;
  mods: number;
  warnings: string[];
  /** Read back after a restart: only the version and notes are known. */
  restored: boolean;
}

export interface PublishedBuild {
  version: string;
  commit: string;
  /** Only the beta channel got it: its manifest is the beta one. */
  beta: boolean;
}

export interface Versions {
  /** The instance went back from this published version: the next release brings players back too. */
  revertedFrom: string | null;
  /** Builds to go to, newest first, the installed one too: it undoes the changes since it. Empty without a GitHub token. */
  builds: PublishedBuild[];
}

export type AuthorJob = "build" | "publish" | "promote";

/** Versions the two channels hold now; null: nothing there yet. */
export interface Channels {
  beta: string | null;
  release: string | null;
}

export type AuthorEvent =
  | { kind: "step"; index: number; total: number; label: string }
  | { kind: "bytes"; done: number; total: number }
  | { kind: "log"; line: string }
  | { kind: "finished"; job: AuthorJob; ok: boolean; error: string | null };

export interface NexusUser {
  name: string;
  /** Premium accounts get download links from the API; free ones only via "Mod Manager Download" on the site. */
  premium: boolean;
}

export type CatalogSort = "endorsements" | "updated" | "created";

export type CatalogPeriod = "day" | "week" | "month" | "year";

export interface CatalogQuery {
  text: string;
  sort: CatalogSort;
  adult: boolean;
  offset: number;
  category: string | null;
  author: string | null;
  tags: string[];
  period: CatalogPeriod | null;
  hideAi: boolean;
  hideTranslations: boolean;
}

export interface Facet {
  name: string;
  count: number;
}

export interface CatalogFacets {
  categories: Facet[];
  tags: Facet[];
}

export interface CatalogMod {
  modId: number;
  name: string;
  summary: string;
  version: string | null;
  category: string | null;
  author: string;
  downloads: number;
  endorsements: number;
  createdAt: string;
  updatedAt: string;
  adult: boolean;
  thumbnail: string | null;
  picture: string | null;
  pageUrl: string;
  filesUrl: string;
}

export interface ModCard {
  modId: number;
  summary: string | null;
  cover: string | null;
}

export interface CatalogPage {
  game: string;
  total: number;
  mods: CatalogMod[];
}

export type CollectionSort = "downloads" | "endorsements" | "updated";

export interface CollectionQuery {
  text: string;
  sort: CollectionSort;
  adult: boolean;
  offset: number;
}

export interface LibraryBuild {
  id: string;
  name: string;
  author: string;
  summary: string;
  image: string | null;
  version: string | null;
  gameVersion: string | null;
  mods: number | null;
  size: number | null;
  adult: boolean;
  endorsements: number | null;
  downloads: number | null;
  updatedAt: string;
  url: string;
  tags: string[];
}

export interface TesseraBuild extends LibraryBuild {
  manifest: string;
  game: string;
  /** In the launcher's list of checked builds. */
  verified: boolean;
  /** Added by the player by link: they may take it out of the list. */
  own: boolean;
  installed: boolean;
}

export interface FailedBuild {
  manifest: string;
  verified: boolean;
  error: string;
}

export interface TesseraView {
  builds: TesseraBuild[];
  failed: FailedBuild[];
  /** The list of checked builds didn't load: only the player's own are shown. */
  registryUnavailable: boolean;
}

export interface LibraryPage {
  total: number;
  builds: LibraryBuild[];
}

export interface CatalogFile {
  file_id: number;
  name: string;
  version: string | null;
  category_name: string | null;
  file_name: string;
  size_in_bytes: number | null;
  size_kb: number | null;
  uploaded_timestamp: number;
}

export type RequirementState =
  | { kind: "installed"; folder: string }
  | { kind: "disabled"; folder: string }
  | { kind: "missing" }
  | { kind: "external" };

export interface CatalogRequirement {
  modId: number | null;
  name: string;
  url: string;
  notes: string;
  state: RequirementState;
}

export interface CatalogDetails {
  modInfo: CatalogMod | null;
  description: string;
  files: CatalogFile[];
  requirements: CatalogRequirement[];
}

export interface ResolveMod {
  modId: number;
  title: string;
}

export interface WebDownloadItem {
  game: string;
  modId: number;
  fileId: number | null;
  title: string;
  install?: boolean;
}

export type FileDownload = WebDownloadItem & { fileId: number };

export interface NxmHandler {
  /** Registering is possible here (Windows). */
  supported: boolean;
  ours: boolean;
  /** Program that opens nxm links now, when not the launcher (nxmhandler.exe of MO2, Vortex.exe). */
  other: string | null;
}

export interface NexusStatus {
  keySaved: boolean;
  account: NexusUser | null;
  /** The saved key could not be checked or no longer works. */
  accountError: string | null;
  /** "Log in with Nexus" is available. */
  sso: boolean;
  handler: NxmHandler;
}

export interface NewFile {
  fileId: number;
  name: string;
  fileName: string;
  size: number | null;
}

export type ModStatus =
  | { kind: "unknown" }
  | { kind: "upToDate" }
  /** file: null when Nexus doesn't say which file replaces the installed one. */
  | { kind: "update"; file: NewFile | null; version: string | null }
  | { kind: "unavailable" };

export interface ModUpdateRow {
  folder: string;
  game: string;
  modId: number;
  version: string | null;
  /** Under LYNO USER MODS. */
  personal: boolean;
  /** Installed by the build. */
  managed: boolean;
  /** The player's own mod, or any mod in author mode. */
  canUpdate: boolean;
  status: ModStatus;
  /** Files tab on Nexus, at the new file when known. */
  pageUrl: string;
  /** Requirements on its Nexus page the list doesn't meet; empty for a disabled mod. */
  needs: Need[];
}

/** A requirement on a mod's Nexus page that no enabled mod meets. Authors fill these loosely: advice, not a block. */
export interface Need {
  /** A mod of the same game on Nexus; null: a tool or another site, which the launcher can't check. */
  modId: number | null;
  name: string;
  url: string;
  notes: string;
  /** The required mod is installed, but this folder of it is disabled. */
  disabled: string | null;
}

/** Requests left on the Nexus account: a daily allowance, then an hourly one once it is spent. */
export interface RateLimit {
  daily: number | null;
  hourly: number | null;
  dailyLimit: number | null;
  hourlyLimit: number | null;
}

export interface UpdatesView {
  mods: ModUpdateRow[];
  /** Mods without a Nexus page in meta.ini. */
  untracked: string[];
  /** Unix seconds of the oldest check; null when some mod was never checked. */
  checkedAt: number | null;
  rateLimit: RateLimit | null;
}

export type Mo2Reason = "fomod" | "format" | "layout";

export type Outcome =
  | { kind: "installed"; folder: string }
  /** In MO2's downloads until the player drags it onto the list; `replaces`: the installed mod it is another version of. */
  | { kind: "downloaded"; replaces: string | null }
  /** Not an archive the launcher reads: left in MO2's downloads. */
  | { kind: "mo2"; reason: Mo2Reason }
  /** The rest park the job ("waitingMo2", "choosingRoot", "choosing") and never show as done. */
  | { kind: "deferred" }
  | { kind: "manual" }
  | { kind: "fomod" };

export type JobState =
  | { kind: "queued" }
  | { kind: "downloading"; done: number; total: number }
  | { kind: "retry"; attempt: number; delaySecs: number; error: string }
  | { kind: "waiting" }
  /** MO2 or the game is running: installs by itself once they close. */
  | { kind: "waitingMo2" }
  | { kind: "installing" }
  /** No rule recognizes the archive: the player picks the mod's folder (`installRoots`). */
  | { kind: "choosingRoot" }
  /** A FOMOD installer waits for the player's choice (`nexusFomod`). */
  | { kind: "choosing" }
  | { kind: "done"; outcome: Outcome }
  | { kind: "failed"; error: string }
  | { kind: "cancelled" };

/** What installing an archive would replace, asked before the install. */
export interface ArchiveTarget {
  modName: string;
  /** Folder name of the archive as a new mod: what a separate install offers. */
  folder: string;
  version: string | null;
  /** The installed mod folder the archive goes over; `null`: a new mod. */
  replaces: string | null;
  /** That folder is an optional build mod: the player's version takes its place, updates leave it be. */
  build: boolean;
  installedVersion: string | null;
}

export interface NexusJob {
  id: number;
  /** "file": an archive from MO2's downloads or dropped from Explorer. */
  source: "nexus" | "file";
  game: string;
  modId: number;
  fileId: number;
  title: string | null;
  fileTitle: string | null;
  version: string | null;
  /** Installed mod folder this file replaces. */
  replaces: string | null;
  /** Once done: requirements on the mod's page the list doesn't meet. */
  needs: Need[];
  state: JobState;
}

/** An archive in MO2's downloads. */
export interface DownloadItem {
  fileName: string;
  size: number;
  /** Unix seconds. */
  modified: number;
  modName: string;
  fileTitle: string | null;
  version: string | null;
  modId: number;
  fileId: number;
  installed: boolean;
}

/** A folder of an archive the player may pick as the mod. */
export interface ArchiveRoot {
  /** "" for the archive itself, else "Folder/Sub/". */
  path: string;
  files: number;
  /** Has a game data folder (archive, bin, r6, red4ext…) or loose .archive files at its top. */
  valid: boolean;
}

/** The player's own mods, in MO2's order: their section (under LYNO USER MODS); among the build's only their version
 *  of a build mod, or one put there in MO2 until the next update moves it to the section. */
export type UserRow =
  | { kind: "separator"; title: string; color: string | null }
  | {
      kind: "mod";
      name: string;
      enabled: boolean;
      version: string | null;
      nexusUrl: string | null;
      /** Among the build's: under this build row (a mod's name or `<title>_separator`), "" above them all; null: in their section. */
      after: string | null;
      /** The player's version of this optional build mod (its id): "Вернуть версию сборки" puts the build's back. */
      buildId: string | null;
    };

export interface OverwriteInfo {
  files: number;
  size: number;
  runtimeFiles: number;
  runtimeSize: number;
  keepFiles: number;
  keepSize: number;
  keepSample: string[];
}

/** A `*.log` the game's frameworks wrote into overwrite/ (RED4ext, CET, redscript, TweakXL). */
export interface LogFile {
  /** Relative to overwrite/, with `/`. */
  path: string;
  size: number;
  /** Unix time, ms. */
  modified: number;
}

/** An entry of MO2's executables list. */
export interface Executable {
  title: string;
  binary: string;
}

export type GroupKind = "exactlyOne" | "atMostOne" | "atLeastOne" | "all" | "any";
export type PluginKind = "required" | "optional" | "recommended" | "notUsable" | "couldBeUsable";

export interface FomodOutline {
  name: string | null;
  /** Installer path of the main image, a key of `FomodWizard.images`. */
  image: string | null;
  steps: {
    name: string;
    groups: { name: string; kind: GroupKind; plugins: { name: string; description: string; image: string | null }[] }[];
  }[];
}

/** Picked plugins by step, group and plugin index; null for a step not seen yet (the installer's defaults). */
export type FomodSelection = (number[][] | null)[];

/** The wizard at a selection, evaluated by the launcher. */
export interface FomodState {
  /** Per step: shown with the options picked on the steps before it. */
  visible: boolean[];
  /** Per step, group and plugin. */
  kinds: PluginKind[][][];
  /** The selection with the installer's rules applied; empty for hidden steps. */
  selection: number[][][];
  /** Per step: every group has an allowed number of picks. */
  valid: boolean[];
}

export interface FomodWizard {
  outline: FomodOutline;
  /** data: URLs by installer path; images the launcher can't show are missing. */
  images: Record<string, string>;
  /** The choice of the installed version this file replaces. */
  previous: FomodSelection | null;
  state: FomodState;
}

export interface NexusHandlers {
  job: (j: NexusJob) => void;
  check: (p: { done: number; total: number }) => void;
  /** A download finished: installed mods changed. */
  changed: () => void;
  /** An nxm link arrived. */
  link: () => void;
  /** Nexus answered: requests left. */
  limits: (l: RateLimit) => void;
  webQueue: (items: WebDownloadItem[]) => void;
}

export interface FileDropHandlers {
  over: (at: { x: number; y: number }) => void;
  drop: (paths: string[], at: { x: number; y: number }) => void;
  leave: () => void;
}

export interface LauncherUpdate {
  version: string;
  currentVersion: string;
  notes: string | null;
}

export interface DefaultPaths {
  buildDir: string;
  mo2Dir: string;
}

export interface ModSwitch {
  id: string | null;
  folder: string;
  enabled: boolean;
}

export interface DeleteItem {
  id: string | null;
  folder: string;
  label?: string;
}

export const api = !import.meta.env.DEV || isTauri()
  ? {
      getSettings: () => invoke<Settings>("get_settings"),
      saveSettings: (settings: Settings) => invoke<void>("save_settings", { settings }),
      detectGames: () => invoke<GameInstall[]>("detect_games"),
      games: () => invoke<Games>("games"),
      /** Shows the game: its first instance, or none until one is set up. */
      gameSelect: (id: string) => invoke<void>("game_select", { id }),
      gameRemove: (id: string) => invoke<void>("game_remove", { id }),
      /** Copies a game plugin's folder into `plugins/`; returns the game's name. Loaded on restart. */
      pluginInstall: (dir: string) => invoke<string>("plugin_install", { dir }),
      pluginRemove: (dir: string) => invoke<void>("plugin_remove", { dir }),
      restart: () => invoke<void>("restart"),
      /** The active game's instances with their profiles. */
      profiles: () => invoke<InstanceProfiles[]>("profiles"),
      profileSelect: (dir: string, name: string) => invoke<void>("profile_select", { dir, name }),
      /** In the active instance, a player's MO2; MO2 closed. Opened at once. */
      profileCreate: (name: string, copyFrom: string | null) => invoke<void>("profile_create", { name, copyFrom }),
      profileRename: (from: string, to: string) => invoke<void>("profile_rename", { from, to }),
      profileDelete: (name: string) => invoke<void>("profile_delete", { name }),
      getStatus: () => invoke<Status>("get_status"),
      /** Null for the player's own MO2. */
      fetchBuild: () => invoke<BuildInfo | null>("fetch_build"),
      localBuild: () => invoke<BuildInfo | null>("local_build"),
      startUpdate: () => invoke<void>("start_update"),
      /** Saves the install wizard's picks; true when the build now has something to install. */
      applyInstallWizard: (answers: Answers) => invoke<boolean>("apply_install_wizard", { answers }),
      /** The pictures of the build's install wizard by file name, as `data:` URLs. */
      setupImages: () => invoke<Record<string, string>>("setup_images"),
      /** A build mod's FOMOD installer at `choice` (picked in the wizard so far), else at its current choice. */
      wizardFomod: (id: string, choice: string | null) => invoke<FomodWizard>("wizard_fomod", { id, choice }),
      wizardFomodEval: (id: string, selection: FomodSelection) => invoke<FomodState>("wizard_fomod_eval", { id, selection }),
      wizardFomodChoice: (id: string, selection: FomodSelection) => invoke<string>("wizard_fomod_choice", { id, selection }),
      cancelUpdate: () => invoke<void>("cancel_update"),
      /** Null when cancelled. */
      verifyBuild: () => invoke<VerifyReport | null>("verify_build"),
      cancelVerify: () => invoke<void>("cancel_verify"),
      startRepair: (ids: string[], base: boolean, resetSettings: boolean) =>
        invoke<void>("start_repair", { ids, base, resetSettings }),
      setModEnabled: (id: string, enabled: boolean) => invoke<boolean>("set_mod_enabled", { id, enabled }),
      removeBuildMod: (id: string) => invoke<void>("remove_build_mod", { id }),
      /** The next update installs it again. */
      restoreBuildMod: (id: string) => invoke<void>("restore_build_mod", { id }),
      authorMetadata: () => invoke<MetadataRow[]>("author_metadata"),
      authorSaveMetadata: (folder: string, metadata: AuthorMetadata) => invoke<void>("author_save_metadata", { folder, metadata }),
      /** The install wizard's draft of the next release; null before the first save. */
      authorWizard: () => invoke<Setup | null>("author_wizard"),
      authorSaveWizard: (setup: Setup) => invoke<void>("author_save_wizard", { setup }),
      /** The draft's pictures by file name, as `data:` URLs. */
      authorSetupImages: () => invoke<Record<string, string>>("author_setup_images"),
      /** A picture file as a `data:` URL, to shrink before `authorSetupSaveImage`. */
      authorSetupReadImage: (path: string) => invoke<string>("author_setup_read_image", { path }),
      /** The main picture of a mod's Nexus page as a `data:` URL. */
      authorSetupNexusImage: (game: string, modId: number) => invoke<string>("author_setup_nexus_image", { game, modId }),
      /** Stores a shrunk picture in the draft; returns its file name. */
      authorSetupSaveImage: (data: string) => invoke<string>("author_setup_save_image", { data }),
      pickImage: async () => (await tauriOpen({ filters: [{ name: "Картинки", extensions: ["png", "jpg", "jpeg", "webp"] }] })) ?? null,
      /** Mod folders installed from an archive with a FOMOD installer. */
      authorFomodMods: () => invoke<string[]>("author_fomod_mods"),
      authorChanges: () => invoke<Pending>("author_changes"),
      /** Records the published build as installed: the author has just released it from this instance. */
      authorAdopt: () => invoke<void>("author_adopt"),
      /** The installed build's version of the mod back into `folder`, as an update: `update-progress`, then `update-finished`. */
      authorRollback: (id: string, folder: string, keepSettings: boolean) =>
        invoke<void>("author_rollback", { id, folder, keepSettings }),
      authorEnable: (repo: string | null, token: string | null) => invoke<void>("author_enable", { repo, token }),
      authorSecrets: () => invoke<SecretsStatus>("author_secrets"),
      /** null forgets the secret. A GitHub token is checked before it is saved. */
      authorSetSecret: (secret: Secret, value: string | null) => invoke<void>("author_set_secret", { secret, value }),
      authorBuilt: () => invoke<BuiltRelease | null>("author_built"),
      /** Earlier released builds, newest first, without the installed one. */
      buildVersions: () => invoke<PublishedBuild[]>("build_versions"),
      /** Installs an earlier released build, as an update: `update-progress`, then `update-finished`. */
      switchBuild: (commit: string) => invoke<void>("switch_build", { commit }),
      authorVersions: () => invoke<Versions>("author_versions"),
      /** Installs an earlier build into the instance, as an update: `update-progress`, then `update-finished`. */
      authorRevert: (commit: string, beta: boolean, edited: string[]) => invoke<void>("author_revert", { commit, beta, edited }),
      /** What the build would warn about from the mod list alone, before hours of packing. */
      authorPreflight: (gameVersion: string) => invoke<string[]>("author_preflight", { gameVersion }),
      authorBuild: (version: string, gameVersion: string, notes: string[], name?: string | null, about?: About | null) =>
        invoke<void>("author_build", { version, gameVersion, notes, name: name || null, about: about ?? null }),
      authorPublish: () => invoke<void>("author_publish"),
      /** Beta → release: the manifest is copied, no part is uploaded. */
      authorPromote: () => invoke<void>("author_promote"),
      authorChannels: () => invoke<Channels>("author_channels"),
      authorCancel: () => invoke<void>("author_cancel"),
      onAuthorEvent: (handler: (e: AuthorEvent) => void): Promise<UnlistenFn> =>
        listen<AuthorEvent>("author-event", (e) => handler(e.payload)),
      openModFolder: (id: string) => invoke<void>("open_mod_folder", { id }),
      openFolder: (folder: Folder) => invoke<void>("open_folder", { folder }),
      launchGame: () => invoke<void>("launch_game", { executable: null }),
      /** Kills a hung game. */
      stopGame: () => invoke<void>("stop_game"),
      /** Once the game has closed: errors in its logs; null when none or no run was seen. */
      lastRun: () => invoke<RunReport | null>("last_run"),
      /** Enabled mods sharing files (lowest priority first, overwrite last) and archive resources. */
      modConflicts: () => invoke<Conflicts>("mod_conflicts"),
      modlistHistory: () => invoke<HistoryRow[]>("modlist_history"),
      /** Order and on/off of the snapshot back into the profile's list; needs MO2 closed. */
      modlistRestore: (id: number) => invoke<void>("modlist_restore", { id }),
      modlistUndo: () => invoke<UndoResult>("modlist_undo"),
      modlistRedo: () => invoke<UndoResult>("modlist_redo"),
      modlistUndoStatus: () => invoke<UndoStatus>("modlist_undo_status"),
      backupList: () => invoke<BackupList>("backup_list"),
      backupCreate: (name: string | null, scope: BackupScope) => invoke<void>("backup_create", { name, scope }),
      backupRestore: (id: number, backupBefore: boolean) => invoke<void>("backup_restore", { id, backupBefore }),
      backupDelete: (id: number) => invoke<GcReport>("backup_delete", { id }),
      backupCancel: () => invoke<void>("backup_cancel"),
      bisectStatus: () => invoke<BisectStatus>("bisect_status"),
      bisectStart: (benchmark: boolean, byCategory: boolean, keep: string[]) => invoke<BisectView>("bisect_start", { benchmark, byCategory, keep }),
      bisectAnswer: (verdict: BisectVerdict) => invoke<BisectView>("bisect_answer", { verdict }),
      bisectBack: () => invoke<BisectView>("bisect_back"),
      bisectNextRound: () => invoke<BisectView>("bisect_next_round"),
      bisectMeasure: (fps: number | null) => invoke<BisectView>("bisect_measure", { fps }),
      bisectFinish: (disable: boolean) => invoke<string[]>("bisect_finish", { disable }),
      /** Another of MO2's executables, by title. */
      launchExecutable: (executable: string) => invoke<void>("launch_game", { executable }),
      /** MO2's executables besides the game the play button starts. */
      executables: () => invoke<Executable[]>("executables"),
      openMo2: () => invoke<void>("open_mo2"),
      /** Path of the zip written to the desktop. */
      exportReport: () => invoke<string>("export_report"),
      launcherVersion: () => getVersion(),
      checkLauncherUpdate: () => invoke<LauncherUpdate | null>("check_launcher_update"),
      installLauncherUpdate: () => invoke<void>("install_launcher_update"),
      openUrl: (url: string) => tauriOpenUrl(url),
      nexusStatus: () => invoke<NexusStatus>("nexus_status"),
      nexusSetKey: (key: string) => invoke<NexusStatus>("nexus_set_key", { key }),
      nexusLogout: () => invoke<void>("nexus_logout"),
      nexusSsoLogin: () => invoke<NexusStatus>("nexus_sso_login"),
      nexusSsoCancel: () => invoke<void>("nexus_sso_cancel"),
      nxmRegister: () => invoke<NxmHandler>("nxm_register"),
      nxmUnregister: () => invoke<NxmHandler>("nxm_unregister"),
      /** What the last check knew, without asking Nexus. */
      nexusUpdates: () => invoke<UpdatesView>("nexus_updates"),
      /** Null when cancelled. */
      nexusCheck: (force: boolean) => invoke<UpdatesView | null>("nexus_check", { force }),
      nexusCheckCancel: () => invoke<void>("nexus_check_cancel"),
      nexusJobs: () => invoke<NexusJob[]>("nexus_jobs"),
      nexusCancelJob: (id: number) => invoke<void>("nexus_cancel_job", { id }),
      nexusClearJobs: () => invoke<void>("nexus_clear_jobs"),
      /** Premium only: downloads the file without a visit to the site. */
      nexusDownload: (game: string, modId: number, fileId: number, install = false) =>
        invoke<number>("nexus_download", { game, modId, fileId, install }),
      nexusCatalog: (query: CatalogQuery) => invoke<CatalogPage>("nexus_catalog", { query }),
      nexusCatalogFacets: (adult: boolean) => invoke<CatalogFacets>("nexus_catalog_facets", { adult }),
      nexusCatalogMod: (modId: number) => invoke<CatalogDetails>("nexus_catalog_mod", { modId }),
      nexusModCards: async (game: string, modIds: number[]): Promise<ModCard[]> => {
        const cards = await invoke<{ modId: number; summary: string | null; coverTag: string | null }[]>("nexus_mod_cards", { game, modIds });
        return cards.map(({ modId, summary, coverTag }) => ({
          modId,
          summary,
          cover: coverTag && `${convertFileSrc(`${game}.${modId}`, "modcover")}?v=${coverTag}`,
        }));
      },
      libraryCollections: (query: CollectionQuery) => invoke<LibraryPage>("library_collections", { query }),
      libraryWabbajack: (refresh: boolean) => invoke<LibraryBuild[]>("library_wabbajack", { refresh }),
      libraryTessera: () => invoke<TesseraView>("library_tessera"),
      /** A build by its manifest, repository or tessera:// link, without adding it. */
      libraryPreview: (input: string) => invoke<TesseraBuild>("library_preview", { input }),
      libraryAdd: (manifest: string) => invoke<void>("library_add", { manifest }),
      libraryRemove: (manifest: string) => invoke<void>("library_remove", { manifest }),
      /** Makes the build the game's and selects its instance; installing it is `startUpdate`. */
      libraryInstall: (manifest: string, dir?: string | null) => invoke<void>("library_install", { manifest, dir: dir || null }),
      /** The tessera:// link the launcher was started with or got since. */
      libraryTakeLink: () => invoke<string | null>("library_take_link"),
      onLibraryLink: (handler: () => void): Promise<UnlistenFn> => listen("library-link", handler),
      translateText: (text: string, targetLang: string) => invoke<string>("translate_text", { text, targetLang }),
      nexusResolveDownloads: (mods: ResolveMod[]) => invoke<FileDownload[]>("nexus_resolve_downloads", { mods }),
      nexusOpenDownload: (items: WebDownloadItem[]) => invoke<void>("nexus_open_download", { items }),
      nexusWebQueue: () => invoke<WebDownloadItem[]>("nexus_web_queue"),
      nexusLimits: () => invoke<RateLimit | null>("nexus_limits"),
      downloadsRecent: () => invoke<DownloadItem[]>("downloads_recent"),
      deleteDownload: (file: string) => invoke<void>("delete_download", { file }),
      /** A file name in MO2's downloads or an absolute path; `after`: the list entry it was dropped below;
       *  `name`: a new mod of this name instead of the one the archive would replace. */
      installArchive: (file: string, after: string | null, name: string | null = null) =>
        invoke<number>("install_archive", { file, after, name }),
      /** MO2's "Install a new mod from an archive": the archives picked in a file dialog, none when cancelled. */
      pickArchives: async () =>
        (await tauriOpen({ multiple: true, filters: [{ name: "Архивы модов", extensions: ["zip", "7z", "rar"] }] })) ?? [],
      allowBackground: (path: string) => invoke<void>("allow_background", { path }),
      setWindowGlass: (enabled: boolean) => invoke<boolean>("set_window_glass", { enabled }),
      pickBackground: async () =>
        (await tauriOpen({ filters: [{ name: "Изображения и GIF", extensions: ["gif", "png", "jpg", "jpeg", "webp"] }] })) ?? null,
      pickFolder: async (defaultPath?: string): Promise<string | null> => {
        const picked = await tauriOpen({ directory: true, defaultPath: defaultPath || undefined });
        return typeof picked === "string" ? picked : null;
      },
      defaultPaths: () => invoke<DefaultPaths>("default_paths"),
      diskFree: (path: string) => invoke<number | null>("disk_free", { path }),
      archiveTarget: (file: string) => invoke<ArchiveTarget>("archive_target", { file }),
      installRoots: (id: number) => invoke<ArchiveRoot[]>("install_roots", { id }),
      installSetRoot: (id: number, root: string) => invoke<void>("install_set_root", { id, root }),
      userMods: () => invoke<UserRow[]>("user_mods"),
      setUserModEnabled: (folder: string, enabled: boolean) => invoke<void>("set_user_mod_enabled", { folder, enabled }),
      setModsEnabled: (changes: ModSwitch[]) => invoke<boolean>("set_mods_enabled", { changes }),
      openUserModFolder: (folder: string) => invoke<void>("open_user_mod_folder", { folder }),
      /** The player's own mod, or any in author mode. */
      deleteMod: (folder: string) => invoke<void>("delete_mod", { folder }),
      deleteMods: (items: DeleteItem[]) => invoke<void>("delete_mods", { items }),
      /** A separator takes its new title. */
      renameMod: (folder: string, name: string) => invoke<void>("rename_mod", { folder, name }),
      /** Within the player's section; `after`: the entry it was dropped below, null for the end. */
      moveUserMod: (folder: string, after: string | null) => invoke<void>("move_user_mod", { folder, after }),
      moveUserMods: (folders: string[], after: string | null) => invoke<void>("move_user_mods", { folders, after }),
      addSeparator: (title: string, after: string | null) => invoke<void>("add_separator", { title, after }),
      /** `#rrggbb`; null takes the color away. */
      setSeparatorColor: (folder: string, color: string | null) => invoke<void>("set_separator_color", { folder, color }),
      overwriteInfo: () => invoke<OverwriteInfo>("overwrite_info"),
      overwriteToMod: (name: string) => invoke<void>("overwrite_to_mod", { name }),
      moveOverwriteToMod: (folder: string) => invoke<number>("move_overwrite_to_mod", { folder }),
      clearOverwriteRuntime: () => invoke<number>("clear_overwrite_runtime"),
      clearOverwrite: () => invoke<void>("clear_overwrite"),
      /** Newest first. */
      overwriteLogs: () => invoke<LogFile[]>("overwrite_logs"),
      /** The tail of a listed log (up to 1 MB). */
      readOverwriteLog: (path: string) => invoke<string>("read_overwrite_log", { path }),
      /** From the archive in MO2's downloads, as a queued job; a player's build mod is repaired instead (`startRepair`). */
      reinstallMod: (folder: string) => invoke<number>("reinstall_mod", { folder }),
      instanceSelect: (dir: string) => invoke<void>("instance_select", { dir }),
      /** The build's own profile or Coop (the author's mod set, made from the manifest). MO2 and the game closed. */
      setCoop: (active: boolean) => invoke<boolean>("set_coop", { active }),
      /** The player's portable MO2 for the active game. */
      instanceAdd: (dir: string) => invoke<void>("instance_add", { dir }),
      instanceRemove: (dir: string) => invoke<void>("instance_remove", { dir }),
      /** Switches to the build's instance (at `dir` or the default path); installing it is `startUpdate`. */
      instanceAddBuild: (dir?: string | null) => invoke<void>("instance_add_build", { dir: dir || null }),
      /** Downloads the official MO2 into a new instance (at `dir` or the default path); reports like an update. */
      startMo2Setup: (dir?: string | null) => invoke<void>("start_mo2_setup", { dir: dir || null }),
      requires: () => invoke<RequireInfo[]>("requires"),
      startRequiresInstall: () => invoke<void>("start_requires_install"),
      /** Archives dropped on the window from Explorer, with the drop point in CSS pixels. */
      onFileDrop: (handlers: FileDropHandlers): Promise<UnlistenFn> =>
        getCurrentWebview().onDragDropEvent((e) => {
          const p = e.payload;
          const at = (pos: { x: number; y: number }) => ({ x: pos.x / window.devicePixelRatio, y: pos.y / window.devicePixelRatio });
          if (p.type === "over") handlers.over(at(p.position));
          else if (p.type === "drop") handlers.drop(p.paths, at(p.position));
          else if (p.type === "leave") handlers.leave();
        }),
      nexusFomod: (id: number) => invoke<FomodWizard>("nexus_fomod", { id }),
      nexusFomodEval: (id: number, selection: FomodSelection) => invoke<FomodState>("nexus_fomod_eval", { id, selection }),
      /** Queues the install of the choice; the job reports the outcome. */
      nexusFomodInstall: (id: number, selection: FomodSelection) => invoke<void>("nexus_fomod_install", { id, selection }),
      onCoversChanged: (handler: () => void): Promise<UnlistenFn> => listen("covers-changed", handler),
      onNexus: (handlers: NexusHandlers): Promise<UnlistenFn> =>
        Promise.all([
          listen<NexusJob>("nexus-job", (e) => handlers.job(e.payload)),
          listen<{ done: number; total: number }>("nexus-check", (e) => handlers.check(e.payload)),
          listen("nexus-changed", () => handlers.changed()),
          listen("nexus-link", () => handlers.link()),
          listen<RateLimit>("nexus-limits", (e) => handlers.limits(e.payload)),
          listen<WebDownloadItem[]>("nexus-web-queue", (e) => handlers.webQueue(e.payload)),
        ]).then((fns) => () => fns.forEach((f) => f())),
      onUpdate: (
        progress: (e: UpdateEvent) => void,
        finished: (f: UpdateFinished) => void,
      ): Promise<UnlistenFn> =>
        Promise.all([
          listen<UpdateEvent>("update-progress", (e) => progress(e.payload)),
          listen<UpdateFinished>("update-finished", (e) => finished(e.payload)),
        ]).then((fns) => () => fns.forEach((f) => f())),
      onVerifyProgress: (progress: (e: UpdateEvent) => void): Promise<UnlistenFn> =>
        listen<UpdateEvent>("verify-progress", (e) => progress(e.payload)),
      onBackup: (
        progress: (e: BackupEvent) => void,
        finished: (f: BackupFinished) => void,
      ): Promise<UnlistenFn> =>
        Promise.all([
          listen<BackupEvent>("backup-progress", (e) => progress(e.payload)),
          listen<BackupFinished>("backup-finished", (e) => finished(e.payload)),
        ]).then((fns) => () => fns.forEach((f) => f())),
    }
  : mock;

export type Api = typeof api;
