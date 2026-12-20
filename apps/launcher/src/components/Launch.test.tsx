import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { mock } from "../mock";
import { Launch } from "./Launch";

const state = vi.hoisted(() => ({
  settings: null as Awaited<ReturnType<typeof mock.getSettings>> | null,
  status: null as Awaited<ReturnType<typeof mock.getStatus>> | null,
  build: null as Awaited<ReturnType<typeof mock.fetchBuild>> | null,
  games: null as Awaited<ReturnType<typeof mock.games>> | null,
  profileTree: [] as Awaited<ReturnType<typeof mock.profiles>>,
  progress: null,
  run: vi.fn(),
}));

vi.mock("../store", async (importOriginal) => ({
  ...await importOriginal<typeof import("../store")>(),
  useApp: (selector?: (s: typeof state) => unknown) => (selector ? selector(state) : state),
}));

describe("launch", () => {
  beforeEach(async () => {
    state.settings = await mock.getSettings();
    state.status = { ...await mock.getStatus(), mo2Installed: true, installedVersion: "1.0", coopAvailable: true, coopActive: false };
    state.build = await mock.fetchBuild();
    state.games = await mock.games();
    state.profileTree = await mock.profiles();
  });

  it("switches the build to Coop next to Play", () => {
    expect(renderToStaticMarkup(<Launch />)).toMatch(/aria-pressed="false"[^>]*>.*Coop/);
    state.status = { ...state.status!, coopActive: true };
    expect(renderToStaticMarkup(<Launch />)).toMatch(/aria-pressed="true"[^>]*>.*Coop/);
  });

  it("has no Coop without the author's set or for the player's own MO2", () => {
    state.status = { ...state.status!, coopAvailable: false };
    expect(renderToStaticMarkup(<Launch />)).not.toContain("Coop");
    state.status = { ...state.status!, coopAvailable: true };
    state.settings = { ...state.settings!, instances: state.settings!.instances.map((i) => ({ ...i, modpack: null })) };
    expect(renderToStaticMarkup(<Launch />)).not.toContain("Coop");
  });

  it("replaces the disabled primary button with the interactive running session control", () => {
    state.status = {
      ...state.status!,
      gameRunning: true,
      gameStarted: Math.floor(Date.now() / 1000) - 65,
    };
    const html = renderToStaticMarkup(<Launch />);
    expect(html).toContain("В игре");
    expect(html).toContain('aria-haspopup="dialog"');
    expect(html).not.toContain("Игра запущена</button>");
  });
});
