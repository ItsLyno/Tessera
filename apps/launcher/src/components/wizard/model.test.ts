import { describe, expect, it } from "vitest";
import type { Setup, SetupChoice, SetupItem } from "../../api";
import {
  applyPreset,
  chosenMods,
  downloadSize,
  draftProblems,
  fomodClick,
  modUsage,
  nexusOf,
  pagesFor,
  pick,
  presetOf,
  resolve,
  wizardMode,
} from "./model";

const choice = (id: string, mods: string[], extra: Partial<SetupChoice> = {}): SetupChoice => ({ id, title: id, mods, ...extra });
const one = (id: string, choices: SetupChoice[]): SetupItem => ({ kind: "question", id, title: id, pick: "one", choices });
const many = (id: string, choices: SetupChoice[]): SetupItem => ({ kind: "question", id, title: id, pick: "many", choices });

const setup: Setup = {
  pages: [
    { title: "Графика", items: [one("weather", [choice("natural", ["nw", "nw-lights"]), choice("sky", ["sky"], { default: true }), choice("none", [])])] },
    { title: "Прочее", items: [many("extras", [choice("hd", ["hd"], { default: true }), choice("lut", ["lut"])]), { kind: "fomod", modId: "hud" }] },
  ],
  presets: [
    { name: "Лёгкая", answers: { weather: ["none"], extras: [] } },
    { name: "Небо", answers: { weather: ["sky"] } },
  ],
};

describe("answers", () => {
  it("take the defaults where the player hasn't answered", () => {
    expect(resolve(setup, { extras: ["lut"], gone: ["x"] })).toEqual({ weather: ["sky"], extras: ["lut"] });
    expect(resolve(setup, { weather: ["nope"] }).weather).toEqual(["sky"]);
  });

  it("pick one of one-of questions and toggle many", () => {
    expect(pick(setup, { weather: ["sky"] }, "weather", "natural").weather).toEqual(["natural"]);
    expect(pick(setup, { weather: ["sky"] }, "weather", "sky").weather).toEqual(["sky"]);
    expect(pick(setup, { extras: ["hd"] }, "extras", "lut").extras).toEqual(["hd", "lut"]);
    expect(pick(setup, { extras: ["hd"] }, "extras", "hd").extras).toEqual([]);
  });

  it("turn into the mods of the picked choices", () => {
    expect([...chosenMods(setup, { weather: ["natural"], extras: ["lut"] })].sort()).toEqual(["lut", "nw", "nw-lights"]);
  });

  it("name the preset they match and take a preset over their own", () => {
    expect(presetOf(setup, { weather: ["none"], extras: [] })).toBe("Лёгкая");
    expect(presetOf(setup, { weather: ["sky"], extras: ["lut"] })).toBe("Небо");
    expect(presetOf(setup, { weather: ["natural"], extras: [] })).toBeNull();
    expect(applyPreset(setup, { weather: ["natural"], extras: ["lut"] }, setup.presets![1])).toEqual({ weather: ["sky"], extras: ["lut"] });
  });
});

describe("the wizard's pages", () => {
  it("are all on a first install and only the new questions on an update", () => {
    expect(pagesFor(setup, [])).toEqual(setup.pages);
    expect(pagesFor(setup, ["hud"])).toEqual([{ title: "Прочее", items: [{ kind: "fomod", modId: "hud" }] }]);
  });

  it("open on a first install, or on an update that asks something new", () => {
    const info = { setup, answers: { questions: {} }, pending: [] };
    expect(wizardMode(info, null)).toBe("full");
    expect(wizardMode(info, "1.0")).toBeNull();
    expect(wizardMode({ ...info, pending: ["weather"] }, "1.0")).toBe("pending");
    expect(wizardMode(null, null)).toBeNull();
  });
});

describe("the download of the answers", () => {
  it("counts the chosen mods not on disk yet", () => {
    const rows = [
      { id: "nw", size: 10, installed: false },
      { id: "sky", size: 5, installed: true },
      { id: "hd", size: 7, installed: false },
    ];
    expect(downloadSize(rows, new Set(["nw", "sky"]))).toBe(10);
  });
});

describe("a FOMOD option click", () => {
  it("follows the group's rule", () => {
    expect(fomodClick("exactlyOne", "optional", [0], 1)).toEqual([1]);
    expect(fomodClick("atMostOne", "optional", [1], 1)).toEqual([]);
    expect(fomodClick("any", "optional", [0], 2)).toEqual([0, 2]);
    expect(fomodClick("any", "optional", [0, 2], 0)).toEqual([2]);
    expect(fomodClick("any", "required", [0], 0)).toBeNull();
    expect(fomodClick("all", "optional", [0, 1], 0)).toBeNull();
  });
});

describe("the author's draft", () => {
  it("lists what the build would leave out", () => {
    const draft: Setup = {
      pages: [{ title: "", items: [one("q", [choice("a", ["x"])]), many("empty", [])] }],
      presets: [{ name: "Два", answers: { q: ["a", "b"] } }],
    };
    expect(draftProblems(draft)).toEqual([
      "У страницы 1 нет названия",
      "В вопросе «q» нужно хотя бы два варианта",
      "В вопросе «empty» нет вариантов",
      "Набор «Два»: в вопросе «q» выберите один вариант",
    ]);
    expect(draftProblems(setup)).toEqual([]);
  });

  it("knows which choices a mod is in", () => {
    expect(modUsage(setup).get("nw")).toEqual(["weather: natural"]);
    expect(modUsage(setup).get("cet")).toBeUndefined();
  });

  it("reads a mod's Nexus page from its link", () => {
    expect(nexusOf("https://www.nexusmods.com/cyberpunk2077/mods/107")).toEqual({ game: "cyberpunk2077", modId: 107 });
    expect(nexusOf(null)).toBeNull();
  });
});
