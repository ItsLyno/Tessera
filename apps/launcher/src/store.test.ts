import { beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "./api";
import { useApp } from "./store";

describe("refreshLocalMods", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    useApp.setState({
      settings: {
        activeGame: "cyberpunk2077",
        instanceDir: "/inst",
        instances: [{ name: "LYNO", dir: "/inst", game: "cyberpunk2077", modpack: "https://raw.githubusercontent.com/ItsLyno/Tessera/main/build/manifest.json" }],
        authorMode: false,
      } as never,
      build: null,
      buildError: null,
      userMods: null,
      overwrite: null,
    });
  });

  it("refreshes build, userMods, and overwrite locally without calling fetchBuild", async () => {
    const fetchBuildSpy = vi.spyOn(api, "fetchBuild");
    const localBuildSpy = vi.spyOn(api, "localBuild").mockResolvedValue({
      name: "LYNO",
      latestVersion: "2.0",
      installedVersion: "2.0",
      gameVersion: "2.2",
      changelog: [],
      mods: [],
      upToDate: true,
      changes: 0,
      repairs: 0,
      downloadSize: 0,
      downloaded: 0,
      online: true,
      lastUpdate: null,
      setup: null, about: null,
    });
    const userModsSpy = vi.spyOn(api, "userMods").mockResolvedValue([
      { kind: "mod", name: "MyMod", enabled: true, version: "1.0", nexusUrl: null, after: null, buildId: null },
    ]);
    const overwriteSpy = vi.spyOn(api, "overwriteInfo").mockResolvedValue({
      files: 3,
      size: 512,
      runtimeFiles: 2,
      runtimeSize: 300,
      keepFiles: 1,
      keepSize: 212,
      keepSample: ["red4ext/plugins/mod_settings/user.ini"],
    });

    let updates = 0;
    const unsub = useApp.subscribe(() => {
      updates += 1;
    });
    await useApp.getState().refreshLocalMods();
    unsub();

    expect(fetchBuildSpy).not.toHaveBeenCalled();
    expect(localBuildSpy).toHaveBeenCalledTimes(1);
    expect(userModsSpy).toHaveBeenCalledTimes(1);
    expect(overwriteSpy).toHaveBeenCalledTimes(1);
    expect(updates).toBe(1);
    expect(useApp.getState().build?.latestVersion).toBe("2.0");
    expect(useApp.getState().userMods).toHaveLength(1);
    expect(useApp.getState().overwrite).toEqual({
      files: 3,
      size: 512,
      runtimeFiles: 2,
      runtimeSize: 300,
      keepFiles: 1,
      keepSize: 212,
      keepSample: ["red4ext/plugins/mod_settings/user.ini"],
    });
  });

  it("skips store updates when refreshStatus receives unchanged payloads", async () => {
    const settings = { activeGame: "cyberpunk2077", instanceDir: "/inst", instances: [], authorMode: false } as never;
    const status = {
      mo2Installed: true,
      gameDir: "/game",
      gameFound: true,
      installedVersion: "2.0",
      modsTotal: 100,
      modsEnabled: 95,
      gameRunning: false,
      gameStarted: null,
      mo2Running: false,
      updating: false,
      backingUp: false,
      gamePatch: "2.2",
      gameMismatch: null,
      coopAvailable: false,
      coopActive: false,
    };
    const profileTree = [{ kind: "build" as const, name: "LYNO", dir: "/inst", active: true, installed: true }];

    vi.spyOn(api, "getSettings").mockImplementation(async () => structuredClone(settings));
    vi.spyOn(api, "getStatus").mockImplementation(async () => structuredClone(status));
    vi.spyOn(api, "profiles").mockImplementation(async () => structuredClone(profileTree));

    await useApp.getState().refreshStatus();

    let updates = 0;
    const unsub = useApp.subscribe(() => {
      updates += 1;
    });
    await useApp.getState().refreshStatus();
    unsub();

    expect(updates).toBe(0);
  });

  it("reloads backups and local mods after backup restore finishes", async () => {
    const backupsSpy = vi.spyOn(api, "backupList").mockResolvedValue({
      backups: [],
      storeBytes: 0,
      storeDir: "/backups/cyberpunk2077",
    });
    const statusSpy = vi.spyOn(api, "getStatus").mockResolvedValue({
      mo2Installed: true,
      gameDir: "/game",
      gameFound: true,
      installedVersion: "2.0",
      modsTotal: 10,
      modsEnabled: 10,
      gameRunning: false,
      gameStarted: null,
      mo2Running: false,
      updating: false,
      backingUp: false,
      gamePatch: null,
      gameMismatch: null,
      coopAvailable: false,
      coopActive: false,
    });
    vi.spyOn(api, "getSettings").mockResolvedValue({
      activeGame: "cyberpunk2077",
      instanceDir: "/inst",
      instances: [{ name: "LYNO", dir: "/inst", game: "cyberpunk2077", modpack: "https://raw.githubusercontent.com/ItsLyno/Tessera/main/build/manifest.json" }],
      authorMode: false,
    } as never);
    vi.spyOn(api, "profiles").mockResolvedValue([]);
    const localBuildSpy = vi.spyOn(api, "localBuild").mockResolvedValue(null);
    const fetchBuildSpy = vi.spyOn(api, "fetchBuild").mockResolvedValue(null);
    vi.spyOn(api, "userMods").mockResolvedValue([]);
    vi.spyOn(api, "overwriteInfo").mockResolvedValue({
      files: 0,
      size: 0,
      runtimeFiles: 0,
      runtimeSize: 0,
      keepFiles: 0,
      keepSize: 0,
      keepSample: [],
    });

    useApp.setState({ backupProgress: { step: null, bytes: null, retry: null }, backupAction: "restore" });
    useApp.getState().onBackupFinished({ ok: true, action: "restore", error: null });

    await Promise.resolve();
    expect(useApp.getState().backupProgress).toBeNull();
    expect(useApp.getState().notice).toBe("Бекап восстановлен");
    expect(backupsSpy).toHaveBeenCalledTimes(1);
    expect(statusSpy).toHaveBeenCalledTimes(1);
    expect(localBuildSpy).toHaveBeenCalledTimes(1);
    expect(fetchBuildSpy).toHaveBeenCalledTimes(1);
  });

  it("undoes and redoes modlist changes, updates undoStatus and shows info toast", async () => {
    vi.spyOn(api, "localBuild").mockResolvedValue(null);
    vi.spyOn(api, "userMods").mockResolvedValue([]);
    vi.spyOn(api, "overwriteInfo").mockResolvedValue({
      files: 0,
      size: 0,
      runtimeFiles: 0,
      runtimeSize: 0,
      keepFiles: 0,
      keepSize: 0,
      keepSample: [],
    });
    vi.spyOn(api, "getSettings").mockResolvedValue(useApp.getState().settings!);
    vi.spyOn(api, "getStatus").mockResolvedValue({
      mo2Installed: true,
      gameDir: "/game",
      gameFound: true,
      installedVersion: "2.0",
      modsTotal: 10,
      modsEnabled: 10,
      gameRunning: false,
      gameStarted: null,
      mo2Running: false,
      updating: false,
      backingUp: false,
      gamePatch: null,
      gameMismatch: null,
      coopAvailable: false,
      coopActive: false,
    });
    vi.spyOn(api, "profiles").mockResolvedValue([]);
    vi.spyOn(api, "modlistUndoStatus").mockResolvedValue({ undo: null, redo: "Удаление «Mod A»" });
    const undoSpy = vi.spyOn(api, "modlistUndo").mockResolvedValue({
      label: "Удаление «Mod A»",
      status: { undo: null, redo: "Удаление «Mod A»" },
    });
    const redoSpy = vi.spyOn(api, "modlistRedo").mockResolvedValue({
      label: "Удаление «Mod A»",
      status: { undo: "Удаление «Mod A»", redo: null },
    });

    await useApp.getState().undoModlist();
    expect(undoSpy).toHaveBeenCalledTimes(1);
    expect(useApp.getState().undoStatus).toEqual({ undo: null, redo: "Удаление «Mod A»" });
    expect(useApp.getState().info).toBe("Отменено: Удаление «Mod A»");

    vi.spyOn(api, "modlistUndoStatus").mockResolvedValue({ undo: "Удаление «Mod A»", redo: null });
    await useApp.getState().redoModlist();
    expect(redoSpy).toHaveBeenCalledTimes(1);
    expect(useApp.getState().undoStatus).toEqual({ undo: "Удаление «Mod A»", redo: null });
    expect(useApp.getState().info).toBe("Повторено: Удаление «Mod A»");
  });

  it("does not show a toast when undo stack is empty", async () => {
    useApp.setState({ info: null });
    vi.spyOn(api, "modlistUndo").mockResolvedValue({ label: null, status: { undo: null, redo: null } });

    await useApp.getState().undoModlist();
    expect(useApp.getState().info).toBeNull();
  });
});
