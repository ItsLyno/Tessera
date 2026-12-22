import { describe, expect, it } from "vitest";
import { indexBuildMods, type BuildMod, type ModGroup, type UserMod } from "./modsModel";
import { attentionItems, buildOverview, CORE_KEY, initialView, overviewStatus, sectionTitle } from "./modsOverview";

const OWN = "LYNO USER MODS_separator";

const build = (name: string, extra: Partial<BuildMod> = {}): BuildMod => ({
  kind: "mod",
  id: name.toLowerCase(),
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
});

const user = (name: string, after: string | null = null): UserMod => ({
  kind: "mod",
  name,
  enabled: true,
  version: null,
  nexusUrl: null,
  after,
  buildId: null,
});

const groups: ModGroup[] = [
  { title: "00 - Core - Frameworks", color: "#f00", mods: [build("RED4ext", { optional: false }), build("Codeware", { optional: false })] },
  { title: "04 - Visuals - Lighting", color: "#0f0", mods: [build("Sky"), user("Mine Between", "Sky"), build("Fog", { enabled: false })] },
];

const overview = (extra: Partial<Parameters<typeof buildOverview>[0]> = {}) =>
  buildOverview({
    groups,
    userGroups: [
      { sep: null, mods: [user("Mine")] },
      { sep: { kind: "separator", title: "Textures", color: "#00f" }, mods: [user("Mine 4K")] },
    ],
    collapsed: new Set([CORE_KEY]),
    expandAll: false,
    isBuild: true,
    ownKey: OWN,
    ...extra,
  });

describe("buildOverview", () => {
  it("puts the player's mods first, then the folded core, then categories without core mods", () => {
    const list = overview();
    expect(list.items.map((i) => (i.kind === "section" ? `# ${i.title}` : i.mod.name))).toEqual([
      "# Мои моды",
      "Mine Between",
      "Mine",
      "# Textures",
      "Mine 4K",
      "# Основа сборки",
      "# Lighting",
      "Sky",
      "Fog",
    ]);
    expect(list.selectableKeys).toEqual(["Mine Between", "Mine", "Mine 4K", "Sky", "Fog"]);
  });

  it("counts enabled mods of a section", () => {
    const lighting = overview().sections.find((s) => s.title === "Lighting");
    expect(lighting).toMatchObject({ area: "Visuals", count: 2, enabled: 1 });
  });

  it("opens every section while searching or filtering", () => {
    expect(overview({ expandAll: true }).selectableKeys).toContain("RED4ext");
  });

  it("stacks rows without gaps", () => {
    const { items, totalHeight } = overview();
    let top = 0;
    for (const item of items) {
      expect(item.top).toBe(top);
      top += item.height;
    }
    expect(totalHeight).toBe(top);
  });
});

describe("sectionTitle", () => {
  it("drops the load order number and splits the area", () => {
    expect(sectionTitle("04 - Visuals - Lighting & Weather")).toEqual({ area: "Visuals", name: "Lighting & Weather" });
    expect(sectionTitle("13 - UI & HUD")).toEqual({ area: null, name: "UI & HUD" });
    expect(sectionTitle("Графика")).toEqual({ area: null, name: "Графика" });
  });
});

describe("attentionItems", () => {
  const items = (mods: BuildMod[], extra: { author?: boolean; updates?: number } = {}) =>
    attentionItems(indexBuildMods(mods, "1.0"), { author: false, updates: 0, ...extra });

  it("is empty for a healthy list", () => {
    expect(items([build("A"), build("B", { requires: ["a"] })])).toEqual([]);
  });

  it("enables a whole chain of missing dependencies, the deepest first", () => {
    const mods = [build("A", { requires: ["b"] }), build("B", { enabled: false, requires: ["c"] }), build("C", { enabled: false })];
    const [item] = items(mods);
    expect(item).toMatchObject({ kind: "dependencies" });
    expect(item.kind === "dependencies" && item.enable.map((m) => m.name)).toEqual(["C", "B"]);
  });

  it("offers nothing to enable when a dependency was deleted or is not in the build", () => {
    const removed = [build("A", { requires: ["b"] }), build("B", { removed: true, installed: false })];
    const unknown = [build("A", { requires: ["gone"] })];
    for (const mods of [removed, unknown]) {
      const [item] = items(mods);
      expect(item.kind === "dependencies" && [item.mods.length, item.enable.length]).toEqual([1, 0]);
    }
  });

  it("survives dependencies that need each other", () => {
    const mods = [build("A", { requires: ["b"] }), build("B", { enabled: false, requires: ["c"] }), build("C", { enabled: false, requires: ["b"] })];
    const [item] = items(mods);
    expect(item.kind === "dependencies" && item.enable.length).toBe(2);
  });

  it("ignores mods that are not installed yet", () => {
    expect(items([build("A", { installed: false, requires: ["b"] }), build("B", { enabled: false })])).toEqual([]);
  });

  it("offers repair to a player but not to the author", () => {
    const mods = [build("A", { damaged: true })];
    expect(items(mods).map((i) => i.kind)).toEqual(["damaged"]);
    expect(items(mods, { author: true })).toEqual([]);
  });

  it("reports Nexus updates last", () => {
    expect(items([build("A", { damaged: true })], { updates: 3 }).map((i) => i.kind)).toEqual(["damaged", "updates"]);
  });
});

describe("overviewStatus", () => {
  const ctx = { missingDependency: false, installedVersion: "1.0" };

  it("shows only the most important status", () => {
    const m = build("A", { damaged: true, recent: "added" });
    expect(overviewStatus(m, { ...ctx, missingDependency: true })?.label).toBe("Нет зависимости");
    expect(overviewStatus(m, ctx)?.label).toBe("Повреждён");
    expect(overviewStatus(build("A", { recent: "added" }), ctx)?.label).toBe("Новый");
    expect(overviewStatus(build("A"), ctx)).toBeNull();
  });
});

describe("initialView", () => {
  it("follows the saved choice, else shows the overview to players of a build", () => {
    expect(initialView(null, { isBuild: true, author: false })).toBe("overview");
    expect(initialView(null, { isBuild: true, author: true })).toBe("order");
    expect(initialView(null, { isBuild: false, author: false })).toBe("order");
    expect(initialView("order", { isBuild: true, author: false })).toBe("order");
    expect(initialView("junk", { isBuild: true, author: false })).toBe("overview");
  });
});
