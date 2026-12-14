import { describe, expect, it } from "vitest";
import type { BuiltRelease, Damaged, Files, Pending } from "../api";
import {
  buildDamagedFileGroups,
  buildFileGroups,
  buildModListGroups,
  classifyRepacked,
  countRepacked,
  filterRepacked,
  sortRepacked,
  summarizeFileGroups,
} from "./releaseReview";

const emptyFiles: Files = { count: 0, sample: [] };

const makeRepacked = (
  overrides: Partial<BuiltRelease["repacked"][number]> & { name: string },
): BuiltRelease["repacked"][number] => ({
  changed: false,
  size: 1024,
  files: null,
  ...overrides,
});

describe("buildModListGroups", () => {
  it("creates structured groups per non-empty change category without comma-joining", () => {
    const pending: Pending = {
      added: ["Mod A, v1", "Mod B"],
      removed: ["Old Mod"],
      renamed: [["Old Name", "New Name"]],
      toggled: ["Toggled Mod"],
      separators: ["Core"],
      metadata: ["Meta Mod"],
      reordered: true,
      personal: ["User Mod"],
    };

    const groups = buildModListGroups(pending);

    expect(groups.map((g) => ({ id: g.id, count: g.items.length, variant: g.variant }))).toEqual([
      { id: "added", count: 2, variant: "success" },
      { id: "removed", count: 1, variant: "error" },
      { id: "renamed", count: 1, variant: "info" },
      { id: "toggled", count: 1, variant: "warning" },
      { id: "separators", count: 1, variant: "secondary" },
      { id: "metadata", count: 1, variant: "secondary" },
    ]);
    expect(groups[0].items).toEqual(["Mod A, v1", "Mod B"]);
    expect(groups[2].items).toEqual(["Old Name → New Name"]);
  });

  it("omits empty categories", () => {
    const pending: Pending = {
      added: [],
      removed: [],
      renamed: [],
      toggled: [],
      separators: [],
      metadata: [],
      reordered: false,
      personal: [],
    };
    expect(buildModListGroups(pending)).toEqual([]);
  });
});

describe("repacked classification, sorting, counting, and filtering", () => {
  const settingsMod = makeRepacked({
    name: "ArchiveXL",
    changed: true,
    size: 500,
    files: {
      changed: emptyFiles,
      added: emptyFiles,
      missing: emptyFiles,
      settings: { count: 1, sample: ["red4ext/plugins/ArchiveXL/config.json"] },
    },
  });
  const changedMod = makeRepacked({
    name: "DigitalVixen Core",
    changed: true,
    size: 2000,
    files: {
      changed: { count: 2, sample: ["r6/scripts/DVCore_Clock.reds", "r6/scripts/DVCore_UI.reds"] },
      added: emptyFiles,
      missing: emptyFiles,
      settings: { count: 1, sample: ["r6/config/itemfacts.json"] },
    },
  });
  const newMod = makeRepacked({
    name: "Kiroshi Night Vision",
    changed: false,
    size: 1400,
    files: null,
  });

  it("classifies settings-only, changed, and new repacked mods", () => {
    expect(classifyRepacked(settingsMod)).toBe("settings");
    expect(classifyRepacked(changedMod)).toBe("changed");
    expect(classifyRepacked(newMod)).toBe("new");
  });

  it("sorts settings-only first, then changed, then new, preserving order within each group", () => {
    const secondNew = makeRepacked({ name: "Another New", changed: false });
    const secondChanged = makeRepacked({ name: "AudioXL", changed: true });
    const sorted = sortRepacked([newMod, changedMod, settingsMod, secondNew, secondChanged]);
    expect(sorted.map((r) => r.name)).toEqual([
      "ArchiveXL",
      "DigitalVixen Core",
      "AudioXL",
      "Kiroshi Night Vision",
      "Another New",
    ]);
  });

  it("counts items by kind", () => {
    expect(countRepacked([newMod, changedMod, settingsMod])).toEqual({
      total: 3,
      settings: 1,
      changed: 1,
      new: 1,
    });
  });

  it("filters by kind and matches mod name or sampled file path", () => {
    const all = [settingsMod, changedMod, newMod];
    expect(filterRepacked(all, "settings", "").map((r) => r.name)).toEqual(["ArchiveXL"]);
    expect(filterRepacked(all, "all", "dvcore_clock").map((r) => r.name)).toEqual(["DigitalVixen Core"]);
    expect(filterRepacked(all, "all", "config.json").map((r) => r.name)).toEqual(["ArchiveXL"]);
    expect(filterRepacked(all, "new", "kiroshi").map((r) => r.name)).toEqual(["Kiroshi Night Vision"]);
    expect(filterRepacked(all, "changed", "kiroshi")).toEqual([]);
  });
});

describe("buildFileGroups and summarizeFileGroups", () => {
  it("builds per-category file entries with basename, full path, and overflow count", () => {
    const groups = buildFileGroups({
      changed: { count: 3, sample: ["r6/scripts/a.reds", "r6/scripts/b.reds"] },
      added: { count: 1, sample: ["bin/x64/mod.dll"] },
      missing: emptyFiles,
      settings: { count: 1, sample: ["r6/config/user.json"] },
    });

    expect(groups).toEqual([
      {
        kind: "changed",
        label: "Изменены",
        count: 3,
        files: [
          { name: "a.reds", path: "r6/scripts/a.reds" },
          { name: "b.reds", path: "r6/scripts/b.reds" },
        ],
        more: 1,
      },
      {
        kind: "added",
        label: "Добавлены",
        count: 1,
        files: [{ name: "mod.dll", path: "bin/x64/mod.dll" }],
        more: 0,
      },
      {
        kind: "settings",
        label: "Настройки уйдут игрокам",
        count: 1,
        files: [{ name: "user.json", path: "r6/config/user.json" }],
        more: 0,
      },
    ]);

    expect(summarizeFileGroups(groups)).toEqual([
      { kind: "changed", text: "~3" },
      { kind: "added", text: "+1" },
      { kind: "settings", text: "настройки: 1" },
    ]);
  });

  it("handles damaged mod file details alongside customized settings", () => {
    const damaged: Damaged = {
      id: "m1",
      folder: "RedWindows",
      problem: {
        kind: "files",
        changed: { count: 2, sample: ["a.reds", "b.reds"] },
        added: emptyFiles,
        missing: { count: 1, sample: ["old.reds"] },
      },
    };
    const groups = buildDamagedFileGroups(damaged, { count: 1, sample: ["cfg.json"] });
    expect(groups.map((g) => [g.kind, g.count])).toEqual([
      ["changed", 2],
      ["missing", 1],
      ["settings", 1],
    ]);
  });
});
