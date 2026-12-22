import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ModRow, UserRow } from "../api";
import { Mods } from "./Mods";

function makeMod(i: number): Extract<ModRow, { kind: "mod" }> {
  return {
    kind: "mod",
    id: `mod-${i}`,
    name: `Mod ${i}`,
    title: null,
    version: "1.0",
    author: null,
    nexusUrl: null,
    enabled: true,
    optional: true,
    description: null,
    requires: i > 0 ? [`mod-${i - 1}`] : [],
    size: 1024,
    outdated: false,
    installed: true,
    recent: null,
    damaged: false,
    published: true,
    removed: false,
  };
}

const state = vi.hoisted(() => {
  const mods: ModRow[] = [{ kind: "separator", title: "00 - Core - All", color: "#3cf2a0" }];
  for (let i = 0; i < 400; i += 1) mods.push(makeMod(i));
  const userMods: UserRow[] = [
    { kind: "mod", name: "User Mod A", enabled: true, version: "1.0", nexusUrl: null, after: null, buildId: null },
  ];
  return {
    settings: {
      activeGame: "cyberpunk2077",
      instanceDir: "/inst",
      instances: [{ name: "LYNO", dir: "/inst", game: "cyberpunk2077", modpack: "https://raw.githubusercontent.com/ItsLyno/Tessera/main/build/manifest.json" }],
      authorMode: false,
    },
    build: {
      name: "LYNO",
      latestVersion: "2.0",
      installedVersion: "2.0",
      gameVersion: "2.2",
      changelog: [],
      mods,
      upToDate: true,
      changes: 0,
      repairs: 0,
      downloadSize: 0,
      downloaded: 0,
      online: true,
      lastUpdate: null,
    },
    buildError: null,
    status: { mo2Installed: true, gameRunning: false, mo2Running: false, coopActive: false },
    progress: null,
    nexus: null,
    nexusUpdates: null,
    nexusChecking: null,
    userMods,
    drag: null,
    fileOver: false,
    overwrite: null,
    games: null,
    run: vi.fn(),
    setModEnabled: vi.fn(),
    checkNexus: vi.fn(),
    refreshUserMods: vi.fn(),
    refreshBuild: vi.fn(),
    refreshLocalMods: vi.fn(),
    refreshStatus: vi.fn(),
    installArchive: vi.fn(),
    openSettings: vi.fn(),
    verify: vi.fn(),
    startRepair: vi.fn(),
    startRollback: vi.fn(),
    undoStatus: { undo: null, redo: null },
    undoBusy: false,
    undoModlist: vi.fn(),
    redoModlist: vi.fn(),
  };
});

vi.mock("../store", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../store")>();
  const useApp = Object.assign(
    (selector?: (s: typeof state) => unknown) => (selector ? selector(state) : state),
    { getState: () => state, setState: vi.fn() },
  );
  return { ...actual, useApp };
});

describe("Mods page virtualization", () => {
  beforeEach(() => {
    vi.stubGlobal("localStorage", { getItem: (key: string) => (key === "mods.view" ? "order" : null), setItem: vi.fn() });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("virtualizes large mod lists so only the visible slice renders in DOM", () => {
    const html = renderToStaticMarkup(<Mods />);
    const renderedRows = (html.match(/data-row="/g) ?? []).length;
    expect(renderedRows).toBeGreaterThan(10);
    expect(renderedRows).toBeLessThan(80);
    expect(html).toContain(">400<");
    expect(html).toContain('data-row="Mod 0"');
    expect(html).not.toContain('data-row="Mod 399"');
  });

  it("shows overwrite breakdown badge when overwrite row is visible", () => {
    const prevMods = state.build.mods;
    const prevOverwrite = state.overwrite;
    try {
      state.build.mods = [{ kind: "separator", title: "00 - Core - All", color: "#3cf2a0" }, makeMod(0)];
      state.overwrite = {
        files: 5,
        size: 4096,
        runtimeFiles: 3,
        runtimeSize: 3072,
        keepFiles: 2,
        keepSize: 1024,
        keepSample: ["red4ext/plugins/mod_settings/user.ini"],
      } as never;
      const withSettings = renderToStaticMarkup(<Mods />);
      expect(withSettings).toContain("Overwrite");
      expect(withSettings).toContain("2 настройки");

      state.overwrite = {
        files: 3,
        size: 3072,
        runtimeFiles: 3,
        runtimeSize: 3072,
        keepFiles: 0,
        keepSize: 0,
        keepSample: [],
      } as never;
      const runtimeOnly = renderToStaticMarkup(<Mods />);
      expect(runtimeOnly).toContain("только кэш и логи");
    } finally {
      state.build.mods = prevMods;
      state.overwrite = prevOverwrite;
    }
  });
});

describe("Mods page overview", () => {
  beforeEach(() => {
    vi.stubGlobal("localStorage", { getItem: () => null, setItem: vi.fn() });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("is what a player of a build sees first: own mods on top, core folded, only visible rows", () => {
    const prev = state.build.mods;
    try {
      state.build.mods = [...prev, { ...makeMod(900), name: "RED4ext", requires: [], optional: false }];
      const html = renderToStaticMarkup(<Mods />);
      expect(html.indexOf('data-row="User Mod A"')).toBeLessThan(html.indexOf("Основа сборки"));
      expect(html).toContain("1 · всё в порядке");
      expect(html).not.toContain('data-row="RED4ext"');
      expect((html.match(/data-row="/g) ?? []).length).toBeLessThan(40);
    } finally {
      state.build.mods = prev;
    }
  });
});
