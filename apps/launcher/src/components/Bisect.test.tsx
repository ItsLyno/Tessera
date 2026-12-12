import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { BisectView } from "../api";
import { BisectPanel } from "./Bisect";

const searching: BisectView = { total: 200, suspects: 25, enabled: ["A", "B"], step: 4, stepsLeft: 5, culprit: null, canBack: true };
const noop = () => {};
const panel = (view: BisectView, locked = false) =>
  renderToStaticMarkup(
    <BisectPanel view={view} locked={locked} lockReason="Закройте игру" busy={false} onAnswer={noop} onBack={noop} onFinish={noop} />,
  );
const button = (html: string, label: string) => {
  const found = html.match(new RegExp(`<button[^>]*>(?:(?!</button>).)*${label}`))?.[0];
  if (!found) throw new Error(`no button ${label}`);
  return found;
};

describe("BisectPanel", () => {
  it("asks about the bug while suspects are left", () => {
    const html = panel(searching);
    expect(html).toContain("Шаг 4");
    expect(html).toContain("ещё 5");
    expect(html).toContain("25 из 200");
    expect(button(html, "Баг остался")).not.toContain('disabled=""');
    expect(button(html, "Баг пропал")).not.toContain('disabled=""');
    expect(html).not.toContain("Выключить его");
  });

  it("waits for the game and MO2 to close before switching mods", () => {
    const html = panel(searching, true);
    expect(button(html, "Баг остался")).toContain('disabled=""');
    expect(button(html, "Баг пропал")).toContain('disabled=""');
  });

  it("names the culprit and offers to switch it off", () => {
    const html = panel({ ...searching, suspects: 1, stepsLeft: 0, culprit: "Bad Mod", enabled: [] });
    expect(html).toContain("Bad Mod");
    expect(button(html, "Выключить его")).not.toContain('disabled=""');
    expect(html).not.toContain("Баг остался");
  });
});
