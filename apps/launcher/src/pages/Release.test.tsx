import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Games, Settings } from "../api";
import { ChannelPromote } from "../components/ChannelPromote";
import { Release } from "./Release";

const state = vi.hoisted(() => ({
  settings: null as Settings | null,
  games: null as Games | null,
  status: {
    mo2Installed: true,
    installedVersion: null as string | null,
    gamePatch: "1.6.1170" as string | null,
  },
  build: null,
  progress: null,
  verifyProgress: null,
  verifyReport: null,
  authorRun: null,
  built: null,
  published: null,
  userMods: [],
  verify: vi.fn(),
  run: vi.fn(),
  refreshStatus: vi.fn(),
  refreshBuild: vi.fn(),
  startRevert: vi.fn(),
  refreshBuilt: vi.fn(),
  startAuthorJob: vi.fn(),
  previewWizard: vi.fn(),
}));

vi.mock("../store", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../store")>()),
  useApp: (selector?: (s: typeof state) => unknown) => (selector ? selector(state) : state),
}));

vi.mock("../components/Slot", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../components/Slot")>()),
  Slot: ({ children }: { children: ReactNode }) => children,
}));

describe("Release", () => {
  beforeEach(() => {
    state.status = {
      mo2Installed: true,
      installedVersion: null,
      gamePatch: "1.6.1170",
    };
    state.settings = {
      activeGame: "skyrimse",
      instanceDir: "D:\\MO2",
      instances: [{ name: "My MO2", dir: "D:\\MO2", game: "skyrimse", build: false }],
      games: ["skyrimse"],
      gameDirs: { skyrimse: "D:\\Games\\Skyrim" },
      authorMode: true,
      authorRepos: { skyrimse: "alice/my-pack" },
      authorOutDir: null,
      updateCheckHours: 6,
      beta: false,
      autoInstall: {},
    } as Settings;
    state.games = {
      games: [
        {
          id: "skyrimse",
          name: "Skyrim",
          exe: "SkyrimSE.exe",
          cover: null,
          accent: null,
          dir: "D:\\Games\\Skyrim",
          store: null,
          instances: 1,
          plugin: null,
          repo: "alice/my-pack",
          modpack: null,
          requires: [],
        },
      ],
      errors: [],
    };
  });

  it("renders the first-release builder for any game and portable MO2 repository", () => {
    const html = renderToStaticMarkup(<Release />);
    expect(html).toContain("первый выпуск");
    expect(html).toContain("alice/my-pack");
    expect(html).toContain("Название сборки");
    expect(html).toContain("Собрать 1.0.0");
    expect(html).not.toContain("Список модов");
    expect(html).not.toContain("Файлы модов");
    expect(html).not.toContain("Версии сборки");
  });

  it("prompts to set up MO2 when no instance is installed", () => {
    state.status.mo2Installed = false;
    const html = renderToStaticMarkup(<Release />);
    expect(html).toContain("Сначала установите или подключите Mod Organizer 2 в настройках.");
  });

  it("shows empty repository message in ChannelPromote when both channels are empty", () => {
    const html = renderToStaticMarkup(<ChannelPromote canPublish={true} channels={{ beta: null, release: null }} />);
    expect(html).toContain("В репозитории ещё нет опубликованных версий.");
    expect(html).not.toContain("В релизе та же версия, что в бете.");
  });
});
