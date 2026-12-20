import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { mock } from "../mock";
import {
  activeProfileLabel,
  formatElapsed,
  GameRunning,
  GameRunningPanel,
  nextKillPhase,
  sessionRows,
} from "./GameRunning";

const state = vi.hoisted(() => ({
  settings: null as Awaited<ReturnType<typeof mock.getSettings>> | null,
  status: null as Awaited<ReturnType<typeof mock.getStatus>> | null,
  games: null as Awaited<ReturnType<typeof mock.games>> | null,
  profileTree: [] as Awaited<ReturnType<typeof mock.profiles>>,
  run: vi.fn(),
}));

vi.mock("../store", async (importOriginal) => ({
  ...await importOriginal<typeof import("../store")>(),
  useApp: (selector?: (s: typeof state) => unknown) => (selector ? selector(state) : state),
}));

describe("GameRunning", () => {
  beforeEach(async () => {
    state.settings = await mock.getSettings();
    state.games = await mock.games();
    state.profileTree = await mock.profiles();
    state.status = {
      ...await mock.getStatus(),
      gameRunning: true,
      gameStarted: Math.floor(Date.now() / 1000) - 125,
      gamePatch: "2.31",
      installedVersion: "1.4.4",
      modsEnabled: 120,
      modsTotal: 145,
      coopActive: false,
    };
    state.run.mockReset();
  });

  it("formats elapsed session time with hours when needed", () => {
    expect(formatElapsed(1000, 900_000)).toBe("00:00");
    expect(formatElapsed(1000, 1_125_000)).toBe("02:05");
    expect(formatElapsed(1000, 4_725_000)).toBe("1:02:05");
  });

  it("omits empty patch and build rows instead of showing dashes", () => {
    const full = sessionRows(state.status!);
    expect(full).toEqual([
      ["Патч игры", "2.31"],
      ["Сборка", "1.4.4"],
      ["Модов включено", "120 из 145"],
    ]);

    const ownMo2 = sessionRows({ ...state.status!, gamePatch: null, installedVersion: null });
    expect(ownMo2).toEqual([["Модов включено", "120 из 145"]]);
  });

  it("resolves active build or own-profile label from profileTree", () => {
    expect(activeProfileLabel(state.profileTree)).toBe("LYNO//HARDWIRED");
    expect(
      activeProfileLabel([
        {
          kind: "own",
          name: "My MO2",
          dir: "D:\\MO2",
          active: true,
          profiles: [
            { name: "Default", active: false },
            { name: "Hardcore", active: true },
          ],
        },
      ]),
    ).toBe("Hardcore");
  });

  it("enforces two-step confirmation in the kill phase state machine", () => {
    expect(nextKillPhase("idle", "confirm")).toBe("idle");
    expect(nextKillPhase("idle", "request")).toBe("confirm");
    expect(nextKillPhase("confirm", "cancel")).toBe("idle");
    expect(nextKillPhase("confirm", "confirm")).toBe("stopping");
    expect(nextKillPhase("stopping", "cancel")).toBe("stopping");
    expect(nextKillPhase("stopping", "request")).toBe("stopping");
    expect(nextKillPhase("stopping", "reset")).toBe("idle");
  });

  it("renders a compact topbar trigger with separate status announcement and optional timer", () => {
    const html = renderToStaticMarkup(<GameRunning />);
    expect(html).toContain("В игре");
    expect(html).toContain("tabular-nums");
    expect(html).toContain('role="status"');
    expect(html).not.toContain("fixed inset-x-0");

    state.status = { ...state.status!, gameStarted: null };
    const withoutTimer = renderToStaticMarkup(<GameRunning />);
    expect(withoutTimer).toContain("В игре");
    expect(withoutTimer).not.toContain("<time");
  });

  it("renders session details, Coop badge, and two-step kill confirmation inside the panel", () => {
    const game = state.games!.games[0]!;
    const idleHtml = renderToStaticMarkup(
      <GameRunningPanel
        game={game}
        profileLabel="LYNO//HARDWIRED"
        status={{ ...state.status!, coopActive: true }}
        elapsed="02:05"
        killPhase="idle"
        onOpenLogs={() => undefined}
        onRequestKill={() => undefined}
        onCancelKill={() => undefined}
        onConfirmKill={() => undefined}
      />,
    );
    expect(idleHtml).toContain(game.name);
    expect(idleHtml).toContain("LYNO//HARDWIRED");
    expect(idleHtml).toContain("Coop");
    expect(idleHtml).toContain("Логи");
    expect(idleHtml).toContain("Завершить игру");
    expect(idleHtml).not.toContain('role="alertdialog"');

    const confirmHtml = renderToStaticMarkup(
      <GameRunningPanel
        game={game}
        profileLabel="LYNO//HARDWIRED"
        status={state.status!}
        elapsed="02:05"
        killPhase="confirm"
        onOpenLogs={() => undefined}
        onRequestKill={() => undefined}
        onCancelKill={() => undefined}
        onConfirmKill={() => undefined}
      />,
    );
    expect(confirmHtml).toContain('role="alertdialog"');
    expect(confirmHtml).toContain("Отмена");
    expect(confirmHtml).toContain("Завершить процесс");

    const stoppingHtml = renderToStaticMarkup(
      <GameRunningPanel
        game={game}
        profileLabel="LYNO//HARDWIRED"
        status={state.status!}
        elapsed="02:05"
        killPhase="stopping"
        onOpenLogs={() => undefined}
        onRequestKill={() => undefined}
        onCancelKill={() => undefined}
        onConfirmKill={() => undefined}
      />,
    );
    expect(stoppingHtml).toContain("Завершение…");
    expect(stoppingHtml).toMatch(/disabled=""[^>]*>.*Завершение…/);
  });
});
