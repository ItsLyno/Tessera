import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { mock } from "../mock";
import { Notices } from "./Notices";

const state = vi.hoisted(() => ({
  status: null as Awaited<ReturnType<typeof mock.getStatus>> | null,
  progress: null,
  openSettings: vi.fn(),
  games: null as Awaited<ReturnType<typeof mock.games>> | null,
  settings: null as Awaited<ReturnType<typeof mock.getSettings>> | null,
}));

vi.mock("../store", async (importOriginal) => ({
  ...await importOriginal<typeof import("../store")>(),
  useApp: (selector?: (s: typeof state) => unknown) => (selector ? selector(state) : state),
}));

describe("Notices", () => {
  beforeEach(async () => {
    state.settings = await mock.getSettings();
    state.games = await mock.games();
    state.status = { ...await mock.getStatus(), gameFound: true, gameMismatch: null, gameRunning: false };
  });

  it("stays empty for a healthy idle setup", () => {
    expect(renderToStaticMarkup(<Notices />)).not.toContain('role="alert"');
  });

  it("shows a read-only lock banner while the game is running", () => {
    state.status = { ...state.status!, gameRunning: true };
    const html = renderToStaticMarkup(<Notices />);
    expect(html).toContain('role="alert"');
    expect(html).toContain("Игра запущена — список модов только для чтения");
  });
});
