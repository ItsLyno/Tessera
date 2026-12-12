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
        instances: [{ name: "LYNO", dir: "/inst", game: "cyberpunk2077", build: true }],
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
    });
    const userModsSpy = vi.spyOn(api, "userMods").mockResolvedValue([
      { kind: "mod", name: "MyMod", enabled: true, version: "1.0", nexusUrl: null, after: null, buildId: null },
    ]);
    const overwriteSpy = vi.spyOn(api, "overwriteInfo").mockResolvedValue({ files: 3, size: 512 });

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
    expect(useApp.getState().overwrite).toEqual({ files: 3, size: 512 });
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
      gamePatch: "2.2",
      gameMismatch: null,
      coopAvailable: false,
      coopActive: false,
    };
    const profileTree = [{ name: "LYNO", dir: "/inst", build: true, active: true, profiles: [{ name: "LYNO", kind: "build" as const, active: true }] }];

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
});
