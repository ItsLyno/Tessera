// Browser-only stand-in for the Tauri backend (`pnpm dev` without Tauri),
// so screens can be built and screenshotted without Windows or MO2.
// The data is illustrative, not the real build.
import type {
  Answers,
  Setup,
  SetupInfo,
  CatalogDetails,
  CatalogFacets,
  CatalogPage,
  CatalogQuery,
  CollectionQuery,
  ArchiveTarget,
  AuthorMetadata,
  BackupEvent,
  BackupFinished,
  BackupList,
  BackupScope,
  BackupSummary,
  GcReport,
  MetadataRow,
  AuthorEvent,
  BuildInfo,
  BuiltRelease,
  Folder,
  GameInstall,
  InstanceEntry,
  LauncherUpdate,
  ModRow,
  ModSwitch,
  ModUpdateRow,
  NexusHandlers,
  NexusJob,
  NexusStatus,
  NxmHandler,
  UpdatesView,
  Pending,
  Versions,
  BisectCheck,
  BisectOutcome,
  BisectStatus,
  BisectVerdict,
  BisectView,
  HistoryRow,
  ModCard,
  Conflicts,
  RunReport,
  RequireInfo,
  Secret,
  Settings,
  Status,
  UndoResult,
  UndoStatus,
  UpdateEvent,
  UpdateFinished,
  VerifyReport,
  FomodOutline,
  FomodSelection,
  FomodState,
  FomodWizard,
  ArchiveRoot,
  DeleteItem,
  DownloadItem,
  RateLimit,
  UserRow,
  OverwriteInfo,
  LogFile,
  Executable,
  FileDropHandlers,
  Games,
  InstanceProfiles,
  ResolveMod,
  FileDownload,
  WebDownloadItem,
  LibraryBuild,
  LibraryPage,
  TesseraBuild,
  TesseraView,
  About,
} from "./api";
// Read only inside calls, after api.ts (which imports this file) has run.
import { gameDir, OVERWRITE } from "./api";

const GB = 1024 ** 3;
const MB = 1024 ** 2;

function mod(name: string, author: string, version: string, size: number, nexusId: number, extra: Partial<ModRow> = {}): ModRow {
  return {
    kind: "mod",
    id: name.toLowerCase().replace(/[^a-z0-9]+/g, "-"),
    name,
    title: null,
    version,
    author,
    nexusUrl: `https://www.nexusmods.com/cyberpunk2077/mods/${nexusId}`,
    enabled: true,
    optional: true,
    description: null,
    requires: [],
    size,
    outdated: false,
    installed: true,
    recent: null,
    damaged: false,
    removed: false,
    published: true,
    ...extra,
  } as ModRow;
}

const mockProblems: Record<string, Partial<Extract<ModRow, { kind: "mod" }>>> = {
  "Better HUD": { enabled: false },
  "HUD x Map Patch": { enabled: true, requires: ["better-hud", "better-map"] },
  "Rain Overhaul": { enabled: true, damaged: true },
  "Hyst Body": { description: "Реалистичное тело для женской V. Нужны рефиты одежды из раздела совместимости." },
};

const mods: ModRow[] = [
  { kind: "separator", title: "Фреймворки", color: "#00b4d8" },
  mod("Cyber Engine Tweaks", "yamashi", "1.35.0", 24 * MB, 107, { optional: false, outdated: true }),
  mod("RED4ext", "WopsS", "1.27.0", 3 * MB, 2380, { optional: false, outdated: true }),
  mod("redscript", "jekky", "0.5.27", 6 * MB, 1511, { optional: false }),
  mod("ArchiveXL", "psiberx", "1.21.1", 2 * MB, 4198, { optional: false }),
  mod("TweakXL", "psiberx", "1.10.6", 2 * MB, 4197, { optional: false }),
  mod("Codeware", "psiberx", "1.15.0", 3 * MB, 7780, { optional: false }),
  mod("Mod Settings", "jackhumbert", "0.2.11", 1 * MB, 4885, { optional: false }),
  { kind: "separator", title: "Графика", color: "#c77dff" },
  mod("Nova LUT", "Kvan7", "2.3", 180 * MB, 2075, { recent: "updated" }),
  mod("Ultra Plus", "sammilucia", "5.1.2", 12 * MB, 10490),
  mod("HD Reworked Project", "HalkHogan", "1.0", 9.4 * GB, 7652, { title: "HD Reworked Project — Ultra Quality", enabled: false }),
  { kind: "separator", title: "Геймплей", color: null },
  mod("Better Vehicle Handling", "Erok", "2.4", 1 * MB, 3401, { installed: false }),
  mod("Immersive Rippers", "xBaebsae", "1.2", 4 * MB, 9330, { recent: "added" }),
  mod("Never Lose Your Car", "Jelle Bakker", "1.0.3", 1 * MB, 6012, { enabled: false }),
  mod("Appearance Menu Mod", "MxOrcinus", "2.6.3", 420 * MB, 790),
  ...bulk(),
];

// A list as long as the real build's (hundreds of mods, a dozen-plus separators) to see the page at scale.
function bulk(): ModRow[] {
  const groups: [string, string | null, string[]][] = [
    ["00 - Core - Runtimes & Frameworks", "#ff3b5c", ["Input Loader", "Cyberpunk 2077 Input Loader", "RED4ext Patch", "Native Settings UI", "Redscript Plus", "Cyberpunk Engine Hooks", "Equipment-EX", "Virtual Atelier", "Mod Settings Extras", "TweakDB Extensions", "Archive Hot Reload", "Script Debugger", "Arasaka UI Framework", "ReShade Bridge"]],
    ["01 - Core - Libraries & Dependencies", "#ff3b5c", ["RadioExt", "Audioware", "World Builder", "Entity Spawner", "Let There Be Flight", "Cyberware-EX", "Spawn0", "Appearance Change Unlocker", "Body Mod Base", "Hair Physics Library", "Codeware Extras", "Vehicle Framework", "Weapon Framework", "Quest Framework", "Dialogue Framework", "Character Creator Library", "UI Kit", "Sound Library", "Icon Pack Base", "Localization Helper", "Animation Framework", "Photo Mode Library", "Clothing Base", "Gun Sounds Core", "Lighting Base", "Crowd Library", "Scene Tools", "Database Patcher", "Holo Library", "Map Library"]],
    ["02 - Fixes - Engine, Performance & Streaming", "#3cf2a0", ["Streaming Fix", "Shader Cache Fix", "Memory Pool Tweaks", "Texture Streaming Budget", "Stutter Fix", "LOD Fix", "Crowd Density Fix", "Async Compute Fix", "Ray Tracing Fixes", "DLSS Enabler", "Frame Gen Fix", "Shadow Cascade Fix", "VRAM Fix", "Loading Screen Fix", "Pop-in Reducer"]],
    ["03 - Fixes - Gameplay, Quest & System", "#3cf2a0", ["Map Waypoint Bug Fixes", "Radioport Dropout Fix", "Conflict Begone", "Vehicle Exit Fix", "Hammers are not bats", "Second Heart Fix", "Speedometer Fixes", "No crowd panic from stealth activity", "Photomode Camera Reset Fix", "Fixed NPC Vehicle Reactions", "Quest Trigger Fix", "Elevator Fix", "Wardrobe Fix", "Stash Fix", "Phone Call Fix", "Police Spawn Fix"]],
    ["04 - Visuals - Lighting & Weather", "#c77dff", ["Natural Weather", "Night City Lights", "Better Sky", "Volumetric Fog Tweaks", "Neon Reflections", "Sun Shadows", "Rain Overhaul", "Interior Lighting", "Car Headlights Overhaul", "Street Lamps HD"]],
    ["05 - Visuals - Textures & Models", "#c77dff", ["4K Roads", "HD Signs", "Better Trees", "Detailed Interiors", "Vehicle Textures HD", "NPC Faces Overhaul", "Weapon Textures HD", "Graffiti Pack", "Billboards HD", "Water Textures", "Debris Overhaul", "Food Props HD"]],
    ["06 - Characters - Body & Faces", "#f3e600", ["Hyst Body", "VTK Body", "Skin Overhaul", "Eye Textures HD", "Better Teeth", "Tattoo Pack", "Hair Pack", "Makeup Collection", "Nails Pack", "Freckles"]],
    ["07 - Characters - Clothing", "#f3e600", ["Arasaka Jacket", "Netrunner Suit", "Nomad Pack", "Corpo Suits", "Street Kid Hoodies", "Boots Collection", "Sunglasses Pack", "Glove Pack", "Rings and Jewelry", "Cyberdeck Visuals", "Masks Pack", "Hats Collection", "Backpacks"]],
    ["08 - Gameplay - Combat", null, ["Better Netrunning", "Enemies Rebalance", "Stealth Overhaul", "Smarter AI", "Melee Overhaul", "Grenade Tweaks", "Recoil Overhaul", "Headshot Damage", "Cyberware Rebalance", "Quickhack Rebalance", "Boss Overhaul"]],
    ["09 - Gameplay - Driving & Vehicles", null, ["Better Traffic", "Car Radio Overhaul", "Vehicle Combat Tweaks", "Motorcycle Lean", "Drive an Aerial Vehicle", "Cars Sound Overhaul", "Fuel System", "Vehicle Summon Anywhere", "Garage Expansion"]],
    ["10 - Gameplay - Economy & Loot", null, ["Loot Overhaul", "Vendor Rebalance", "Crafting Overhaul", "Iconic Weapons Rework", "Better Stash", "Money Rebalance", "Apartment Shopping"]],
    ["11 - World - NPCs & Crowds", "#00b4d8", ["Crowd Overhaul", "NPC Routines", "Gang Patrols", "Police Overhaul", "Street Vendors", "Joytoys Overhaul", "Bar Patrons", "Night Life", "Pedestrian Reactions"]],
    ["12 - World - Locations", "#00b4d8", ["Afterlife Expansion", "Apartment Interiors", "Open Shops", "Megabuilding Interiors", "Badlands Camps", "Pacifica Expansion", "Rooftops Access", "Hidden Clubs"]],
    ["13 - UI & HUD", "#ffb020", ["Minimap Tweaks", "Better HUD", "Clean Inventory", "Item Tooltips", "Better Map", "Quest Log Overhaul", "Font Overhaul", "Crosshair Pack", "Damage Numbers", "Compass HUD", "Photo Mode UI"]],
    ["14 - Audio & Radio", "#ffb020", ["Radio Stations Expansion", "Ambient Sounds", "Gun Sounds Overhaul", "Footsteps Overhaul", "Music Replacer", "Silent Menus"]],
    ["99 - Patches & Compatibility", "#8b91a1", ["Compatibility Patch Pack", "Body x Clothing Refits", "Lighting x Weather Patch", "HUD x Map Patch", "AI x Stealth Patch", "Final Load Order Patch"]],
  ];
  let n = 20000;
  return groups.flatMap(([title, color, names]) => [
    { kind: "separator", title, color } as ModRow,
    ...names.map((name, i) =>
      mod(name, "author", `1.${i % 7}.${i % 3}`, ((i % 9) + 1) * 12 * MB, n++, {
        enabled: n % 17 !== 0 || /^0[01] /.test(title),
        optional: !/^0[01] /.test(title),
        ...mockProblems[name],
      }),
    ),
  ]);
}

const BUILD_DIR = "C:\\Users\\V\\AppData\\Local\\dev.lyno.hardwired\\instance";
const LYNO_MANIFEST = "https://raw.githubusercontent.com/ItsLyno/Tessera/main/build/manifest.json";

let settings: Settings = {
  activeGame: "cyberpunk2077",
  instanceDir: BUILD_DIR,
  instances: [{ name: "LYNO//HARDWIRED", dir: BUILD_DIR, game: "cyberpunk2077", modpack: LYNO_MANIFEST }],
  games: ["cyberpunk2077", "stardewvalley"],
  gameDirs: { cyberpunk2077: "D:\\SteamLibrary\\steamapps\\common\\Cyberpunk 2077" },
  authorMode: false,
  authorRepos: {},
  authorOutDir: null,
  updateCheckHours: 6,
  beta: false,
  autoInstall: {},
  backup: {},
};

const AUTHOR_MODE_NO_UPDATE =
  "В режиме автора обновление и починка выключены: они откатили бы ваши правки модов. Выключите режим автора в настройках, если нужно поставить опубликованную версию.";

const pending: Pending = {
  added: ["Kiroshi Night Vision", "Glitch Effects Tweaks"],
  removed: ["Never Lose Your Car"],
  renamed: [["Nova LUT", "Nova LUT 2"]],
  toggled: ["HD Reworked Project"],
  metadata: [],
  reordered: true,
  separators: ["04 - Visuals - Lighting & Weather"],
  personal: ["My Test Weapon"],
};

let status: Status = {
  mo2Installed: true,
  gameDir: gameDir(settings),
  gameFound: true,
  installedVersion: "1.3.2",
  modsTotal: 14,
  modsEnabled: 13,
  gameRunning: false,
  gameStarted: null,
  mo2Running: false,
  gamePatch: "2.31",
  gameMismatch: { expected: "2.3", found: "2.31", newer: true },
  coopAvailable: true,
  coopActive: false,
  updating: false,
  backingUp: false,
};

let build: BuildInfo = {
  name: "LYNO//HARDWIRED",
  latestVersion: "1.4.0",
  installedVersion: "1.3.2",
  gameVersion: "2.31",
  changelog: [
    {
      version: "1.4.0",
      date: "2026-10-02",
      notes: [
        "Обновлены Cyber Engine Tweaks и RED4ext под патч 2.31",
        "Добавлен Better Vehicle Handling",
        "Удалён Immersive Traffic — конфликтовал с новым трафиком",
      ],
    },
    { version: "1.3.2", date: "2026-09-18", notes: ["Исправлен порядок загрузки архивов освещения", "Обновлён Nova LUT"] },
    { version: "1.3.0", date: "2026-09-01", notes: ["Новый пресет ReShade", "Добавлены 6 модов на одежду", "Обновлён ArchiveXL"] },
  ],
  mods,
  upToDate: false,
  changes: 4,
  repairs: 1,
  downloadSize: 28 * MB,
  downloaded: 9 * MB,
  online: true,
  lastUpdate: {
    from: "1.3.0",
    to: "1.3.2",
    removed: ["Immersive Traffic"],
    ownCopies: [{ id: "better-netrunning", title: "Better Netrunning", optional: true, folder: "Better Netrunning (ваш)", renamedFrom: "Better Netrunning" }],
  },
  setup: null,
  about: { description: "Night City, переписанный под живую игру", author: "Lyno", cover: null },
};

function mockPicture(label: string, hue: number): string {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="640" height="360"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="hsl(${hue},70%,45%)"/><stop offset="1" stop-color="hsl(${(hue + 60) % 360},60%,12%)"/></linearGradient></defs><rect width="640" height="360" fill="url(#g)"/><circle cx="520" cy="90" r="46" fill="hsl(${hue},90%,80%)" opacity="0.5"/><text x="32" y="320" font-family="sans-serif" font-size="34" font-weight="700" fill="white" opacity="0.85">${label}</text></svg>`;
  return `data:image/svg+xml;base64,${btoa(unescape(encodeURIComponent(svg)))}`;
}

const mockImages: Record<string, string> = {
  "natural.jpg": mockPicture("Natural Weather", 200),
  "sky.jpg": mockPicture("Better Sky", 30),
  "vanilla.jpg": mockPicture("Как в игре", 260),
  "nova.jpg": mockPicture("Nova LUT", 320),
  "neon.jpg": mockPicture("Neon Reflections", 290),
  "hd.jpg": mockPicture("HD Reworked", 140),
  "hyst.jpg": mockPicture("Hyst Body", 10),
  "vtk.jpg": mockPicture("VTK Body", 180),
  "rec.jpg": mockPicture("Рекомендуемая", 50),
  "low.jpg": mockPicture("Для слабого ПК", 100),
  "max.jpg": mockPicture("Всё сразу", 340),
};

const mockSetup: Setup = {
  pages: [
    {
      title: "Графика",
      description: "Погода, свет и текстуры. На слабом ПК лучше оставить погоду как в игре и не ставить HD-текстуры.",
      items: [
        {
          kind: "question",
          id: "weather",
          title: "Погода и небо",
          description: "Две разные погодные системы: вместе они не работают.",
          pick: "one",
          choices: [
            { id: "natural", title: "Natural Weather", description: "Живые облака, туман и дожди, ночь темнее.", image: "natural.jpg", mods: ["natural-weather", "neon-reflections"], default: true },
            { id: "sky", title: "Better Sky", description: "Яркое небо и закаты, легче для видеокарты.", image: "sky.jpg", mods: ["better-sky"] },
            { id: "vanilla", title: "Как в игре", description: "Без погодных модов.", image: "vanilla.jpg", mods: [] },
          ],
        },
        {
          kind: "question",
          id: "look",
          title: "Дополнительно",
          pick: "many",
          choices: [
            { id: "nova", title: "Цветокоррекция Nova", description: "Реалистичные цвета без ReShade.", image: "nova.jpg", mods: ["nova-lut"], default: true },
            { id: "hd", title: "HD-текстуры", description: "Город в высоком разрешении. Нужно 10+ ГБ видеопамяти.", image: "hd.jpg", mods: ["hd-reworked-project"] },
          ],
        },
      ],
    },
    {
      title: "Персонаж",
      items: [
        {
          kind: "question",
          id: "body",
          title: "Тело",
          description: "Одежда из сборки подогнана под оба варианта.",
          pick: "one",
          choices: [
            { id: "hyst", title: "Hyst Body", image: "hyst.jpg", mods: ["hyst-body"], default: true },
            { id: "vtk", title: "VTK Body", image: "vtk.jpg", mods: ["vtk-body"] },
          ],
        },
        { kind: "fomod", modId: "appearance-menu-mod" },
      ],
    },
  ],
  presets: [
    { name: "Рекомендуемая", description: "Как задумал автор", image: "rec.jpg", answers: { weather: ["natural"], look: ["nova"], body: ["hyst"] } },
    { name: "Для слабого ПК", description: "Без тяжёлых текстур и погоды", image: "low.jpg", answers: { weather: ["vanilla"], look: [] } },
    { name: "Всё сразу", description: "Максимум красоты, 10+ ГБ", image: "max.jpg", answers: { weather: ["natural"], look: ["nova", "hd"] } },
  ],
};

let authorDraft: Setup | null = mockSetup;

function setupInfo(): SetupInfo {
  return { setup: mockSetup, answers: { questions: {} }, pending: status.installedVersion ? ["body"] : [] };
}
build = { ...build, mods: build.mods.map((m) => (m.kind === "mod" && m.id === "nova-lut" ? { ...m, description: "Реалистичная цветокоррекция и свет без ReShade." } : m)) };
build = { ...build, setup: setupInfo() };

const delay = (ms: number) => new Promise((r) => setTimeout(r, ms));
let progress: ((e: UpdateEvent) => void) | null = null;
let finished: ((f: UpdateFinished) => void) | null = null;
let cancelled = false;
let verifyProgress: ((e: UpdateEvent) => void) | null = null;
let backupProgress: ((e: BackupEvent) => void) | null = null;
let backupFinished: ((f: BackupFinished) => void) | null = null;
let backupCancelled = false;
let backupsByGame: Record<string, BackupSummary[]> = {
  cyberpunk2077: [
    {
      id: Date.now() - 3 * 3_600_000,
      name: "Автобекап перед обновлением до 2.4.0",
      game: "cyberpunk2077",
      instanceName: "LYNO//HARDWIRED",
      instanceDir: "C:\\Users\\V\\AppData\\Local\\dev.lyno.hardwired\\instance",
      buildVersion: "2.3.0",
      scope: "full",
      trigger: "autoUpdate",
      createdAt: Date.now() - 3 * 3_600_000,
      totalFiles: 1420,
      totalBytes: 18 * GB,
      storedBytes: 18 * GB,
      modsCount: 164,
    },
  ],
};
let verifyCancelled = false;

const secrets = { github: false, nexus: false };
const publishedBuilds = ["1.4.0", "1.3.9", "1.3.8"].map((version, i) => ({ version, commit: `c${i}`, beta: false }));
let revertedFrom: string | null = null;
let built: BuiltRelease | null = null;
type MockBisect = {
  benchmark: boolean;
  kept: string[];
  suspects: string[];
  full: boolean;
  lo: number | null;
  hi: number;
  skipped: number[];
  outcome: BisectOutcome | null;
  fps: BisectView["fps"];
  runAt: number | null;
};
let bisect: (MockBisect & { past: MockBisect[] }) | null = null;
const MOCK_CULPRIT = "Mod 7";
const bisectTest = (b: MockBisect): [BisectCheck, number] | null => {
  if (b.outcome) return null;
  if (!b.full) return ["full", b.suspects.length];
  if (b.lo === null) return [b.kept.length ? "verify" : "control", 0];
  const mid = Math.floor((b.lo + b.hi) / 2);
  const free = Array.from({ length: b.hi - b.lo - 1 }, (_, i) => b.lo! + 1 + i).filter((k) => !b.skipped.includes(k));
  free.sort((x, y) => Math.abs(x - mid) - Math.abs(y - mid));
  return free.length ? ["split", free[0]] : null;
};
const bisectEnabled = (b: MockBisect) => {
  const t = bisectTest(b);
  return t ? [...b.kept, ...b.suspects.slice(0, t[1])] : [];
};
const bisectSettle = (b: MockBisect) => {
  while (!b.outcome && b.full && b.lo !== null) {
    if (b.hi <= b.lo) b.outcome = { kind: "unclear", mods: [...b.kept, ...b.suspects] };
    else if (b.hi === b.lo + 1) {
      b.kept = [...b.kept, b.suspects[b.lo]];
      b.suspects = b.suspects.slice(0, b.lo);
      b.hi = b.suspects.length;
      b.lo = null;
      b.skipped = [];
    } else if (!bisectTest(b)) b.outcome = { kind: "unclear", mods: [...b.kept, ...b.suspects.slice(b.lo, b.hi)] };
    else return;
  }
};
const bisectAnswerMock = (verdict: BisectVerdict) => {
  if (!bisect) throw new Error("Поиск сломанного мода не идёт");
  const t = bisectTest(bisect);
  if (!t || (verdict === "skip" && t[0] !== "split")) return;
  const { past, ...now } = bisect;
  bisect = { ...structuredClone(now), past: [...past, structuredClone(now)] };
  const b = bisect;
  if (t[0] === "full") verdict === "bug" ? (b.full = true) : (b.outcome = { kind: "clear" });
  else if (t[0] !== "split") verdict === "bug" ? (b.outcome = b.kept.length ? { kind: "found", mods: b.kept } : { kind: "notMods" }) : (b.lo = 0);
  else if (verdict === "bug") b.hi = t[1];
  else if (verdict === "clean") b.lo = t[1];
  else b.skipped.push(t[1]);
  bisectSettle(b);
};
const bisectView = (b: MockBisect & { past: MockBisect[] }): BisectView => {
  const t = bisectTest(b);
  const steps = (n: number) => (n > 1 ? Math.ceil(Math.log2(n)) : 0);
  return {
    total: 23,
    suspects: b.hi - Math.min(b.lo ?? 0, b.hi),
    kept: b.kept,
    enabled: bisectEnabled(b),
    check: t?.[0] ?? null,
    step: b.past.length + 1,
    stepsLeft: b.outcome ? 0 : Number(!b.full) + Number(b.lo === null) + (b.hi > (b.lo ?? 0) ? steps(b.hi - (b.lo ?? 0)) + 1 : 0),
    outcome: b.outcome,
    off: [],
    canBack: b.past.length > 0,
    benchmark: b.benchmark,
    fps: b.fps,
    detectedFps: null,
    phase: { kind: "mods" },
    categoriesTotal: 0,
    enabledCategories: [],
  };
};
let author: ((e: AuthorEvent) => void) | null = null;
let authorCancelled = false;

async function simulateBuild(version: string, gameVersion: string, notes: string[]) {
  authorCancelled = false;
  const none = { count: 0, sample: [] };
  const names = mods.flatMap((m) => (m.kind === "mod" ? [m.name] : []));
  const total = names.length + 1;
  for (const [i, name] of ["base (MO2, профиль)", ...names].entries()) {
    if (authorCancelled) return author?.({ kind: "finished", job: "build", ok: false, error: null });
    const changed = i === 3 || i === 9;
    author?.({ kind: "step", index: i + 1, total, label: `${name}: ${changed ? "packing 180 MB" : "hashing 24 MB"}` });
    await delay(changed ? 700 : 150);
  }
  built = {
    version,
    gameVersion,
    notes,
    repacked: [
      {
        name: "ArchiveXL", changed: true, size: 2 * MB,
        files: { changed: none, added: none, missing: none, settings: { count: 1, sample: ["red4ext/plugins/ArchiveXL/config.json"] } },
      },
      {
        name: "Nova LUT", changed: true, size: 180 * MB,
        files: { changed: { count: 2, sample: ["archive/pc/mod/NovaLUT.archive", "archive/pc/mod/NovaLUT.xl"] }, added: none, missing: none, settings: none },
      },
      { name: "Kiroshi Night Vision", changed: false, size: 14 * MB, files: null },
    ],
    uploadSize: 196 * MB,
    mods: names.length,
    warnings: ['"Glitch Effects Tweaks": no Nexus mod id in meta.ini, no link in the launcher'],
    restored: false,
  };
  author?.({ kind: "finished", job: "build", ok: true, error: null });
}

let channels = { beta: "1.4.1", release: "1.4.0" };

async function simulatePublish() {
  authorCancelled = false;
  if (!built) return;
  const version = built.version;
  author?.({ kind: "log", line: `Сейчас опубликована версия ${build.latestVersion}` });
  author?.({ kind: "log", line: `Создан релиз build-${version}` });
  const parts = [2 * MB, 180 * MB, 14 * MB];
  const total = parts.reduce((a, b) => a + b, 0);
  let done = 0;
  for (const [i, size] of parts.entries()) {
    author?.({ kind: "step", index: i + 1, total: parts.length, label: `Загрузка part-${i + 1}.tar.zst.001` });
    for (let t = 1; t <= 8; t++) {
      if (authorCancelled) return author?.({ kind: "finished", job: "publish", ok: false, error: null });
      await delay(120);
      author?.({ kind: "bytes", done: done + (size * t) / 8, total });
    }
    done += size;
  }
  for (let i = 1; i <= 40; i += 3) {
    author?.({ kind: "step", index: i, total: 40, label: "Проверка частей по HTTP" });
    await delay(40);
  }
  author?.({ kind: "log", line: `Версия ${version} опубликована` });
  status = { ...status, installedVersion: version };
  build = { ...build, latestVersion: version, installedVersion: version, upToDate: true, changes: 0, downloadSize: 0 };
  built = null;
  revertedFrom = null;
  author?.({ kind: "finished", job: "publish", ok: true, error: null });
}

async function simulateVerify(): Promise<VerifyReport | null> {
  verifyCancelled = false;
  const installed = build.mods.filter((m) => m.kind === "mod" && m.installed);
  const total = installed.reduce((n, m) => n + (m.kind === "mod" ? m.size : 0), 0);
  let done = 0;
  for (const [i, m] of installed.entries()) {
    if (m.kind !== "mod") continue;
    verifyProgress?.({ kind: "step", index: i + 1, total: installed.length, label: m.name });
    for (let t = 0; t < 4; t++) {
      if (verifyCancelled) return null;
      await delay(80);
      done += m.size / 4;
      verifyProgress?.({ kind: "bytes", done, total });
    }
  }
  const files = (...sample: string[]) => ({ count: sample.length, sample });
  return {
    checked: installed.length,
    damaged: [
      {
        id: null,
        folder: "",
        problem: { kind: "files", missing: files("ModOrganizer.exe", "dlls/Qt6Core.dll"), changed: files(), added: files() },
      },
      {
        id: "cyber-engine-tweaks",
        folder: "Cyber Engine Tweaks",
        problem: { kind: "files", missing: files("bin/x64/plugins/cyber_engine_tweaks.asi"), changed: files(), added: files() },
      },
      { id: "nova-lut", folder: "Nova LUT", problem: { kind: "missingFolder" } },
      { id: "ultra-plus", folder: "Ultra Plus", problem: { kind: "changed" } },
    ],
    customized: [
      { id: "cyber-engine-tweaks", folder: "Cyber Engine Tweaks", files: files("bin/x64/plugins/cyber_engine_tweaks/bindings.json") },
      { id: "mod-settings", folder: "Mod Settings", files: files("overwrite/red4ext/plugins/mod_settings/user.ini") },
    ],
  };
}

async function simulateUpdate(to = build.latestVersion) {
  const steps = ["Обновление: Cyber Engine Tweaks", "Обновление: RED4ext", "Установка: Better Vehicle Handling", "Удаление: Immersive Traffic", "Порядок загрузки"];
  const total = build.downloadSize;
  let done = build.downloaded;
  for (const [i, label] of steps.entries()) {
    progress?.({ kind: "step", index: i + 1, total: steps.length, label });
    for (let t = 0; t < 10 && i < 3; t++) {
      if (cancelled) return finished?.({ ok: false, error: null });
      await delay(120);
      if (i === 1 && t === 3) {
        progress?.({ kind: "retry", attempt: 2, delaySecs: 2, error: "connection reset" });
        await delay(1500);
      }
      done = Math.min(total, done + total / 30);
      progress?.({ kind: "bytes", done, total });
    }
  }
  progress?.({ kind: "done" });
  status = { ...status, updating: false, installedVersion: to };
  build = {
    ...build,
    installedVersion: to,
    upToDate: to === build.latestVersion,
    changes: 0,
    downloadSize: 0,
    downloaded: 0,
    mods: build.mods.map((m) => (m.kind === "mod" ? { ...m, outdated: false, installed: true } : m)),
  };
  finished?.({ ok: true, error: null });
}

let nexus: NexusStatus = {
  keySaved: false,
  account: null,
  accountError: null,
  sso: false,
  handler: { supported: true, ours: false, other: "nxmhandler.exe" },
};

function tracked(folder: string, modId: number, version: string, extra: Partial<ModUpdateRow> = {}): ModUpdateRow {
  return {
    folder,
    game: "cyberpunk2077",
    modId,
    version,
    personal: false,
    managed: true,
    canUpdate: settings.authorMode,
    status: { kind: "upToDate" },
    pageUrl: `https://www.nexusmods.com/cyberpunk2077/mods/${modId}?tab=files`,
    needs: [],
    ...extra,
  };
}

/** Unix seconds of the last "Проверить обновления": until then Nexus knows nothing. */
let checkedAt: number | null = null;

function updatesView(): UpdatesView {
  const checked = checkedAt !== null;
  const update = (fileId: number, version: string, name = "Main File") => ({
    kind: "update" as const,
    file: { fileId, name, fileName: `mod-${fileId}.zip`, size: 12 * MB },
    version,
  });
  const mods: ModUpdateRow[] = [
    tracked("Cyber Engine Tweaks", 107, "1.35.0", { status: checked ? update(98000, "1.36.0") : { kind: "unknown" } }),
    tracked("RED4ext", 2380, "1.27.0", { status: checked ? update(97001, "1.28.1") : { kind: "unknown" } }),
    tracked("redscript", 1511, "0.5.27"),
    tracked("Nova LUT", 2075, "2.3", { status: checked ? { kind: "update", file: null, version: "2.4" } : { kind: "unknown" } }),
    tracked("Immersive Rippers", 9330, "1.2", { status: { kind: "unavailable" } }),
    tracked("Better Lightning", 15520, "3.1", {
      personal: true,
      managed: false,
      canUpdate: true,
      status: checked ? update(96000, "3.2", "Better Lightning — main") : { kind: "unknown" },
    }),
    tracked("Photo Mode Unlocker", 2711, "1.0", {
      personal: true,
      managed: false,
      canUpdate: true,
      needs: checked
        ? [
            { modId: 4197, name: "ArchiveXL", url: "https://www.nexusmods.com/cyberpunk2077/mods/4197", notes: "", disabled: null },
            { modId: null, name: "ReShade", url: "https://reshade.me/", notes: "Для фильтров", disabled: null },
          ]
        : [],
      status: checked ? update(95000, "1.1", "Main") : { kind: "unknown" },
    }),
  ];
  return { mods, untracked: ["LYNO Settings", "My Test Weapon"], checkedAt, rateLimit: limits };
}

let jobs: NexusJob[] = [];
let limits: RateLimit = { daily: 19840, hourly: 500, dailyLimit: 20000, hourlyLimit: 500 };
const now = () => Math.floor(Date.now() / 1000);
let downloads: DownloadItem[] = [
  { fileName: "Better Lightning-15520-3-2-1735000000.7z", size: 12 * MB, modified: now() - 600, modName: "Better Lightning", fileTitle: "Main File", version: "3.2", modId: 15520, fileId: 96000, installed: true },
  { fileName: "Photo Mode Unlocker-2711-1-1-1734000000.zip", size: 2 * MB, modified: now() - 7200, modName: "Photo Mode Unlocker", fileTitle: "Main", version: "1.1", modId: 2711, fileId: 95000, installed: false },
  { fileName: "Weird Layout Pack.rar", size: 40 * MB, modified: now() - 90000, modName: "Weird Layout Pack", fileTitle: null, version: null, modId: 0, fileId: 0, installed: false },
  { fileName: "Broken Archive.zip", size: 1 * MB, modified: now() - 99000, modName: "Broken Archive", fileTitle: null, version: null, modId: 0, fileId: 0, installed: false },
];
let userMods: UserRow[] = [
  { kind: "mod", name: "Darker Nights", enabled: true, version: "1.4", nexusUrl: null, after: null, buildId: null },
  { kind: "mod", name: "Better Lightning", enabled: true, version: "3.1", nexusUrl: "https://www.nexusmods.com/cyberpunk2077/mods/15520", after: null, buildId: null },
  { kind: "separator", title: "Мои текстуры", color: "#3cf2a0" },
  { kind: "mod", name: "Photo Mode Unlocker", enabled: false, version: "1.0", nexusUrl: "https://www.nexusmods.com/cyberpunk2077/mods/2711", after: null, buildId: null },
];
let overwrite: OverwriteInfo = {
  files: 14,
  size: 182_000,
  runtimeFiles: 11,
  runtimeSize: 150_000,
  keepFiles: 3,
  keepSize: 32_000,
  keepSample: [
    "red4ext/plugins/mod_settings/user.ini",
    "bin/x64/plugins/cyber_engine_tweaks/bindings.json",
    "r6/storages/VehicleMileage/vm_settings.json",
  ],
};
const mockLogs: Record<string, string> = {
  "red4ext/logs/red4ext-2026-10-05-12-00-01.log": [
    "[2026-10-05 12:00:01.120] [RED4ext] [info] RED4ext (v1.27.0) is initializing...",
    "[2026-10-05 12:00:01.240] [RED4ext] [info] Loading plugins...",
    "[2026-10-05 12:00:01.300] [RED4ext] [warning] ArchiveXL (v1.21.0) is compiled for an older game version",
    "[2026-10-05 12:00:01.410] [RED4ext] [error] Could not load plugin 'Codeware'. Error code: 126",
    "[2026-10-05 12:00:01.500] [RED4ext] [info] 7 plugin(s) loaded",
  ].join("\n"),
  "r6/logs/redscript_rCURRENT.log": [
    "[INFO - Sun, 5 Oct 2026 12:00:00] Compiling files in r6/scripts",
    "[WARN - Sun, 5 Oct 2026 12:00:02] At LynoEconomy/Prices.reds:42:7: unused variable 'base'",
    "[ERROR - Sun, 5 Oct 2026 12:00:02] At SomeMod/Hud.reds:10:1: function 'Foo' is not defined",
    "[INFO - Sun, 5 Oct 2026 12:00:03] Output successfully saved",
  ].join("\n"),
  "bin/x64/plugins/cyber_engine_tweaks/cyber_engine_tweaks.log": "[12:00:05] [info] CET version v1.35.0\n[12:00:06] [info] Mods loaded: 12",
};
const userKey = (r: UserRow) => (r.kind === "mod" ? r.name : `${r.title}_separator`);
/** Below `after`: a row of the player's (taking its place), or the end of their section. */
function place(row: UserRow, after: string | null) {
  const at = after === null ? -1 : userMods.findIndex((r) => userKey(r) === after);
  if (row.kind === "mod") row = { ...row, after: null };
  if (after === "LYNO USER MODS_separator") userMods = [...userMods.filter((r) => r.kind === "mod" && r.after !== null), row, ...userMods.filter((r) => r.kind === "separator" || r.after === null)];
  else if (at < 0) userMods = [...userMods, row];
  else userMods = [...userMods.slice(0, at + 1), row, ...userMods.slice(at + 1)];
}
const mockRoots: ArchiveRoot[] = [
  { path: "", files: 6, valid: false },
  { path: "Pack/", files: 6, valid: false },
  { path: "Pack/Option A/", files: 3, valid: true },
  { path: "Pack/Option A/archive/", files: 3, valid: false },
  { path: "Pack/Option B/", files: 3, valid: true },
];

function emitJob(id: number, patch: Partial<NexusJob>) {
  jobs = jobs.map((j) => (j.id === id ? { ...j, ...patch } : j));
  const job = jobs.find((j) => j.id === id);
  if (job) nexusHandlers?.job(job);
}

/** Installs a mock archive: an odd layout asks for the folder first. */
async function simulateInstall(id: number, file: string, after: string | null, named: string | null = null) {
  const name = named ?? file.replace(/\.(zip|7z|rar)$/i, "").replace(/-\d+-.*$/, "").split(/[\\/]/).pop() ?? file;
  await delay(300);
  if (file.endsWith(".rar") && !jobs.find((j) => j.id === id)?.state.kind.startsWith("installing")) {
    emitJob(id, { state: { kind: "choosingRoot" } });
    return;
  }
  emitJob(id, { state: { kind: "installing" } });
  await delay(600);
  if (file.startsWith("Broken")) {
    emitJob(id, { state: { kind: "failed", error: "Не удалось прочитать архив: неожиданный конец файла" } });
    return;
  }
  const version = downloads.find((d) => d.fileName === file)?.version ?? null;
  const row: UserRow = { kind: "mod", name, enabled: true, version, nexusUrl: null, after: null, buildId: null };
  userMods = userMods.filter((r) => r.kind !== "mod" || r.name !== name);
  place(row, after);
  downloads = downloads.map((d) => (d.fileName === file ? { ...d, installed: true } : d));
  emitJob(id, { state: { kind: "done", outcome: { kind: "installed", folder: name } } });
  limits = { ...limits, daily: (limits.daily ?? 0) - 2 };
  nexusHandlers?.limits(limits);
  nexusHandlers?.changed();
}
const libraryBuild = (name: string, i: number, extra: Partial<LibraryBuild>): LibraryBuild => ({
  id: `mock-${i}`,
  name,
  author: i % 2 ? "rVeinz" : "Apodeictic",
  summary: `${name}: сборка для проверки библиотеки без настоящих Nexus и Wabbajack.`,
  image: null,
  version: String(10 + i),
  gameVersion: "2.5.0.0",
  mods: 40 + i * 37,
  size: (3 + i) * 1_700_000_000,
  adult: i === 3,
  endorsements: 4_000 - i * 310,
  downloads: 640_000 - i * 41_000,
  updatedAt: new Date(Date.UTC(2026, 11, 14 - i)).toISOString(),
  url: "https://www.nexusmods.com/games/cyberpunk2077/collections",
  tags: [i % 2 ? "Total Overhaul" : "Themed"],
  ...extra,
});

const mockCollections = ["NCR - CORE 2.5", "High-Res Graphics Pack", "CET+Essentials", "Edgerunners Life", "Night City Reborn", "Lite Visuals"]
  .map((name, i) => libraryBuild(name, i, {}));

const mockWabbajack = ["PunkCity", "Night City Refined", "Ghost of the Grid", "Ultraviolence"].map((name, i) =>
  libraryBuild(name, i, { id: `repo/${name}`, version: `3.${i}`, gameVersion: null, endorsements: null, downloads: null, url: "https://www.wabbajack.org/" }),
);

const tesseraBuild = (name: string, i: number, extra: Partial<TesseraBuild>): TesseraBuild => ({
  ...libraryBuild(name, i, {}),
  id: `https://raw.githubusercontent.com/${extra.author ?? "ItsLyno"}/${name.replace(/\W/g, "")}/main/build/manifest.json`,
  manifest: `https://raw.githubusercontent.com/${extra.author ?? "ItsLyno"}/${name.replace(/\W/g, "")}/main/build/manifest.json`,
  game: "cyberpunk2077",
  version: "1.4.2",
  gameVersion: "2.31",
  endorsements: null,
  downloads: null,
  adult: false,
  verified: true,
  own: false,
  installed: false,
  ...extra,
});

const mockTessera: TesseraBuild[] = [
  tesseraBuild("LYNO//HARDWIRED", 0, { author: "ItsLyno", summary: "Night City, переписанный под живую игру", installed: true, id: LYNO_MANIFEST, manifest: LYNO_MANIFEST }),
  tesseraBuild("Chrome Nights", 1, { author: "Vex", summary: "Сборка про ночной город и машины" }),
  tesseraBuild("Edge Lite", 2, { author: "nomad", summary: "Лёгкая сборка для слабых ПК", verified: false }),
].map((b) => ({ ...b, id: b.manifest }));

let libraryUrls: string[] = [];

const catalogNames = [
  "Cyber Engine Tweaks",
  "Better Vehicle Handling",
  "Appearance Menu Mod",
  "Night City Interactions",
  "Cyber Vehicle Overhaul",
  "Virtual Car Dealer",
  "Immersive Rippers",
  "Better Netrunning",
  "Weather Probability Rebalance",
  "Street Vendors",
  "Nova LUT",
  "Preem Water",
  "Ripperdoc Reworked",
  "Night Market Clothes",
  "Better Apartments",
  "Wannabe Edgerunner",
  "Silent Silencers",
  "Better Lighting",
  "Limited HUD",
  "Kiroshi Crowd Scanner",
  "Cyberware Overhaul",
  "Mileage Counter",
  "Better Minimap",
  "Gun Mods Rebalance",
  "Fast Travel Overhaul",
];

const catalogMods = catalogNames.map((name, i) => ({
  modId: 100 + i * 37,
  name,
  summary: `${name}: мод для проверки каталога без настоящего Nexus.`,
  version: `1.${i}`,
  author: i % 3 ? "modder" : "NC Modding Collective",
  downloads: 3_000_000 - i * 117_000,
  endorsements: 90_000 - i * 3_300,
  createdAt: new Date(Date.UTC(2026, 10, 28 - i)).toISOString(),
  updatedAt: new Date(Date.UTC(2026, 11, 10 - i)).toISOString(),
  adult: i === 7,
  category: ["Gameplay", "Vehicles", "Visuals and Graphics", "User Interface"][i % 4],
  thumbnail: null,
  picture: null,
  pageUrl: `https://www.nexusmods.com/cyberpunk2077/mods/${100 + i * 37}`,
  filesUrl: `https://www.nexusmods.com/cyberpunk2077/mods/${100 + i * 37}?tab=files`,
}));

const mockSummaries = [
  "Перерабатывает систему целиком: больше вариантов, меньше рутины.",
  "Small fixes that make Night City feel alive, no performance cost.",
  "Полностью настраивается через Mod Settings прямо в игре.",
  "High quality 4K assets with optimized memory usage and LODs.",
  "Исправляет давнюю ошибку игры, которую так и не закрыли патчем.",
];

function mockCard(modId: number): ModCard {
  const row = [...mods, ...userMods].find((r) => r.kind === "mod" && r.nexusUrl?.endsWith(`/mods/${modId}`));
  const name = row?.kind === "mod" ? row.name : `Mod ${modId}`;
  return {
    modId,
    summary: mockSummaries[modId % mockSummaries.length],
    cover: modId % 6 === 0 ? null : mockPicture(name, (modId * 47) % 360),
  };
}

let nexusHandlers: NexusHandlers | null = null;
let jobSeq = 0;

// A FOMOD installer: the second step shows only for the athletic body, like a flag dependency.
const fomodOutline: FomodOutline = {
  name: "Better Lightning",
  image: null,
  steps: [
    {
      name: "Основной вариант",
      groups: [
        {
          name: "Яркость",
          kind: "exactlyOne",
          plugins: [
            { name: "Мягкий свет", description: "Ближе к ванильной игре: ночи темнее, неон не слепит.", image: null },
            { name: "Кинематографичный", description: "Контрастнее и насыщеннее. Рекомендуется для HDR.", image: null },
          ],
        },
      ],
    },
    {
      name: "Дополнения",
      groups: [
        {
          name: "Модули",
          kind: "any",
          plugins: [
            { name: "Объёмный туман", description: "Требует Nova LUT.", image: null },
            { name: "Отражения в лужах", description: "Тяжело для видеокарты.", image: null },
          ],
        },
        {
          name: "Совместимость",
          kind: "atMostOne",
          plugins: [
            { name: "Патч для Nova LUT", description: "Не нужен: Nova LUT уже учтён.", image: null },
            { name: "Патч для ReShade", description: "Если вы пользуетесь ReShade.", image: null },
          ],
        },
      ],
    },
  ],
};

function fomodEval(sel: FomodSelection): FomodState {
  const first = sel[0]?.[0] ?? [1];
  const visible = [true, first[0] === 1];
  const kinds: FomodState["kinds"] = [
    [["optional", "recommended"]],
    [
      ["optional", "optional"],
      ["notUsable", "optional"],
    ],
  ];
  const second = visible[1] ? (sel[1] ?? [[], []]).map((g, i) => g.filter((p) => kinds[1][i][p] !== "notUsable").slice(0, i === 1 ? 1 : 2)) : [];
  const selection = [[first], second];
  return { visible, kinds, selection, valid: [first.length === 1, true] };
}

async function simulateDownload(job: NexusJob, fomod = false) {
  const emit = (patch: Partial<NexusJob>) => {
    job = { ...job, ...patch };
    jobs = jobs.map((j) => (j.id === job.id ? job : j));
    nexusHandlers?.job(job);
  };
  await delay(400);
  const total = 12 * MB;
  emit({ title: job.title ?? "Better Lightning", fileTitle: "Main File", version: "3.2", replaces: "Better Lightning", state: { kind: "downloading", done: 0, total } });
  for (let done = 0; done <= total; done += total / 20) {
    if (jobs.find((j) => j.id === job.id)?.state.kind === "cancelled") return;
    emit({ state: { kind: "downloading", done, total } });
    await delay(120);
  }
  if (fomod) {
    emit({ state: { kind: "choosing" } });
    return;
  }
  // A Nexus download only lands in the downloads.
  emit({ state: { kind: "done", outcome: { kind: "downloaded", replaces: "Better Lightning" } } });
  nexusHandlers?.changed();
}

async function simulateFomodInstall(id: number) {
  const emit = (state: NexusJob["state"]) => {
    jobs = jobs.map((j) => (j.id === id ? { ...j, state } : j));
    const job = jobs.find((j) => j.id === id);
    if (job) nexusHandlers?.job(job);
  };
  emit({ kind: "installing" });
  await delay(600);
  emit({ kind: "done", outcome: { kind: "installed", folder: "Better Lightning" } });
  nexusHandlers?.changed();
}

function useInstance(entry: InstanceEntry) {
  const instances = settings.instances.some((i) => i.dir === entry.dir) ? settings.instances : [...settings.instances, entry];
  const games = settings.games.includes(entry.game) ? settings.games : [...settings.games, entry.game];
  settings = { ...settings, activeGame: entry.game, instanceDir: entry.dir, instances, games };
  status = { ...status, mo2Installed: true, installedVersion: entry.modpack ? build.installedVersion : null };
  ownProfiles[entry.dir] ??= { list: ["Default"], selected: "Default" };
}

const PLUGINS = "C:\\Users\\V\\AppData\\Local\\dev.lyno.hardwired\\plugins";
const BG3 = `${PLUGINS}\\bg3`;
const WITCHER2 = `${PLUGINS}\\witcher2`;
let mockPlugins = [WITCHER2, BG3];

const GAMES: { id: string; name: string; exe: string; accent: string | null; dir: string | null; store: string | null; plugin: string | null }[] = [
  { id: "cyberpunk2077", name: "Cyberpunk 2077", exe: "bin/x64/Cyberpunk2077.exe", accent: "#f3e600", dir: "D:\\SteamLibrary\\steamapps\\common\\Cyberpunk 2077", store: "Steam", plugin: null },
  { id: "stardewvalley", name: "Stardew Valley", exe: "Stardew Valley.exe", accent: "#8fd14f", dir: "C:\\GOG Games\\Stardew Valley", store: "GOG", plugin: null },
  { id: "witcher3", name: "The Witcher 3", exe: "bin/x64/witcher3.exe", accent: "#e0453a", dir: null, store: null, plugin: null },
  { id: "noita", name: "Noita", exe: "noita.exe", accent: null, dir: null, store: null, plugin: null },
  { id: "witcher2", name: "The Witcher 2", exe: "bin/witcher2.exe", accent: null, dir: null, store: null, plugin: WITCHER2 },
];

let mockSmapi: string | null = null;

const ownProfiles: Record<string, { list: string[]; selected: string }> = {};

function ownOf(dir: string) {
  return (ownProfiles[dir] ??= { list: ["Default", "Тест модов"], selected: "Default" });
}

function activeOwn() {
  if (settings.instances.find((i) => i.dir === settings.instanceDir)?.modpack) throw new Error("Профили сборки пишет лаунчер: создавайте свои в своём Mod Organizer 2");
  return ownOf(settings.instanceDir);
}

function freeProfileName(own: { list: string[] }, name: string) {
  const n = name.trim();
  if (!n) throw new Error("Название не может быть пустым");
  if (own.list.some((p) => p.toLowerCase() === n.toLowerCase())) throw new Error(`Профиль «${n}» уже есть`);
  return n;
}

type MockUndoEntry = { label: string; before: { build: typeof build; userMods: typeof userMods }; after: { build: typeof build; userMods: typeof userMods } };
const mockUndo: MockUndoEntry[] = [];
const mockRedo: MockUndoEntry[] = [];
const mockUndoStatus = (): UndoStatus => ({
  undo: mockUndo.at(-1)?.label ?? null,
  redo: mockRedo.at(-1)?.label ?? null,
});
function recordMockUndo(label: string, change: () => void) {
  const before = { build: structuredClone(build), userMods: structuredClone(userMods) };
  change();
  const after = { build: structuredClone(build), userMods: structuredClone(userMods) };
  mockRedo.length = 0;
  mockUndo.push({ label, before, after });
  if (mockUndo.length > 30) mockUndo.shift();
}

export const mock = {
  getSettings: async () => settings,
  saveSettings: async (s: Settings) => {
    if (s.authorMode && !settings.authorMode) throw new Error("Режим автора включается по токену GitHub: «Я автор сборки» внизу настроек");
    settings = { ...s, activeGame: settings.activeGame, instanceDir: settings.instanceDir, instances: settings.instances, games: settings.games };
    status = { ...status, gameDir: gameDir(s), gameFound: !!gameDir(s) };
  },
  detectGames: async (): Promise<GameInstall[]> => [{ path: "D:\\SteamLibrary\\steamapps\\common\\Cyberpunk 2077", store: "Steam" }],
  getStatus: async () => status,
  fetchBuild: async () => {
    await delay(200);
    return settings.instances.find((i) => i.dir === settings.instanceDir)?.modpack ? build : null;
  },
  localBuild: async () => {
    return settings.instances.find((i) => i.dir === settings.instanceDir)?.modpack ? build : null;
  },
  applyInstallWizard: async (answers: Answers) => {
    await delay(300);
    if (status.gameRunning || status.mo2Running) throw new Error("Закройте игру и Mod Organizer 2, чтобы менять моды");
    const asked = new Set(mockSetup.pages.flatMap((p) => p.items.flatMap((i) => (i.kind === "question" ? i.choices.flatMap((c) => c.mods) : []))));
    const picked = new Set(
      mockSetup.pages.flatMap((p) => p.items.flatMap((i) => (i.kind === "question" ? i.choices.filter((c) => answers.questions[i.id]?.includes(c.id)).flatMap((c) => c.mods) : []))),
    );
    build = {
      ...build,
      mods: build.mods.map((m) => (m.kind === "mod" && asked.has(m.id) ? { ...m, enabled: picked.has(m.id), removed: !picked.has(m.id) && !m.installed } : m)),
      setup: { ...setupInfo(), answers, pending: [] },
    };
    return build.mods.some((m) => m.kind === "mod" && picked.has(m.id) && !m.installed) || !build.upToDate;
  },
  setupImages: async () => {
    await delay(200);
    return mockImages;
  },
  startUpdate: async () => {
    if (settings.authorMode) throw new Error(AUTHOR_MODE_NO_UPDATE);
    cancelled = false;
    status = { ...status, updating: true };
    void simulateUpdate();
  },
  cancelUpdate: async () => {
    cancelled = true;
    status = { ...status, updating: false };
  },
  verifyBuild: () => simulateVerify(),
  cancelVerify: async () => {
    verifyCancelled = true;
  },
  startRepair: async (_ids: string[], _base: boolean, _resetSettings: boolean) => {
    if (settings.authorMode) throw new Error(AUTHOR_MODE_NO_UPDATE);
    cancelled = false;
    status = { ...status, updating: true };
    void simulateUpdate();
  },
  removeBuildMod: async (id: string) => {
    const mod = build.mods.find((m) => m.kind === "mod" && m.id === id);
    const label = `Удаление «${mod?.kind === "mod" ? (mod.title ?? mod.name) : id}»`;
    recordMockUndo(label, () => {
      build = { ...build, mods: build.mods.map((m) => (m.kind === "mod" && m.id === id ? { ...m, removed: true, installed: false } : m)) };
    });
  },
  restoreBuildMod: async (id: string) => {
    recordMockUndo(`Возврат «${id}»`, () => {
      build = { ...build, mods: build.mods.map((m) => (m.kind === "mod" && m.id === id ? { ...m, removed: false } : m)) };
    });
  },
  setModEnabled: async (id: string, enabled: boolean): Promise<boolean> => {
    if (status.gameRunning || status.mo2Running) throw new Error("Закройте игру и Mod Organizer 2, чтобы включать и выключать моды");
    const mod = build.mods.find((m) => m.kind === "mod" && m.id === id);
    const name = mod?.kind === "mod" ? mod.name : id;
    recordMockUndo(`${enabled ? "Включение" : "Выключение"} «${name}»`, () => {
      build = { ...build, mods: build.mods.map((m) => (m.kind === "mod" && m.id === id ? { ...m, enabled } : m)) };
    });
    return false;
  },
  authorWizard: async (): Promise<Setup | null> => authorDraft,
  authorSetupImages: async () => ({ ...mockImages }),
  authorSetupReadImage: async (_path: string) => mockPicture("Ваш скриншот", Math.floor(Math.random() * 360)),
  authorSetupNexusImage: async (_game: string, modId: number) => {
    await delay(400);
    return mockPicture(`Nexus #${modId}`, modId % 360);
  },
  authorSetupSaveImage: async (data: string) => {
    const name = `img-${Math.random().toString(36).slice(2, 8)}.jpg`;
    mockImages[name] = data;
    return name;
  },
  pickImage: async () => "C:\\Users\\V\\Pictures\\shot.png",
  authorFomodMods: async () => {
    await delay(500);
    return ["Appearance Menu Mod", "Cyber Engine Tweaks", "Hyst Body"];
  },
  authorSaveWizard: async (setup: Setup) => {
    await delay(200);
    authorDraft = setup;
  },
  authorMetadata: async (): Promise<MetadataRow[]> => build.mods.flatMap((m) => m.kind === "mod" ? [{ folder: m.name, metadata: {
    id: m.id, title: m.title ?? "", author: m.author ?? "", description: m.description ?? "", core: !m.optional, requires: m.requires,
  } }] : []),
  authorSaveMetadata: async (folder: string, metadata: AuthorMetadata) => {
    build = { ...build, mods: build.mods.map((m) => m.kind === "mod" && m.name === folder ? {
      ...m, title: metadata.title || null, author: metadata.author || null, description: metadata.description || null, optional: !metadata.core, requires: metadata.requires,
    } : m) };
  },
  authorChanges: async (): Promise<Pending> => {
    await delay(150);
    return pending;
  },
  authorAdopt: async () => {
    await delay(300);
    status = { ...status, installedVersion: build.latestVersion };
    build = { ...build, installedVersion: build.latestVersion, upToDate: true, changes: 0, downloadSize: 0 };
  },
  authorRollback: async (_id: string, _folder: string, _keepSettings: boolean) => {
    if (status.gameRunning || status.mo2Running) throw new Error("Закройте игру и Mod Organizer 2: они держат файлы мода");
    cancelled = false;
    status = { ...status, updating: true };
    void simulateUpdate();
  },
  authorEnable: async (repo: string | null, token: string | null) => {
    await delay(400);
    const trimmedRepo = repo?.trim() || (settings.activeGame === "cyberpunk2077" ? "ItsLyno/Tessera" : "");
    const parts = trimmedRepo.split("/").filter(Boolean);
    if (parts.length < 2) {
      throw new Error("Укажите репозиторий GitHub в формате владелец/название");
    }
    if (token && !token.startsWith("github_pat_")) {
      throw new Error(`Токен не подходит: repository ${trimmedRepo}: GitHub answered 401: Bad credentials (the token is wrong or expired)`);
    }
    if (token) secrets.github = true;
    const { [settings.activeGame]: _, ...rest } = settings.authorRepos;
    const defaultRepo = settings.activeGame === "cyberpunk2077" ? "ItsLyno/Tessera" : null;
    const authorRepos = trimmedRepo === defaultRepo ? rest : { ...rest, [settings.activeGame]: trimmedRepo };
    settings = { ...settings, authorMode: true, authorRepos };
  },
  authorSecrets: async () => ({ ...secrets }),
  authorSetSecret: async (secret: Secret, value: string | null) => {
    await delay(400);
    if (secret === "githubToken" && value && !value.startsWith("github_pat_")) {
      throw new Error("Токен не подходит: repository ItsLyno/Tessera: GitHub answered 401: Bad credentials (the token is wrong or expired)");
    }
    secrets[secret === "githubToken" ? "github" : "nexus"] = !!value;
  },
  authorBuilt: async () => built,
  buildVersions: async () => {
    await delay(200);
    return publishedBuilds.filter((b) => b.version !== status.installedVersion);
  },
  switchBuild: async (commit: string) => {
    if (status.gameRunning || status.mo2Running) throw new Error("Закройте игру и Mod Organizer 2 перед сменой версии");
    const to = publishedBuilds.find((b) => b.commit === commit)?.version;
    if (!to) throw new Error("Не удалось загрузить эту версию: GitHub answered 404");
    cancelled = false;
    status = { ...status, updating: true };
    void simulateUpdate(to);
  },
  authorVersions: async (): Promise<Versions> => {
    await delay(200);
    return { revertedFrom, builds: publishedBuilds };
  },
  authorRevert: async (commit: string) => {
    if (status.gameRunning || status.mo2Running) throw new Error("Закройте игру и Mod Organizer 2 перед откатом");
    const to = publishedBuilds.find((b) => b.commit === commit)?.version;
    if (!to) throw new Error("Не удалось загрузить эту версию: GitHub answered 404");
    cancelled = false;
    status = { ...status, updating: true };
    revertedFrom = to === build.latestVersion ? null : build.latestVersion;
    void simulateUpdate(to);
  },
  authorPreflight: async (gameVersion: string) => {
    await delay(150);
    const warnings = ['"Glitch Effects Tweaks": no Nexus mod id in meta.ini, no link in the launcher'];
    if (gameVersion !== build.gameVersion) {
      warnings.push(`game version "${gameVersion}" given, but the game this instance runs is patch ${build.gameVersion}: players are checked against ${build.gameVersion}`);
    }
    return warnings;
  },
  authorBuild: async (version: string, gameVersion: string, notes: string[], name?: string | null, _about?: About | null) => {
    if (status.gameRunning || status.mo2Running) throw new Error("Закройте игру и Mod Organizer 2: MO2 переписывает список модов при выходе");
    if (status.installedVersion !== null && build.latestVersion !== status.installedVersion && revertedFrom !== build.latestVersion) {
      throw new Error(`Опубликована версия ${build.latestVersion}, а установлена ${status.installedVersion}. Сначала примите опубликованную версию.`);
    }
    if (name?.trim()) build = { ...build, name: name.trim() };
    built = null;
    void simulateBuild(version, gameVersion, notes);
  },
  authorPublish: async () => {
    if (!secrets.github) throw new Error("Добавьте токен GitHub");
    void simulatePublish();
  },
  authorChannels: async () => ({ beta: channels.beta, release: channels.release }),
  authorPromote: async () => {
    void (async () => {
      author?.({ kind: "log", line: `Сейчас в релизе версия ${channels.release}` });
      for (let i = 1; i <= 40; i += 3) {
        author?.({ kind: "step", index: i, total: 40, label: "Проверка частей по HTTP" });
        await delay(40);
      }
      channels = { ...channels, release: channels.beta };
      author?.({ kind: "finished", job: "promote", ok: true, error: null });
    })();
  },
  authorCancel: async () => {
    authorCancelled = true;
  },
  onAuthorEvent: async (h: (e: AuthorEvent) => void) => {
    // StrictMode subscribes the same handler twice: a wrapper per subscription
    // keeps the first unsubscribe from dropping the second one.
    const mine = (e: AuthorEvent) => h(e);
    author = mine;
    return () => {
      if (author === mine) author = null;
    };
  },
  openModFolder: async (_id: string) => {},
  openFolder: async (_folder: Folder) => {},
  launchGame: async () => {
    status = { ...status, gameRunning: true, gameStarted: Math.floor(Date.now() / 1000) };
    setTimeout(() => (status = { ...status, gameRunning: false }), 8000);
  },
  stopGame: async () => {
    status = { ...status, gameRunning: false };
  },
  modlistHistory: async (): Promise<HistoryRow[]> => [
    { id: Date.now() - 4 * 60_000, label: "Перед выключением «Stealth Overhaul»", more: 3, build: "1.3.2", diff: { switched: 4, off: 0, gone: 0, moved: false }, blocked: null },
    { id: Date.now() - 50 * 60_000, label: "Перед запуском игры", more: 0, build: "1.3.2", diff: { switched: 4, off: 1, gone: 0, moved: true }, blocked: null },
    { id: Date.now() - 3 * 86_400_000, label: "Перед обновлением сборки до 1.3.2", more: 0, build: "1.3.1", diff: { switched: 2, off: 1, gone: 1, moved: true }, blocked: "Список сборки 1.3.1: после обновления сборки его не вернуть" },
  ],
  modlistRestore: async (_id: number) => {
    if (status.gameRunning || status.mo2Running) throw new Error("Закройте игру и Mod Organizer 2, чтобы менять моды");
    await delay(300);
  },
  modlistUndoStatus: async (): Promise<UndoStatus> => mockUndoStatus(),
  modlistUndo: async (): Promise<UndoResult> => {
    if (status.gameRunning || status.mo2Running) throw new Error("Закройте игру и Mod Organizer 2, чтобы менять моды");
    const entry = mockUndo.pop();
    if (!entry) return { label: null, status: mockUndoStatus() };
    build = structuredClone(entry.before.build);
    userMods = structuredClone(entry.before.userMods);
    mockRedo.push(entry);
    return { label: entry.label, status: mockUndoStatus() };
  },
  modlistRedo: async (): Promise<UndoResult> => {
    if (status.gameRunning || status.mo2Running) throw new Error("Закройте игру и Mod Organizer 2, чтобы менять моды");
    const entry = mockRedo.pop();
    if (!entry) return { label: null, status: mockUndoStatus() };
    build = structuredClone(entry.after.build);
    userMods = structuredClone(entry.after.userMods);
    mockUndo.push(entry);
    return { label: entry.label, status: mockUndoStatus() };
  },
  backupList: async (): Promise<BackupList> => {
    const list = backupsByGame[settings.activeGame] ?? [];
    const storeBytes = list.reduce((sum, b) => sum + b.storedBytes, 0);
    return {
      backups: list,
      storeBytes,
      storeDir: `C:\\Users\\V\\AppData\\Local\\dev.lyno.hardwired\\backups\\${settings.activeGame}`,
    };
  },
  backupCreate: async (name: string | null, scope: BackupScope) => {
    if (status.gameRunning || status.mo2Running) throw new Error("Закройте игру и Mod Organizer 2 перед созданием бекапа");
    backupCancelled = false;
    status = { ...status, backingUp: true };
    const total = scope === "configOnly" ? 12 * MB : scope === "userAndConfig" ? 800 * MB : 18 * GB;
    backupProgress?.({ kind: "step", index: 1, total: 3, label: "Сканирование файлов" });
    await delay(100);
    backupProgress?.({ kind: "step", index: 2, total: 3, label: "Сохранение файлов" });
    for (let i = 1; i <= 4; i++) {
      if (backupCancelled) {
        status = { ...status, backingUp: false };
        backupFinished?.({ ok: false, action: "create", error: null });
        return;
      }
      await delay(80);
      backupProgress?.({ kind: "bytes", done: (total * i) / 4, total });
    }
    const now = Date.now();
    const list = backupsByGame[settings.activeGame] ?? [];
    const active = settings.instances.find((i) => i.dir === settings.instanceDir);
    const created: BackupSummary = {
      id: now,
      name: name?.trim() || `${active?.name ?? settings.activeGame} (ручной)`,
      game: settings.activeGame,
      instanceName: active?.name ?? settings.activeGame,
      instanceDir: settings.instanceDir,
      buildVersion: status.installedVersion,
      scope,
      trigger: "manual",
      createdAt: now,
      totalFiles: scope === "configOnly" ? 42 : 1420,
      totalBytes: total,
      storedBytes: list.length === 0 ? total : Math.round(total * 0.05),
      modsCount: scope === "configOnly" ? 0 : scope === "userAndConfig" ? 12 : 164,
    };
    backupsByGame = { ...backupsByGame, [settings.activeGame]: [created, ...list] };
    status = { ...status, backingUp: false };
    backupProgress?.({ kind: "done" });
    backupFinished?.({ ok: true, action: "create", error: null });
  },
  backupRestore: async (_id: number, backupBefore: boolean) => {
    if (status.gameRunning || status.mo2Running) throw new Error("Закройте игру и Mod Organizer 2 перед восстановлением бекапа");
    backupCancelled = false;
    status = { ...status, backingUp: true };
    if (backupBefore) {
      const now = Date.now();
      const list = backupsByGame[settings.activeGame] ?? [];
      const active = settings.instances.find((i) => i.dir === settings.instanceDir);
      const safety: BackupSummary = {
        id: now,
        name: "Перед восстановлением бекапа",
        game: settings.activeGame,
        instanceName: active?.name ?? settings.activeGame,
        instanceDir: settings.instanceDir,
        buildVersion: status.installedVersion,
        scope: "full",
        trigger: "autoBeforeRestore",
        createdAt: now,
        totalFiles: 1420,
        totalBytes: 18 * GB,
        storedBytes: 300 * MB,
        modsCount: 164,
      };
      backupsByGame = { ...backupsByGame, [settings.activeGame]: [safety, ...list] };
    }
    backupProgress?.({ kind: "step", index: 2, total: 3, label: "Восстановление файлов" });
    await delay(200);
    status = { ...status, backingUp: false };
    backupProgress?.({ kind: "done" });
    backupFinished?.({ ok: true, action: "restore", error: null });
  },
  backupDelete: async (id: number): Promise<GcReport> => {
    const list = backupsByGame[settings.activeGame] ?? [];
    const target = list.find((b) => b.id === id);
    backupsByGame = { ...backupsByGame, [settings.activeGame]: list.filter((b) => b.id !== id) };
    return { removedBlobs: target ? 4 : 0, freedBytes: target?.storedBytes ?? 0 };
  },
  backupCancel: async () => {
    backupCancelled = true;
  },
  bisectStatus: async (): Promise<BisectStatus> => ({
    session: bisect && bisectView(bisect),
    benchmark: true,
    candidates: bisect ? [] : Array.from({ length: 23 }, (_, i) => `Mod ${i + 1}`),
    categoryCount: 4,
  }),
  bisectStart: async (benchmark: boolean, _byCategory: boolean, keep: string[]): Promise<BisectView> => {
    if (status.gameRunning || status.mo2Running) throw new Error("Закройте игру и Mod Organizer 2, чтобы менять моды");
    const suspects = Array.from({ length: 23 }, (_, i) => `Mod ${i + 1}`).filter((m) => !keep.includes(m));
    bisect = { benchmark, kept: [], suspects, full: !benchmark, lo: null, hi: suspects.length, skipped: [], outcome: null, fps: { full: null, clean: null, last: null }, runAt: null, past: [] };
    return bisectView(bisect);
  },
  bisectAnswer: async (verdict: BisectVerdict): Promise<BisectView> => {
    bisectAnswerMock(verdict);
    return bisectView(bisect!);
  },
  bisectBack: async (): Promise<BisectView> => {
    if (!bisect) throw new Error("Поиск сломанного мода не идёт");
    const prev = bisect.past.at(-1);
    if (prev) bisect = { ...prev, runAt: null, past: bisect.past.slice(0, -1) };
    return bisectView(bisect);
  },
  bisectNextRound: async (): Promise<BisectView> => {
    throw new Error("В демо второй круг не показывается");
  },
  bisectMeasure: async (manualFps: number | null): Promise<BisectView> => {
    if (!bisect) throw new Error("Поиск сломанного мода не идёт");
    const t = bisectTest(bisect);
    const fps = manualFps ?? (bisectEnabled(bisect).includes(MOCK_CULPRIT) ? 41.5 : 71.8);
    const seen = { ...bisect.fps, last: fps };
    if (t?.[0] === "full") seen.full = fps;
    if (t?.[0] === "control" && seen.clean === null) seen.clean = fps;
    const slow = seen.full !== null && seen.clean !== null && fps < (seen.full + seen.clean) / 2;
    bisect.runAt = null;
    bisectAnswerMock(t?.[0] === "full" || slow ? "bug" : "clean");
    bisect.fps = seen;
    return bisectView(bisect);
  },
  bisectFinish: async (disable: boolean): Promise<string[]> => {
    const found = bisect?.outcome?.kind === "found" ? bisect.outcome.mods : [];
    bisect = null;
    return disable ? found : [];
  },
  modConflicts: async (): Promise<Conflicts> => {
    await delay(400);
    const lut = ["engine/config/platform/pc/rendering.ini", "r6/config/settings/platform/pc/options.json"];
    const textures = Array.from({ length: 14 }, (_, i) => `archive/pc/mod/basegame_texture_${String(i + 1).padStart(2, "0")}.archive`);
    const meshes = ["1408862094723558931", "2716335517390158802", "5520916358128847003", "9071245503367161188"];
    return {
      mods: ["Nova LUT", "Ultra Plus", "Immersive Rippers", "Appearance Menu Mod", "Darker Nights", "Better Lightning", OVERWRITE],
      files: [
        { modFolder: "Nova LUT", wins: [], loses: [{ modFolder: "Ultra Plus", files: [lut[0]] }], files: 6, lost: 1 },
        { modFolder: "Ultra Plus", wins: [{ modFolder: "Nova LUT", files: [lut[0]] }], loses: [{ modFolder: OVERWRITE, files: [lut[1]] }], files: 9, lost: 1 },
        { modFolder: "Darker Nights", wins: [], loses: [{ modFolder: "Better Lightning", files: textures }], files: 14, lost: 14 },
        { modFolder: "Better Lightning", wins: [{ modFolder: "Darker Nights", files: textures }], loses: [], files: 20, lost: 0 },
        { modFolder: OVERWRITE, wins: [{ modFolder: "Ultra Plus", files: [lut[1]] }], loses: [], files: 3, lost: 0 },
      ],
      archives: [
        { modFolder: "Immersive Rippers", wins: [], loses: [{ archive: "immersive_rippers.archive", modFolder: "Appearance Menu Mod", other: "#AMM_Props.archive", resources: meshes.slice(0, 3) }], dead: [] },
        {
          modFolder: "Appearance Menu Mod",
          wins: [{ archive: "#AMM_Props.archive", modFolder: "Immersive Rippers", other: "immersive_rippers.archive", resources: meshes.slice(0, 3) }, { archive: "#AMM_Props.archive", modFolder: "Ultra Plus", other: "ultra_plus_lods.archive", resources: [meshes[3]] }],
          loses: [],
          dead: [],
        },
        { modFolder: "Ultra Plus", wins: [], loses: [{ archive: "ultra_plus_lods.archive", modFolder: "Appearance Menu Mod", other: "#AMM_Props.archive", resources: [meshes[3]] }], dead: ["ultra_plus_lods.archive"] },
      ],
      archiveOrder: "alphabetical",
      archiveLoad: ["#AMM_Props.archive", "immersive_rippers.archive", "ultra_plus_lods.archive"],
    };
  },
  lastRun: async (): Promise<RunReport | null> => ({
    scriptsFailed: true,
    problems: [
      {
        severity: "error",
        title: "At r6/scripts/StealthOverhaul/main.reds:41:9:\n    let npc = this.GetOwner() as NPCPuppet;\n  unresolved method GetOwner",
        hint: "Скрипт обращается к тому, чего нет. Чаще всего не хватает мода-зависимости или мод устарел после обновления игры.",
        source: "redscript",
        log: "r6/logs/redscript_rCURRENT.log",
        modFolder: "Stealth Overhaul",
        samples: ["[ERROR - Sat, 24 Oct 2026 18:20:01 +0300] At C:\\Games\\Cyberpunk 2077\\r6\\scripts\\StealthOverhaul\\main.reds:41:9:\n    let npc = this.GetOwner() as NPCPuppet;\n  unresolved method GetOwner"],
        count: 2,
        key: "redscript|Stealth Overhaul|r6/scripts/StealthOverhaul/main.reds:41:9:",
      },
      {
        severity: "error",
        title: "REDscript compilation has failed.",
        hint: "Итог сборки скриптов, причина — в ошибках выше.",
        source: "redscript",
        log: "r6/logs/redscript_rCURRENT.log",
        modFolder: null,
        samples: ["[ERROR - Sat, 24 Oct 2026 18:20:01 +0300] REDscript compilation has failed."],
        count: 1,
        key: "redscript||REDscript compilation has failed.",
      },
      {
        severity: "warning",
        title: "ArchiveXL (version: 1.2.0) is incompatible with the current patch. The requested runtime of the plugin is 2.1",
        hint: "Плагин не поддерживает эту версию игры. Нужна новая версия мода, пока его можно выключить.",
        source: "ArchiveXL",
        log: "red4ext/plugins/ArchiveXL/ArchiveXL.log",
        modFolder: "My Test Weapon",
        samples: ["[2026-10-24 18:20:03.120] [ArchiveXL] [error] Can't resolve archive\\pc\\mod\\testweapon.archive"],
        count: 1,
        key: "ArchiveXL|My Test Weapon|archive/pc/mod/testweapon.archive",
      },
    ],
  }),
  launchExecutable: async (_executable: string) => {},
  executables: async (): Promise<Executable[]> => [
    { title: "Cyberpunk 2077 (REDmod)", binary: "C:/Games/Cyberpunk 2077/bin/x64/Cyberpunk2077.exe" },
    { title: "REDmod", binary: "C:/Games/Cyberpunk 2077/tools/redmod/bin/redMod.exe" },
    { title: "WolvenKit", binary: "C:/Tools/WolvenKit/WolvenKit.exe" },
  ],
  openMo2: async () => {},
  exportReport: async () => {
    await delay(600);
    return "C:\\Users\\V\\Desktop\\Tessera-report-2026-10-04_18-20-00.zip";
  },
  launcherVersion: async () => "0.1.0",
  checkLauncherUpdate: async (): Promise<LauncherUpdate | null> => ({
    version: "0.2.0",
    currentVersion: "0.1.0",
    notes: "Отчёт для автора сборки, автообновление лаунчера",
  }),
  installLauncherUpdate: async () => {
    await delay(1500);
  },
  openUrl: async (url: string) => {
    window.open(url, "_blank");
  },
  nexusStatus: async () => {
    await delay(150);
    return nexus;
  },
  nexusSetKey: async (key: string) => {
    await delay(500);
    if (key.trim().length < 20) throw new Error("Nexus не принял ключ: проверьте, что он скопирован целиком");
    nexus = { ...nexus, keySaved: true, account: { name: "V", premium: false }, accountError: null };
    return nexus;
  },
  nexusLogout: async () => {
    nexus = { ...nexus, keySaved: false, account: null };
  },
  nexusSsoLogin: async (): Promise<NexusStatus> => {
    throw new Error("Вход через Nexus пока недоступен: вставьте ключ API");
  },
  nexusSsoCancel: async () => {},
  nxmRegister: async (): Promise<NxmHandler> => {
    nexus = { ...nexus, handler: { supported: true, ours: true, other: null } };
    return nexus.handler;
  },
  nxmUnregister: async (): Promise<NxmHandler> => {
    nexus = { ...nexus, handler: { supported: true, ours: false, other: "nxmhandler.exe" } };
    return nexus.handler;
  },
  nexusUpdates: async () => updatesView(),
  nexusCheck: async (_force: boolean) => {
    if (!nexus.account) throw new Error("Войдите в Nexus Mods в настройках");
    for (let done = 0; done <= 7; done++) {
      nexusHandlers?.check({ done, total: 7 });
      await delay(150);
    }
    checkedAt = now();
    return updatesView();
  },
  nexusCheckCancel: async () => {},
  nexusJobs: async () => jobs,
  nexusCancelJob: async (id: number) => {
    jobs = jobs.map((j) => (j.id === id ? { ...j, state: { kind: "cancelled" } } : j));
    const job = jobs.find((j) => j.id === id);
    if (job) nexusHandlers?.job(job);
  },
  nexusClearJobs: async () => {
    jobs = jobs.filter((j) => !["done", "failed", "cancelled"].includes(j.state.kind));
  },
  nexusDownload: async (game: string, modId: number, fileId: number) => {
    if (!nexus.account?.premium) throw new Error("Без Premium Nexus отдаёт файлы только по кнопке «Mod Manager Download» на сайте");
    const job: NexusJob = { id: ++jobSeq, source: "nexus", game, modId, fileId, title: null, fileTitle: null, version: null, replaces: null, needs: [], state: { kind: "queued" } };
    jobs = [...jobs, job];
    nexusHandlers?.job(job);
    // Every second download carries a FOMOD installer.
    void simulateDownload(job, jobSeq % 2 === 0);
    return job.id;
  },
  nexusCatalog: async (query: CatalogQuery): Promise<CatalogPage> => {
    await delay(300);
    const text = query.text.trim().toLowerCase();
    const found = catalogMods
      .filter((m) => (query.adult || !m.adult) && m.name.toLowerCase().includes(text))
      .filter((m) => query.category === null || m.category === query.category)
      .filter((m) => query.author === null || m.author.toLowerCase() === query.author.toLowerCase())
      .sort((a, b) =>
        query.sort === "endorsements"
          ? b.endorsements - a.endorsements
          : query.sort === "created"
            ? b.createdAt.localeCompare(a.createdAt)
            : b.updatedAt.localeCompare(a.updatedAt),
      );
    return { game: "cyberpunk2077", total: found.length, mods: found.slice(query.offset, query.offset + 30) };
  },
  libraryCollections: async (query: CollectionQuery): Promise<LibraryPage> => {
    await delay(300);
    const text = query.text.trim().toLowerCase();
    const found = mockCollections
      .filter((b) => (query.adult || !b.adult) && `${b.name} ${b.summary}`.toLowerCase().includes(text))
      .sort((a, b) =>
        query.sort === "updated" ? b.updatedAt.localeCompare(a.updatedAt)
          : query.sort === "endorsements" ? (b.endorsements ?? 0) - (a.endorsements ?? 0)
            : (b.downloads ?? 0) - (a.downloads ?? 0),
      );
    return { total: found.length, builds: found.slice(query.offset, query.offset + 30) };
  },
  libraryTessera: async (): Promise<TesseraView> => {
    await delay(400);
    return {
      builds: mockTessera.filter((b) => b.verified || libraryUrls.includes(b.manifest)).map((b) => ({ ...b, own: libraryUrls.includes(b.manifest) })),
      failed: libraryUrls.filter((u) => !mockTessera.some((b) => b.manifest === u)).map((manifest) => ({ manifest, verified: false, error: "HTTP 404" })),
      registryUnavailable: false,
    };
  },
  libraryPreview: async (input: string): Promise<TesseraBuild> => {
    await delay(300);
    const found = mockTessera.find((b) => input.includes(b.manifest) || input.includes(b.author));
    if (!found) throw new Error("Не удалось прочитать сборку: HTTP 404");
    return { ...found, own: libraryUrls.includes(found.manifest) };
  },
  libraryAdd: async (manifest: string) => {
    if (!libraryUrls.includes(manifest)) libraryUrls = [...libraryUrls, manifest];
  },
  libraryRemove: async (manifest: string) => {
    libraryUrls = libraryUrls.filter((u) => u !== manifest);
  },
  libraryInstall: async (manifest: string, dir?: string | null) => {
    await delay(300);
    const found = mockTessera.find((b) => b.manifest === manifest);
    if (!found) throw new Error("Не удалось прочитать сборку: 404");
    const known = settings.instances.find((i) => i.modpack === manifest);
    const slug = found.name.toLowerCase().replace(/\W+/g, "-");
    useInstance(known ?? { name: found.name, dir: dir?.trim() || `C:\\Users\\V\\AppData\\Local\\dev.lyno.hardwired\\games\\cyberpunk2077\\builds\\${slug}`, game: "cyberpunk2077", modpack: manifest });
    found.installed = true;
  },
  libraryTakeLink: async (): Promise<string | null> => null,
  onLibraryLink: async (_handler: () => void) => () => {},
  libraryWabbajack: async (_refresh: boolean): Promise<LibraryBuild[]> => {
    await delay(800);
    return mockWabbajack;
  },
  nexusCatalogFacets: async (adult: boolean): Promise<CatalogFacets> => {
    await delay(200);
    const counted = (names: string[]) => names.map((name, i) => ({ name, count: 5000 - i * 380 }));
    return {
      categories: counted(["Gameplay", "Armour and Clothing", "Appearance", "Weapons", "Visuals and Graphics", "User Interface", "Audio", "Vehicles"]),
      tags: counted(["Gameplay", "Quality of Life", "Clothing", "User Interface", "Weapons", "Vehicles", "Bug Fixes", "Overhaul", ...(adult ? ["Sexualised"] : [])]),
    };
  },
  nexusCatalogMod: async (modId: number): Promise<CatalogDetails> => {
    await delay(300);
    const file = (fileId: number, name: string, category: string, size: number) => ({
      file_id: fileId,
      name,
      version: "1.2",
      category_name: category,
      file_name: `${name}-${modId}-${fileId}.zip`,
      size_in_bytes: size,
      size_kb: null,
      uploaded_timestamp: now() - fileId * 3600,
    });
    const modInfo = catalogMods.find((m) => m.modId === modId) ?? {
      modId,
      name: `Mod ${modId}`,
      summary: "Описание мода с Nexus",
      version: "1.2",
      category: "Gameplay",
      author: "Author",
      downloads: 42_000,
      endorsements: 1_800,
      createdAt: "2026-08-01T12:00:00Z",
      updatedAt: "2026-09-20T12:00:00Z",
      adult: false,
      thumbnail: null,
      picture: null,
      pageUrl: `https://www.nexusmods.com/cyberpunk2077/mods/${modId}`,
      filesUrl: `https://www.nexusmods.com/cyberpunk2077/mods/${modId}?tab=files`,
    };
    return {
      modInfo,
      description:
        "[center][size=5]Описание мода с Nexus[/size]\n[i]BBCode, как на сайте[/i][/center]\n\n[b]Что делает:[/b]\n[list]\n[*]Переделывает освещение ночного города\n[*]Не трогает сохранения\n[/list]\n[heading]Требования[/heading]\n[list=1][*][url=https://www.nexusmods.com/cyberpunk2077/mods/107]Cyber Engine Tweaks[/url][*]ArchiveXL[/list]\n[line]\n[spoiler]Список изменений: 1.2 — исправлены тени[/spoiler]\n[quote]Лучший мод на свет. — игрок[/quote]",
      files: [file(2, "Main File", "MAIN", 12_400_000), file(3, "Optional Patch", "OPTIONAL", 820_000)],
      requirements: [
        { modId: 107, name: "Cyber Engine Tweaks", url: "https://www.nexusmods.com/cyberpunk2077/mods/107", notes: "", state: { kind: "installed", folder: "Cyber Engine Tweaks" } },
        { modId: 4198, name: "ArchiveXL", url: "https://www.nexusmods.com/cyberpunk2077/mods/4198", notes: "Нужна последняя версия", state: { kind: "missing" } },
      ],
    };
  },
  nexusModCards: async (_game: string, modIds: number[]): Promise<ModCard[]> => {
    await delay(300);
    return modIds.map(mockCard);
  },
  translateText: async (text: string) => {
    await delay(250);
    return text;
  },
  nexusResolveDownloads: async (mods: ResolveMod[]): Promise<FileDownload[]> => {
    await delay(200);
    return mods.map((m) => ({ game: "cyberpunk2077", modId: m.modId, fileId: 2, title: m.title }));
  },
  nexusOpenDownload: async (items: WebDownloadItem[]) => {
    if (items.length === 0) return;
    nexusHandlers?.webQueue(items);
    const first = items[0];
    const file = first.fileId === null ? "" : `&file_id=${first.fileId}&nmm=1`;
    window.open(`https://www.nexusmods.com/${first.game}/mods/${first.modId}?tab=files${file}`, "_blank");
    await delay(1500);
    nexusHandlers?.webQueue([]);
  },
  nexusWebQueue: async (): Promise<WebDownloadItem[]> => [],
  nexusLimits: async () => (nexus.account ? limits : null),
  downloadsRecent: async () => downloads,
  deleteDownload: async (file: string) => {
    downloads = downloads.filter((d) => d.fileName !== file);
  },
  installArchive: async (file: string, after: string | null, name: string | null = null) => {
    const job: NexusJob = {
      id: ++jobSeq,
      source: "file",
      game: "",
      modId: 0,
      fileId: 0,
      title: file.split(/[\\/]/).pop() ?? file,
      fileTitle: null,
      version: null,
      replaces: null,
      needs: [],
      state: { kind: "queued" },
    };
    jobs = [...jobs, job];
    nexusHandlers?.job(job);
    void simulateInstall(job.id, file, after, name);
    return job.id;
  },
  allowBackground: async (_path: string) => {},
  setWindowGlass: async (_enabled: boolean) => false,
  pickBackground: async (): Promise<string | null> => null,
  pickFolder: async (defaultPath?: string): Promise<string | null> => defaultPath ?? "D:\\Modding\\LYNO-HARDWIRED",
  defaultPaths: async () => ({
    buildDir: BUILD_DIR,
    mo2Dir: "C:\\Users\\V\\AppData\\Local\\dev.lyno.hardwired\\mo2",
  }),
  diskFree: async (path: string): Promise<number | null> => (path.trim() ? 186 * GB : null),
  pickArchives: async (): Promise<string[]> => ["C:\\Downloads\\Some Mod-123-1-0.zip"],
  archiveTarget: async (file: string): Promise<ArchiveTarget> => {
    const d = downloads.find((x) => x.fileName === file);
    const modName = d?.modName ?? file.split(/[\\/]/).pop() ?? file;
    const have = userMods.find((r): r is Extract<UserRow, { kind: "mod" }> => r.kind === "mod" && r.name === modName);
    return { modName, folder: d?.fileTitle ? `${modName} - ${d.fileTitle}` : modName, version: d?.version ?? null, replaces: have?.name ?? null, build: false, installedVersion: have?.version ?? null };
  },
  installRoots: async (_id: number) => {
    await delay(200);
    return mockRoots;
  },
  installSetRoot: async (id: number, _root: string) => {
    const job = jobs.find((j) => j.id === id);
    emitJob(id, { state: { kind: "installing" } });
    void simulateInstall(id, (job?.title ?? "mod").replace(/\.rar$/, ".zip"), null);
  },
  userMods: async () => userMods,
  setUserModEnabled: async (folder: string, enabled: boolean) => {
    recordMockUndo(`${enabled ? "Включение" : "Выключение"} «${folder}»`, () => {
      userMods = userMods.map((r) => (r.kind === "mod" && r.name === folder ? { ...r, enabled } : r));
    });
  },
  setModsEnabled: async (changes: ModSwitch[]): Promise<boolean> => {
    if (status.gameRunning || status.mo2Running) throw new Error("Закройте игру и Mod Organizer 2, чтобы включать и выключать моды");
    const label =
      changes.length === 1
        ? `${changes[0].enabled ? "Включение" : "Выключение"} «${changes[0].folder}»`
        : `${changes[0]?.enabled ? "Включение" : "Выключение"} ${changes.length} модов`;
    recordMockUndo(label, () => {
      for (const c of changes) {
        if (c.id) build = { ...build, mods: build.mods.map((m) => (m.kind === "mod" && m.id === c.id ? { ...m, enabled: c.enabled } : m)) };
        else userMods = userMods.map((r) => (r.kind === "mod" && r.name === c.folder ? { ...r, enabled: c.enabled } : r));
      }
    });
    return false;
  },
  openUserModFolder: async (_folder: string) => {},
  deleteMod: async (folder: string) => {
    recordMockUndo(`Удаление «${folder}»`, () => {
      userMods = userMods.filter((r) => (r.kind === "mod" ? r.name !== folder : userKey(r) !== folder));
    });
  },
  deleteMods: async (items: DeleteItem[]) => {
    if (items.length === 0) return;
    const label = items.length === 1 ? `Удаление «${items[0].label ?? items[0].folder}»` : `Удаление ${items.length} модов`;
    recordMockUndo(label, () => {
      for (const item of items) {
        if (item.id && !settings.authorMode) {
          build = { ...build, mods: build.mods.map((m) => (m.kind === "mod" && m.id === item.id ? { ...m, removed: true, installed: false } : m)) };
        } else {
          userMods = userMods.filter((r) => (r.kind === "mod" ? r.name !== item.folder : userKey(r) !== item.folder));
        }
      }
    });
  },
  renameMod: async (folder: string, name: string) => {
    if (userMods.some((r) => r.kind === "mod" && r.name === name)) throw new Error(`Мод «${name}» уже есть`);
    recordMockUndo(`Переименование «${folder}»`, () => {
      userMods = userMods.map((r) =>
        r.kind === "mod" && r.name === folder ? { ...r, name } : r.kind === "separator" && userKey(r) === folder ? { ...r, title: name } : r,
      );
    });
  },
  moveUserMod: async (folder: string, after: string | null) => {
    const row = userMods.find((r) => userKey(r) === folder);
    if (!row) throw new Error("Перетаскивать можно только ваши моды: порядок сборки задаёт её автор");
    recordMockUndo(`Перемещение «${folder}»`, () => {
      userMods = userMods.filter((r) => r !== row);
      place(row, after);
    });
  },
  moveUserMods: async (folders: string[], after: string | null) => {
    const label = folders.length === 1 ? `Перемещение «${folders[0]}»` : `Перемещение ${folders.length} модов`;
    recordMockUndo(label, () => {
      let cursor = after;
      for (const folder of folders) {
        const row = userMods.find((r) => userKey(r) === folder);
        if (!row) throw new Error("Перетаскивать можно только ваши моды: порядок сборки задаёт её автор");
        userMods = userMods.filter((r) => r !== row);
        place(row, cursor);
        cursor = folder;
      }
    });
  },
  addSeparator: async (title: string, after: string | null) => {
    if (userMods.some((r) => r.kind === "separator" && r.title === title)) throw new Error(`Разделитель «${title}» уже есть`);
    recordMockUndo(`Разделитель «${title}»`, () => {
      const at = after === null ? userMods.length : userMods.findIndex((r) => userKey(r) === after) + 1;
      userMods.splice(at, 0, { kind: "separator", title, color: null });
    });
  },
  setSeparatorColor: async (folder: string, color: string | null) => {
    recordMockUndo(`Цвет «${folder}»`, () => {
      userMods = userMods.map((r) => (r.kind === "separator" && userKey(r) === folder ? { ...r, color } : r));
    });
  },
  overwriteInfo: async (): Promise<OverwriteInfo> => overwrite,
  overwriteToMod: async (name: string) => {
    userMods = [...userMods, { kind: "mod", name, enabled: true, version: null, nexusUrl: null, after: null, buildId: null }];
    overwrite = { files: 0, size: 0, runtimeFiles: 0, runtimeSize: 0, keepFiles: 0, keepSize: 0, keepSample: [] };
  },
  moveOverwriteToMod: async (_folder: string) => {
    const moved = overwrite.keepFiles;
    overwrite = {
      files: overwrite.runtimeFiles,
      size: overwrite.runtimeSize,
      runtimeFiles: overwrite.runtimeFiles,
      runtimeSize: overwrite.runtimeSize,
      keepFiles: 0,
      keepSize: 0,
      keepSample: [],
    };
    return moved;
  },
  clearOverwriteRuntime: async () => {
    const removed = overwrite.runtimeFiles;
    overwrite = {
      files: overwrite.keepFiles,
      size: overwrite.keepSize,
      runtimeFiles: 0,
      runtimeSize: 0,
      keepFiles: overwrite.keepFiles,
      keepSize: overwrite.keepSize,
      keepSample: overwrite.keepSample,
    };
    return removed;
  },
  clearOverwrite: async () => {
    overwrite = { files: 0, size: 0, runtimeFiles: 0, runtimeSize: 0, keepFiles: 0, keepSize: 0, keepSample: [] };
  },
  overwriteLogs: async (): Promise<LogFile[]> => (overwrite.files ? Object.keys(mockLogs).map((path, i) => ({ path, size: mockLogs[path].length, modified: Date.now() - i * 60_000 })) : []),
  readOverwriteLog: async (path: string) => mockLogs[path] ?? "",
  reinstallMod: async (folder: string): Promise<number> => {
    throw new Error(`Архива мода «${folder}» нет в загрузках Mod Organizer 2: скачайте мод заново и перетащите его в список`);
  },
  instanceSelect: async (dir: string) => useInstance(settings.instances.find((i) => i.dir === dir)!),
  games: async (): Promise<Games> => {
    await delay(150);
    return {
      games: GAMES.filter((g) => !g.plugin || mockPlugins.includes(g.plugin)).map((g) => ({
        ...g,
        cover: null,
        instances: settings.instances.filter((i) => i.game === g.id).length,
        modpack: g.id === "cyberpunk2077" ? "LYNO//HARDWIRED" : null,
        requires: g.id === "stardewvalley" ? ["SMAPI"] : [],
        repo: g.id === "cyberpunk2077" ? (settings.authorRepos[g.id] ?? "ItsLyno/Tessera") : (settings.authorRepos[g.id] ?? null),
      })),
      errors: mockPlugins.includes(BG3) ? [{ dir: BG3, message: "api = 2: этот лаунчер читает api = 1" }] : [],
    };
  },
  pluginInstall: async (dir: string) => {
    await delay(300);
    if (!dir.toLowerCase().includes("witcher")) throw new Error(`Это не плагин игры, который можно поставить: ${dir}\\game.toml: No such file`);
    return "The Witcher 3";
  },
  pluginRemove: async (dir: string) => {
    mockPlugins = mockPlugins.filter((p) => p !== dir);
  },
  restart: async () => location.reload(),
  gameSelect: async (id: string) => {
    const first = settings.instances.find((i) => i.game === id);
    const dir = GAMES.find((g) => g.id === id)!.dir;
    const games = settings.games.includes(id) ? settings.games : [...settings.games, id];
    settings = { ...settings, activeGame: id, games, instanceDir: first?.dir ?? "", gameDirs: dir ? { ...settings.gameDirs, [id]: dir } : settings.gameDirs };
    status = { ...status, mo2Installed: !!first, installedVersion: first?.modpack ? build.installedVersion : null, gameDir: gameDir(settings), gameFound: !!dir };
  },
  gameRemove: async (id: string) => {
    const games = settings.games.filter((g) => g !== id);
    if (id !== settings.activeGame) {
      settings = { ...settings, games };
      return;
    }
    if (games.length === 0) throw new Error("Это единственная игра: сначала добавьте другую");
    await mock.gameSelect(games[0]);
    settings = { ...settings, games };
  },
  profiles: async (): Promise<InstanceProfiles[]> =>
    settings.instances
      .filter((i) => i.game === settings.activeGame)
      .map((i) => {
        const here = i.dir === settings.instanceDir;
        if (i.modpack) return { kind: "build" as const, name: i.name, dir: i.dir, active: here, installed: !here || !!status.installedVersion };
        const own = ownOf(i.dir);
        return { kind: "own" as const, name: i.name, dir: i.dir, active: here, profiles: own.list.map((name) => ({ name, active: here && own.selected === name })) };
      }),
  profileSelect: async (dir: string, name: string) => {
    const entry = settings.instances.find((i) => i.dir === dir)!;
    if (dir !== settings.instanceDir) useInstance(entry);
    ownOf(dir).selected = name;
  },
  profileCreate: async (name: string, _copyFrom: string | null) => {
    const own = activeOwn();
    const n = freeProfileName(own, name);
    own.list = [...own.list, n].sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase()));
    own.selected = n;
  },
  profileRename: async (from: string, to: string) => {
    const own = activeOwn();
    const n = freeProfileName(own, to);
    own.list = own.list.map((p) => (p === from ? n : p));
    if (own.selected === from) own.selected = n;
  },
  profileDelete: async (name: string) => {
    const own = activeOwn();
    if (own.list.length < 2) throw new Error("Это единственный профиль: без профиля MO2 не запустится");
    own.list = own.list.filter((p) => p !== name);
    if (own.selected === name) own.selected = own.list[0];
  },
  setCoop: async (active: boolean): Promise<boolean> => {
    status = { ...status, coopActive: active };
    return false;
  },
  instanceAdd: async (dir: string) => useInstance({ name: dir.split("\\").pop() ?? dir, dir, game: settings.activeGame, modpack: null }),
  instanceRemove: async (dir: string) => {
    const instances = settings.instances.filter((i) => i.dir !== dir);
    settings = { ...settings, instances };
    if (settings.instanceDir !== dir) return;
    const next = instances.find((i) => i.game === settings.activeGame);
    if (next) useInstance(next);
    else {
      settings = { ...settings, instanceDir: "" };
      status = { ...status, mo2Installed: false, installedVersion: null };
    }
  },
  instanceAddBuild: async (dir?: string | null) => useInstance({ name: "LYNO//HARDWIRED", dir: dir?.trim() || BUILD_DIR, game: "cyberpunk2077", modpack: LYNO_MANIFEST }),
  startMo2Setup: async (dir?: string | null) => {
    const target = dir?.trim() || "C:\\Users\\V\\AppData\\Local\\dev.lyno.hardwired\\mo2";
    const name = dir?.trim() ? (target.split(/[\\/]/).pop() ?? "Mod Organizer 2") : "Mod Organizer 2";
    progress?.({ kind: "step", index: 1, total: 2, label: "Скачивание Mod Organizer 2" });
    progress?.({ kind: "bytes", done: 18 * MB, total: 36 * MB });
    await delay(400);
    progress?.({ kind: "step", index: 2, total: 2, label: "Распаковка Mod Organizer 2" });
    progress?.({ kind: "bytes", done: 36 * MB, total: 36 * MB });
    await delay(400);
    useInstance({ name, dir: target, game: settings.activeGame, modpack: null });
    if (settings.activeGame === "stardewvalley") mockSmapi = "4.5.2";
    finished?.({ ok: true, error: null });
  },
  requires: async (): Promise<RequireInfo[]> => {
    await delay(200);
    const own = settings.instances.find((i) => i.dir === settings.instanceDir && !i.modpack);
    if (!own || settings.activeGame !== "stardewvalley") return [];
    return [{ name: "SMAPI", github: "Pathoschild/SMAPI", installed: mockSmapi, latest: "4.5.2", manual: false }];
  },
  startRequiresInstall: async () => {
    progress?.({ kind: "step", index: 1, total: 1, label: "Установка SMAPI" });
    progress?.({ kind: "bytes", done: 20 * MB, total: 40 * MB });
    await delay(600);
    mockSmapi = "4.5.2";
    finished?.({ ok: true, error: null });
  },
  // No Explorer in a browser.
  onFileDrop: async (_h: FileDropHandlers) => () => {},
  nexusFomod: async (_id: number): Promise<FomodWizard> => {
    await delay(300);
    const previous: FomodSelection = [[[1]], [[0], []]];
    return { outline: fomodOutline, images: {}, previous, state: fomodEval(previous) };
  },
  nexusFomodEval: async (_id: number, selection: FomodSelection) => fomodEval(selection),
  nexusFomodInstall: async (id: number, selection: FomodSelection) => {
    if (!fomodEval(selection).valid.every(Boolean)) throw new Error("Шаг «Основной вариант»: выберите варианты");
    void simulateFomodInstall(id);
  },
  wizardFomod: async (_id: string, choice: string | null): Promise<FomodWizard> => {
    await delay(300);
    const previous: FomodSelection | null = choice ? JSON.parse(choice) : null;
    return { outline: fomodOutline, images: {}, previous, state: fomodEval(previous ?? []) };
  },
  wizardFomodEval: async (_id: string, selection: FomodSelection) => fomodEval(selection),
  wizardFomodChoice: async (_id: string, selection: FomodSelection) => {
    const state = fomodEval(selection);
    if (!state.valid.every(Boolean)) throw new Error("Шаг «Основной вариант»: выберите варианты");
    return JSON.stringify(state.selection);
  },
  onCoversChanged: async (_handler: () => void) => () => {},
  onNexus: async (h: NexusHandlers) => {
    const mine = { ...h };
    nexusHandlers = mine;
    return () => {
      if (nexusHandlers === mine) nexusHandlers = null;
    };
  },
  onVerifyProgress: async (p: (e: UpdateEvent) => void) => {
    const mine = (e: UpdateEvent) => p(e);
    verifyProgress = mine;
    return () => {
      if (verifyProgress === mine) verifyProgress = null;
    };
  },
  onBackup: async (p: (e: BackupEvent) => void, f: (r: BackupFinished) => void) => {
    const [mineP, mineF] = [(e: BackupEvent) => p(e), (r: BackupFinished) => f(r)];
    backupProgress = mineP;
    backupFinished = mineF;
    return () => {
      if (backupProgress === mineP) backupProgress = null;
      if (backupFinished === mineF) backupFinished = null;
    };
  },
  onUpdate: async (p: (e: UpdateEvent) => void, f: (r: UpdateFinished) => void) => {
    const [mineP, mineF] = [(e: UpdateEvent) => p(e), (r: UpdateFinished) => f(r)];
    progress = mineP;
    finished = mineF;
    return () => {
      if (progress === mineP) progress = null;
      if (finished === mineF) finished = null;
    };
  },
};
