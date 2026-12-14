import { describe, expect, it } from "vitest";
import type { InstallWizard, WizardItem } from "../../api";
import { downloadSize, draftProblems, fomodOffPages, normalize, pageProblem, pagesFor, presetOf, toggle, unassigned, wizardMode } from "./model";

const group = (pick: "any" | "one" | "atMostOne", mods: string[]): WizardItem => ({ kind: "group", title: "Небо", pick, mods });
const one = (id: string): WizardItem => ({ kind: "mod", id });

const wizard: InstallWizard = {
  pages: [
    { title: "Графика", items: [one("hd"), group("one", ["sky-a", "sky-b"])] },
    { title: "Геймплей", items: [one("lib"), one("guns"), group("atMostOne", ["hud-a", "hud-b"])] },
  ],
  presets: [
    { name: "Лёгкая", mods: ["sky-a"] },
    { name: "Полная", mods: ["hd", "sky-b", "lib", "guns", "hud-a"] },
  ],
};
const requires: Record<string, string[]> = { guns: ["lib"] };
const needs = (id: string) => requires[id] ?? [];
const set = (...ids: string[]) => new Set(ids);

describe("picking in the install wizard", () => {
  it("toggles a plain mod", () => {
    expect(toggle(wizard, needs, set(), "hd", true)).toEqual(set("hd"));
    expect(toggle(wizard, needs, set("hd"), "hd", false)).toEqual(set());
  });

  it("keeps exactly one in a one-of group", () => {
    expect(toggle(wizard, needs, set("sky-a"), "sky-b", true)).toEqual(set("sky-b"));
    expect(toggle(wizard, needs, set("sky-a"), "sky-a", false)).toEqual(set("sky-a"));
  });

  it("allows none in an at-most-one group", () => {
    expect(toggle(wizard, needs, set("hud-a"), "hud-b", true)).toEqual(set("hud-b"));
    expect(toggle(wizard, needs, set("hud-a"), "hud-a", false)).toEqual(set());
  });

  it("brings requirements along and drops what needs a mod switched off", () => {
    expect(toggle(wizard, needs, set(), "guns", true)).toEqual(set("guns", "lib"));
    expect(toggle(wizard, needs, set("guns", "lib"), "lib", false)).toEqual(set());
  });

  it("asks for a pick in a one-of group before going on", () => {
    expect(pageProblem(wizard.pages[0], set())).toContain("Небо");
    expect(pageProblem(wizard.pages[0], set("sky-a"))).toBeNull();
    expect(pageProblem(wizard.pages[1], set())).toBeNull();
  });

  it("names the preset the picks match", () => {
    expect(presetOf(wizard, set("sky-a"))).toBe("Лёгкая");
    expect(presetOf(wizard, set("sky-a", "hd"))).toBeNull();
  });
});

describe("the install wizard's pages", () => {
  it("shows everything on a first install and only the new mods with their groups on an update", () => {
    expect(pagesFor(wizard, [])).toEqual(wizard.pages);
    expect(pagesFor(wizard, ["sky-b"])).toEqual([{ title: "Графика", items: [group("one", ["sky-a", "sky-b"])] }]);
  });

  it("opens on a first install, or on an update that brings new choices", () => {
    const info = { wizard, choices: { mods: [] }, pending: [] };
    expect(wizardMode(info, null)).toBe("full");
    expect(wizardMode(info, "1.0")).toBeNull();
    expect(wizardMode({ ...info, pending: ["hd"] }, "1.0")).toBe("pending");
    expect(wizardMode(null, null)).toBeNull();
  });
});

describe("the download of the picks", () => {
  it("counts only picked mods not on disk yet", () => {
    const rows = [
      { id: "hd", size: 10, installed: false },
      { id: "lib", size: 5, installed: true },
      { id: "guns", size: 7, installed: false },
    ];
    expect(downloadSize(rows, set("hd", "lib"))).toBe(10);
  });
});

describe("the author's draft", () => {
  it("lists what the build would leave out of the wizard", () => {
    const draft: InstallWizard = {
      pages: [{ title: "", items: [group("one", ["a"]), group("any", [])] }],
      presets: [{ name: "Пустой", mods: [] }, { name: "Два", mods: ["a", "b"] }],
    };
    expect(draftProblems({ ...draft, pages: [{ title: "Графика", items: [group("one", ["a", "b"])] }] })).toEqual([
      "Пресет «Пустой»: в группе «Небо» выберите один вариант",
      "Пресет «Два»: в группе «Небо» выберите один вариант",
    ]);
    expect(draftProblems(draft)).toEqual([
      "У страницы 1 нет названия",
      "В группе «Небо» не из чего выбирать",
      "В группе «Небо» не из чего выбирать",
      "Пресет «Пустой»: в группе «Небо» выберите один вариант",
    ]);
  });

  it("offers the optional mods no page has yet", () => {
    expect(unassigned(wizard, ["hd", "new", "lib"])).toEqual(["new"]);
  });
});

describe("FOMOD mods in the wizard", () => {
  it("get a step of their own when no page has them", () => {
    expect(fomodOffPages({ ...wizard, fomod: ["hd", "core-ui"] })).toEqual(["core-ui"]);
    expect(fomodOffPages(wizard)).toEqual([]);
  });
});

describe("the picks the wizard starts from", () => {
  it("keep one mod of an exclusive group switched on twice", () => {
    expect(normalize(wizard, set("sky-a", "sky-b", "hud-a", "hud-b", "hd"))).toEqual(set("sky-a", "hud-a", "hd"));
  });

  it("are refused on a page when a group has two", () => {
    expect(pageProblem(wizard.pages[0], set("sky-a", "sky-b"))).toContain("только один");
  });
});
