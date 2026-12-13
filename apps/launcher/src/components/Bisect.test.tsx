import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { BisectView } from "../api";
import { BisectPanel } from "./Bisect";

const split: BisectView = {
  total: 200,
  suspects: 25,
  kept: [],
  enabled: ["A", "B"],
  check: "split",
  step: 4,
  stepsLeft: 5,
  outcome: null,
  off: [],
  canBack: true,
  benchmark: false,
  fps: { full: null, clean: null, last: null },
  running: false,
  ready: false,
};
const noop = () => {};
const panel = (view: BisectView, locked = false) =>
  renderToStaticMarkup(
    <BisectPanel
      view={view}
      locked={locked}
      lockReason="Закройте игру"
      busy={false}
      onAnswer={noop}
      onBack={noop}
      onFinish={noop}
      onNextRound={noop}
      onRun={noop}
    />,
  );
const button = (html: string, label: string) => {
  const found = html.match(new RegExp(`<button[^>]*>(?:(?!</button>).)*${label}`))?.[0];
  if (!found) throw new Error(`no button ${label}`);
  return found;
};

describe("BisectPanel", () => {
  it("asks about the bug while suspects are left", () => {
    const html = panel(split);
    expect(html).toContain("Шаг 4");
    expect(html).toContain("ещё ≈5");
    expect(html).toContain("25 из 200");
    for (const label of ["Баг остался", "Баг пропал", "Не проверил"]) expect(button(html, label)).not.toContain('disabled=""');
  });

  it("starts with every suspect off and cannot skip that", () => {
    const html = panel({ ...split, check: "control", step: 1 });
    expect(html).toContain("все подозреваемые выключены");
    expect(html).not.toContain("Не проверил");
  });

  it("checks the found mods alone", () => {
    const html = panel({ ...split, check: "verify", kept: ["Bad Mod"] });
    expect(html).toContain("включён только найденный: Bad Mod");
  });

  it("waits for the game and MO2 to close before switching mods", () => {
    const html = panel(split, true);
    expect(button(html, "Баг остался")).toContain('disabled=""');
    expect(button(html, "Баг пропал")).toContain('disabled=""');
  });

  it("names a pair that breaks together and offers to go on", () => {
    const html = panel({ ...split, check: null, outcome: { kind: "found", mods: ["Bad A", "Bad B"] } });
    expect(html).toContain("Bad A, Bad B");
    expect(html).toContain("вместе");
    expect(button(html, "Выключить")).not.toContain('disabled=""');
    expect(button(html, "Искать дальше")).not.toContain('disabled=""');
    expect(html).not.toContain("Баг остался");
  });

  it("says when the bug is not in the mods", () => {
    expect(panel({ ...split, check: null, outcome: { kind: "notMods" } })).toContain("дело не в них");
  });

  it("lists what to check by hand when answers did not repeat", () => {
    expect(panel({ ...split, check: null, outcome: { kind: "unclear", mods: ["X", "Y"] } })).toContain("X, Y");
  });

  it("measures with the benchmark instead of asking", () => {
    const view: BisectView = { ...split, benchmark: true, fps: { full: 41.5, clean: 72, last: 60.2 } };
    const html = panel(view);
    expect(button(html, "Запустить замер")).not.toContain('disabled=""');
    expect(html).not.toContain("Баг остался");
    expect(html).toContain("41.5");
    expect(html).toContain("72");
    const running = panel({ ...view, running: true }, true);
    expect(running).toContain("Идёт бенчмарк");
    expect(running).not.toContain("Запустить замер");
    expect(button(panel({ ...view, running: true }), "Запустить замер снова")).not.toContain('disabled=""');
  });

  it("says when mods cost no FPS", () => {
    const html = panel({ ...split, benchmark: true, check: null, outcome: { kind: "clear" }, fps: { full: 58, clean: 60, last: 60 } });
    expect(html).toContain("почти не влияют");
    expect(html).toContain("драйвер");
  });
});
