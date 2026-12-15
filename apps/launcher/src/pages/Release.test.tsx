import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { BuiltRelease, Games, Pending, Settings, VerifyReport } from "../api";
import { ChannelPromote } from "../components/ChannelPromote";
import { ReleaseBuilder } from "../components/ReleaseBuilder";
import { ModListChanges, Release, VerifiedFilesReport } from "./Release";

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
  built: null as BuiltRelease | null,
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
    state.built = null;
    state.verifyReport = null;
    state.status = {
      mo2Installed: true,
      installedVersion: null,
      gamePatch: "1.6.1170",
    };
    state.settings = {
      activeGame: "skyrimse",
      instanceDir: "D:\\MO2",
      instances: [{ name: "My MO2", dir: "D:\\MO2", game: "skyrimse", modpack: null }],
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

  it("renders built release actions above repacked items with collapsed file details and category filters", () => {
    const empty = { count: 0, sample: [] };
    state.built = {
      version: "1.4.3",
      gameVersion: "2.5",
      notes: ["Исправлен баланс оружия"],
      repacked: [
        { name: "Kiroshi Night Vision", changed: false, size: 14_000, files: null },
        {
          name: "DigitalVixen Core",
          changed: true,
          size: 580_000,
          files: {
            changed: { count: 302, sample: ["r6/scripts/DVCore_Clock.reds"] },
            added: { count: 33, sample: ["r6/scripts/DVCore_Api5_0_3.reds"] },
            missing: empty,
            settings: { count: 1, sample: ["r6/config/itemfacts.json"] },
          },
        },
        {
          name: "ArchiveXL",
          changed: true,
          size: 2048,
          files: {
            changed: empty,
            added: empty,
            missing: empty,
            settings: { count: 1, sample: ["red4ext/plugins/ArchiveXL/config.json"] },
          },
        },
      ],
      uploadSize: 2_100_000_000,
      mods: 426,
      warnings: ["warn 1", "warn 2", "warn 3"],
      restored: false,
    };

    const html = renderToStaticMarkup(<ReleaseBuilder canPublish={true} pending={null} />);

    expect(html.indexOf("Опубликовать 1.4.3 в бету")).toBeLessThan(html.indexOf("DigitalVixen Core"));
    expect(html.indexOf("ArchiveXL")).toBeLessThan(html.indexOf("DigitalVixen Core"));
    expect(html.indexOf("DigitalVixen Core")).toBeLessThan(html.indexOf("Kiroshi Night Vision"));
    expect(html).toContain("Только настройки");
    expect(html).toContain("Изменены");
    expect(html).toContain("Новые");
    expect(html).toContain("~302");
    expect(html).toContain("+33");
    expect(html).toMatch(/<button[^>]*aria-expanded="false"[^>]*>.*?DigitalVixen Core.*?<\/button>/);
    expect(html).toMatch(/<div[^>]*\bhidden=""[^>]*>.*?DVCore_Clock\.reds/);
    expect(html).toMatch(/<button[^>]*aria-expanded="false"[^>]*>.*?Предупреждения.*?3.*?<\/button>/);
  });

  it("renders mod list changes as collapsed category rows instead of comma-joined paragraphs", () => {
    const pending: Pending = {
      added: ["Mod Alpha", "Mod Beta"],
      removed: ["Mod Old"],
      renamed: [["Old Name", "New Name"]],
      toggled: ["Ultra Plus"],
      separators: [],
      metadata: ["Calendar"],
      reordered: true,
      personal: ["Personal Mod"],
    };

    const html = renderToStaticMarkup(<ModListChanges pending={pending} installed="1.4.2" />);

    expect(html).toMatch(/<button[^>]*aria-expanded="false"[^>]*>.*?Новые.*?2.*?<\/button>/);
    expect(html).toMatch(/<button[^>]*aria-expanded="false"[^>]*>.*?Удалены.*?1.*?<\/button>/);
    expect(html).toContain("<li>Mod Alpha</li>");
    expect(html).toContain("<li>Mod Beta</li>");
    expect(html).not.toContain("Mod Alpha, Mod Beta");
    expect(html).toContain("Old Name → New Name");
    expect(html).toContain("Порядок модов или разделителей изменён");
    expect(html).toMatch(/<button[^>]*aria-expanded="false"[^>]*>.*?LYNO USER MODS.*?1.*?<\/button>/);
  });

  it("renders verified file differences in collapsed expandable mod rows", () => {
    const empty = { count: 0, sample: [] };
    const report: VerifyReport = {
      checked: 426,
      damaged: [
        {
          id: "m1",
          folder: "RedWindows",
          problem: {
            kind: "files",
            changed: { count: 13, sample: ["r6/scripts/RW_API.reds"] },
            added: { count: 1, sample: ["r6/scripts/RW_Api3_0_0.reds"] },
            missing: empty,
          },
        },
      ],
      customized: [
        { id: "m2", folder: "ArchiveXL", files: { count: 1, sample: ["red4ext/plugins/ArchiveXL/config.json"] } },
      ],
    };

    const html = renderToStaticMarkup(<VerifiedFilesReport report={report} titleOf={(_id, folder) => folder} />);

    expect(html).toContain("~13");
    expect(html).toContain("+1");
    expect(html).toMatch(/<button[^>]*aria-expanded="false"[^>]*>.*?RedWindows.*?<\/button>/);
    expect(html).toMatch(/<div[^>]*\bhidden=""[^>]*>.*?RW_API\.reds/);
    expect(html).toMatch(/<button[^>]*aria-expanded="false"[^>]*>.*?ArchiveXL.*?<\/button>/);
    expect(html).toMatch(/<div[^>]*\bhidden=""[^>]*>.*?config\.json/);
  });
});
