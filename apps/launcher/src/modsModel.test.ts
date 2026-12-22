import { describe, expect, it } from "vitest";
import type { ModRow, UserRow } from "./api";
import {
  activeGroupAt,
  buildFlatList,
  computePriority,
  findDropSpot,
  indexBuildMods,
  overwriteTargetMods,
  ROW_HEIGHT,
  SEPARATOR_HEIGHT,
  visibleRange,
} from "./modsModel";

function buildMod(
  id: string,
  name: string,
  extra: Partial<Extract<ModRow, { kind: "mod" }>> = {},
): Extract<ModRow, { kind: "mod" }> {
  return {
    kind: "mod",
    id,
    name,
    title: null,
    version: "1.0",
    author: null,
    nexusUrl: null,
    enabled: true,
    optional: true,
    description: null,
    requires: [],
    size: 0,
    outdated: false,
    installed: true,
    recent: null,
    damaged: false,
    published: true,
    removed: false,
    ...extra,
  };
}

function userMod(
  name: string,
  extra: Partial<Extract<UserRow, { kind: "mod" }>> = {},
): Extract<UserRow, { kind: "mod" }> {
  return {
    kind: "mod",
    name,
    enabled: true,
    version: "1.0",
    nexusUrl: null,
    after: null,
    buildId: null,
    ...extra,
  };
}

describe("modsModel", () => {
  it("indexes build mod dependencies and counts in one pass", () => {
    const core = buildMod("core", "Core", { optional: false });
    const lib = buildMod("lib", "Lib", { requires: ["core"] });
    const app = buildMod("app", "App", { requires: ["lib", "offDep"] });
    const offDep = buildMod("offDep", "OffDep", { enabled: false });
    const removed = buildMod("gone", "Gone", { removed: true, installed: false });
    const damaged = buildMod("bad", "Bad", { damaged: true });
    const lazyOff = buildMod("lazy", "Lazy", { enabled: false, installed: false });
    const rows: ModRow[] = [
      { kind: "separator", title: "Base", color: "#fff" },
      core,
      lib,
      app,
      offDep,
      removed,
      damaged,
      lazyOff,
    ];

    const idx = indexBuildMods(rows, "1.0");
    expect(idx.all.map((m) => m.id)).toEqual(["core", "lib", "app", "offDep", "gone", "bad", "lazy"]);
    expect(idx.changeCount).toBe(1);
    expect(idx.byId.get("lib")?.name).toBe("Lib");
    expect(idx.requiredBy.get("core")?.map((m) => m.id)).toEqual(["lib"]);
    expect(idx.requiredBy.get("lib")?.map((m) => m.id)).toEqual(["app"]);
    expect(idx.requiredBy.get("offDep")?.map((m) => m.id)).toEqual(["app"]);
    expect(idx.missingDependency.has("app")).toBe(true);
    expect(idx.missingDependency.has("lib")).toBe(false);
    expect(idx.offCount).toBe(3);
    expect(idx.changeCount).toBe(1);
  });

  it("computes MO2 priority order skipping separators and uninstalled mods", () => {
    const buildRows: ModRow[] = [
      { kind: "separator", title: "Core", color: null },
      buildMod("a", "A"),
      buildMod("b", "B", { installed: false }),
      buildMod("c", "C"),
    ];
    const userRows: UserRow[] = [
      userMod("OwnA", { after: "A" }),
      { kind: "separator", title: "Mine", color: null },
      userMod("OwnEnd"),
    ];

    const priority = computePriority(buildRows, userRows);
    expect([...priority.entries()]).toEqual([
      ["A", 1],
      ["OwnA", 2],
      ["C", 3],
      ["OwnEnd", 4],
    ]);
  });

  it("builds flat rows with cumulative offsets, visible slice, and active sticky group", () => {
    const buildRows: ModRow[] = [
      { kind: "separator", title: "G1", color: "#111" },
      buildMod("m1", "M1"),
      buildMod("m2", "M2"),
      { kind: "separator", title: "G2", color: "#222" },
      buildMod("m3", "M3"),
    ];
    const userRows: UserRow[] = [
      userMod("U1"),
      { kind: "separator", title: "USep", color: "#333" },
      userMod("U2"),
    ];

    const list = buildFlatList({
      groups: [
        { title: "G1", color: "#111", mods: [buildRows[1] as Extract<ModRow, { kind: "mod" }>, buildRows[2] as Extract<ModRow, { kind: "mod" }>] },
        { title: "G2", color: "#222", mods: [buildRows[4] as Extract<ModRow, { kind: "mod" }>] },
      ],
      userGroups: [
        { sep: null, mods: [userRows[0] as Extract<UserRow, { kind: "mod" }>] },
        { sep: userRows[1] as Extract<UserRow, { kind: "separator" }>, mods: [userRows[2] as Extract<UserRow, { kind: "mod" }>] },
      ],
      userSeps: [
        { sep: userRows[1] as Extract<UserRow, { kind: "separator" }>, mods: [userRows[2] as Extract<UserRow, { kind: "mod" }>] },
      ],
      collapsed: new Set(),
      query: "",
      author: false,
      isBuild: true,
      showUser: true,
      userOpen: true,
      userModsShown: 2,
      expand: false,
      dropping: false,
      dragMove: false,
      shownUserCount: 3,
      showOverwrite: true,
      userSeparatorKey: "LYNO USER MODS_separator",
    });

    expect(list.items.map((r) => [r.kind, r.key, r.top, r.height])).toEqual([
      ["buildSeparator", "G1", 0, SEPARATOR_HEIGHT],
      ["buildMod", "M1", 32, ROW_HEIGHT],
      ["buildMod", "M2", 72, ROW_HEIGHT],
      ["buildSeparator", "G2", 112, SEPARATOR_HEIGHT],
      ["buildMod", "M3", 144, ROW_HEIGHT],
      ["userSectionSeparator", "LYNO USER MODS_separator", 184, SEPARATOR_HEIGHT],
      ["userMod", "U1", 216, ROW_HEIGHT],
      ["userSeparator", "USep_separator", 256, SEPARATOR_HEIGHT],
      ["userMod", "U2", 288, ROW_HEIGHT],
      ["overwrite", "overwrite", 328, ROW_HEIGHT],
    ]);
    expect(list.totalHeight).toBe(368);
    expect(list.selectableKeys).toEqual(["M1", "M2", "M3", "U1", "U2"]);

    const range = visibleRange(list.items, 120, 100, 0);
    expect(list.items.slice(range.start, range.end).map((r) => r.key)).toEqual([
      "G2",
      "M3",
      "LYNO USER MODS_separator",
      "U1",
    ]);

    const shrunkRange = visibleRange(list.items.slice(0, 3), 5000, 600, 0);
    expect(list.items.slice(shrunkRange.start, shrunkRange.end).map((r) => r.key)).toEqual([
      "G1",
      "M1",
      "M2",
    ]);

    expect(activeGroupAt(list.items, 0)).toEqual({ groupKey: "G1", stickySeparator: null });
    expect(activeGroupAt(list.items, 40)?.groupKey).toBe("G1");
    expect(activeGroupAt(list.items, 40)?.stickySeparator?.key).toBe("G1");
    expect(activeGroupAt(list.items, 220)?.groupKey).toBe("LYNO USER MODS_separator");
    expect(activeGroupAt(list.items, 290)?.groupKey).toBe("USep_separator");
  });

  it("resolves drop spot in O(log N) using upper/lower half of droppable rows", () => {
    const list = buildFlatList({
      groups: [{ title: "G1", color: null, mods: [buildMod("m1", "M1")] }],
      userGroups: [{ sep: null, mods: [userMod("U1"), userMod("U2")] }],
      userSeps: [],
      collapsed: new Set(),
      query: "",
      author: false,
      isBuild: true,
      showUser: true,
      userOpen: true,
      userModsShown: 2,
      expand: false,
      dropping: true,
      dragMove: true,
      shownUserCount: 2,
      showOverwrite: false,
      userSeparatorKey: "LYNO USER MODS_separator",
    });

    expect(findDropSpot(list.items, 50)).toEqual({ after: null, lineY: 184 });
    expect(findDropSpot(list.items, 80)).toEqual({ after: "LYNO USER MODS_separator", lineY: 104 });
    expect(findDropSpot(list.items, 110)).toEqual({ after: "LYNO USER MODS_separator", lineY: 104 });
    expect(findDropSpot(list.items, 135)).toEqual({ after: "U1", lineY: 144 });
    expect(findDropSpot(list.items, 150)).toEqual({ after: "U1", lineY: 144 });
    expect(findDropSpot(list.items, 175)).toEqual({ after: "U2", lineY: 184 });
    expect(findDropSpot(list.items, 300)).toEqual({ after: null, lineY: 184 });
  });

  it("picks eligible overwrite target mods and puts LYNO Settings first for authors", () => {
    const buildMods: ModRow[] = [
      { kind: "separator", title: "Core", color: null },
      buildMod("cet", "CET"),
      buildMod("missing", "Missing", { installed: false }),
      buildMod("lyno-settings", "LYNO Settings"),
    ];
    const userMods: UserRow[] = [
      { kind: "separator", title: "Mine", color: null },
      userMod("My Tweaks"),
    ];

    expect(overwriteTargetMods(buildMods, userMods, true)).toEqual([
      { folder: "LYNO Settings", label: "LYNO Settings", preferred: true },
      { folder: "CET", label: "CET", preferred: false },
      { folder: "My Tweaks", label: "My Tweaks", preferred: false },
    ]);
    expect(overwriteTargetMods(buildMods, userMods, false)).toEqual([
      { folder: "My Tweaks", label: "My Tweaks", preferred: false },
    ]);
  });
});
