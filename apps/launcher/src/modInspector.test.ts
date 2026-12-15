import { describe, expect, it } from "vitest";
import type { ModRow, UserRow } from "./api";
import { nexusModIdFromUrl, nexusModRef } from "./catalog";
import { buildModView, userModView } from "./modInspector";
import { indexBuildMods, type BuildMod, type UserMod } from "./modsModel";

function buildMod(id: string, name: string, extra: Partial<BuildMod> = {}): BuildMod {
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

function userMod(name: string, extra: Partial<UserMod> = {}): UserMod {
  return { kind: "mod", name, enabled: true, version: "2.0", nexusUrl: null, after: null, buildId: null, ...extra };
}

const fact = (view: { facts: { label: string; value: string; tone?: string }[] }, label: string) =>
  view.facts.find((f) => f.label === label);

describe("mod inspector", () => {
  it("shows an optional build mod's version, its Nexus update and where it comes from", () => {
    const nova = buildMod("nova", "Nova LUT", { title: "Nova LUT", version: "2.3", size: 312 * 1024 * 1024 });
    const index = indexBuildMods([nova], "1.4.0");
    const view = buildModView(nova, { index, priority: 8, update: { version: "2.4" }, lastTo: null });

    expect(view.title).toBe("Nova LUT");
    expect(fact(view, "Версия")?.value).toBe("2.3");
    expect(fact(view, "На Nexus")).toEqual({ label: "На Nexus", value: "2.4", tone: "ok" });
    expect(fact(view, "Источник")?.value).toBe("Сборка, по выбору");
    expect(fact(view, "Состояние")?.value).toBe("Включён");
    expect(fact(view, "Порядок")?.value).toBe("8");
    expect(fact(view, "Размер")?.value).toBe("312 МБ");
  });

  it("lists what a core mod requires, which of it is missing, and which mods need it", () => {
    const rows: ModRow[] = [
      buildMod("red4ext", "RED4ext", { optional: false }),
      buildMod("cet", "Cyber Engine Tweaks", { optional: false, requires: ["red4ext", "gone"] }),
      buildMod("amm", "Appearance Menu Mod", { title: "AMM", requires: ["cet"] }),
    ];
    const index = indexBuildMods(rows, "1.4.0");
    const view = buildModView(index.byId.get("cet")!, { index, lastTo: null });

    expect(fact(view, "Источник")?.value).toBe("Сборка, основа");
    expect(view.requires).toEqual([
      { title: "RED4ext", ok: true },
      { title: "gone", ok: false },
    ]);
    expect(view.requiredBy).toEqual(["AMM"]);
  });

  it("says when the next build update brings, repairs or updates a mod", () => {
    const fresh = buildMod("new", "New Mod", { installed: false });
    const broken = buildMod("broken", "Broken Mod", { damaged: true });
    const old = buildMod("old", "Old Mod", { outdated: true, recent: "updated" });
    const index = indexBuildMods([fresh, broken, old], "1.4.0");

    expect(fact(buildModView(fresh, { index, lastTo: null }), "Состояние")?.value).toBe("Установится со следующим обновлением сборки");
    expect(fact(buildModView(broken, { index, lastTo: null }), "Состояние")).toMatchObject({ tone: "warn" });
    const oldView = buildModView(old, { index, lastTo: "1.4.0" });
    expect(fact(oldView, "Обновление")).toEqual({ label: "Обновление", value: "Придёт с обновлением сборки", tone: "ok" });
    expect(fact(oldView, "В сборке")?.value).toBe("Обновлён в 1.4.0");
  });

  it("warns that a mod the player removed stays out of updates", () => {
    const gone = buildMod("gone", "Gone", { removed: true, enabled: false });
    const view = buildModView(gone, { index: indexBuildMods([gone], "1.4.0"), lastTo: null });
    expect(fact(view, "Состояние")).toEqual({ label: "Состояние", value: "Удалён вами: обновления его не вернут", tone: "warn" });
  });

  it("tells the player's own mods apart from their version of a build mod", () => {
    const own = userModView(userMod("Darker Nights", { enabled: false }), { priority: 203 });
    expect(fact(own, "Источник")?.value).toBe("Ваш мод");
    expect(fact(own, "Состояние")?.value).toBe("Выключен");
    expect(own.requires).toEqual([]);

    const replaced: UserRow = userMod("Nova LUT (ваш)", { buildId: "nova", version: "2.5" });
    const view = userModView(replaced as UserMod, {});
    expect(fact(view, "Источник")?.value).toBe("Ваша версия мода сборки");
    expect(fact(view, "Версия")?.value).toBe("2.5");
  });

  it("finds the Nexus game and mod id in a mod's page link", () => {
    expect(nexusModRef("https://www.nexusmods.com/cyberpunk2077/mods/2241?tab=files")).toEqual({ game: "cyberpunk2077", modId: 2241 });
    expect(nexusModRef("https://example.com/mods/1")).toBeNull();
    expect(nexusModIdFromUrl("https://www.nexusmods.com/cyberpunk2077/mods/2241")).toBe(2241);
  });
});
