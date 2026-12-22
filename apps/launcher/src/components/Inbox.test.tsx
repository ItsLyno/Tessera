import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { mock } from "../mock";
import { InboxList } from "./Inbox";

type State = {
  status: Awaited<ReturnType<typeof mock.getStatus>> | null;
  build: Awaited<ReturnType<typeof mock.fetchBuild>>;
  settings: Awaited<ReturnType<typeof mock.getSettings>> | null;
  games: Awaited<ReturnType<typeof mock.games>> | null;
  nexus: { account: { name: string; premium: boolean } | null } | null;
  nexusUpdates: unknown;
  [key: string]: unknown;
};

const state = vi.hoisted(() => ({
  status: null, build: null, settings: null, games: null, nexus: null, nexusUpdates: null,
  nexusLimits: null, launcherUpdate: null, runReport: null, progress: null, backupProgress: null,
}) as State);

vi.mock("../store", async (importOriginal) => ({
  ...await importOriginal<typeof import("../store")>(),
  useApp: (selector?: (s: typeof state) => unknown) => (selector ? selector(state) : state),
}));

const render = () => renderToStaticMarkup(<InboxList onClose={() => {}} onProblems={() => {}} />);

describe("what needs attention", () => {
  beforeEach(async () => {
    state.settings = await mock.getSettings();
    state.games = await mock.games();
    state.status = { ...(await mock.getStatus()), gameFound: true, gameMismatch: null, gameRunning: false, mo2Running: false };
    state.build = { ...(await mock.fetchBuild())!, mods: [], lastUpdate: null };
    state.nexus = null;
    state.nexusUpdates = null;
  });

  it("says so when everything is fine", () => {
    expect(render()).toContain("Всё в порядке");
  });

  it("reports a missing game and a game of another patch", () => {
    state.status = { ...state.status!, gameFound: false };
    expect(render()).toContain("Игра не найдена");
    state.status = { ...state.status!, gameFound: true, gameMismatch: { expected: "2.3", found: "2.31", newer: true } };
    expect(render()).toContain("У вас патч 2.31, а сборка сделана для патча 2.3");
  });

  it("fixes missing dependencies, but not while the game is running", async () => {
    state.build = await mock.fetchBuild();
    expect(render()).toContain("1 моду не хватает зависимостей");
    expect(render()).toContain("Better HUD");
    expect(render()).not.toMatch(/<button[^>]*disabled=""[^>]*>Включить</);
    state.status = { ...state.status!, gameRunning: true };
    expect(render()).toMatch(/<button[^>]*disabled=""[^>]*>Включить</);
  });

  it("names what fixing damaged files really does: a repair, or the pending build update", async () => {
    const build = (await mock.fetchBuild())!;
    state.build = { ...build, repairs: 1, installedVersion: build.latestVersion };
    expect(render()).toContain(">Восстановить<");
    state.build = { ...build, repairs: 1, installedVersion: "1.0.0" };
    expect(render()).toContain(">Обновить сборку<");
    expect(render()).not.toContain(">Восстановить<");
  });

  it("offers to update every mod at once only with a Nexus account", () => {
    state.nexusUpdates = {
      mods: [{ folder: "A", canUpdate: true, status: { kind: "update", file: null, version: "2.0" }, needs: [] }],
    };
    expect(render()).toContain("1 обновление на Nexus");
    expect(render()).not.toContain("Обновить все");
    state.nexus = { account: { name: "player", premium: false } };
    expect(render()).toContain("Обновить все");
  });
});
