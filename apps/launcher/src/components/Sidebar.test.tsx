import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mock } from "../mock";
import { Downloads } from "./SidebarStatus";
import { NexusAccount } from "./NexusAccount";
import { Inbox } from "./Inbox";
import { Topbar } from "./Topbar";
import { Sidebar } from "./Sidebar";

const state = vi.hoisted(() => ({
  page: "mods",
  settings: null as Awaited<ReturnType<typeof mock.getSettings>> | null,
  games: null as Awaited<ReturnType<typeof mock.games>> | null,
  profileTree: [] as Awaited<ReturnType<typeof mock.profiles>>,
  status: { installedVersion: "1.0" as string | null },
  nexusJobs: [],
  downloads: [] as Awaited<ReturnType<typeof mock.downloadsRecent>>,
  nexus: { account: { name: "V" }, handler: { supported: false } },
  nexusLimits: { hourly: 42, daily: 99, hourlyLimit: 500, dailyLimit: 20000 },
  launcherUpdate: null as Awaited<ReturnType<typeof mock.checkLauncherUpdate>>,
  build: null as Awaited<ReturnType<typeof mock.fetchBuild>>,
}));

vi.mock("../store", async (importOriginal) => ({
  ...await importOriginal<typeof import("../store")>(),
  useApp: (selector?: (s: typeof state) => unknown) => (selector ? selector(state) : state),
}));

describe("launcher navigation", () => {
  beforeEach(async () => {
    vi.stubGlobal("localStorage", { getItem: () => null });
    state.page = "mods";
    state.nexusLimits.hourly = 500;
    state.launcherUpdate = null;
    state.build = null;
    state.settings = await mock.getSettings();
    state.games = await mock.games();
    state.downloads = await mock.downloadsRecent();
    state.profileTree = await mock.profiles();
  });
  afterEach(() => vi.unstubAllGlobals());

  it("keeps all destinations outside the active profile and category list", () => {
    const html = renderToStaticMarkup(<Sidebar />);
    const rail = html.match(/<nav aria-label="Разделы".*?<\/nav>/)?.[0] ?? "";
    expect(rail).toMatch(/aria-label="Моды"[^>]*aria-current="page"/);
    for (const label of ["Каталог Nexus", "Загрузки", "Настройки"]) expect(rail).toContain(`aria-label="${label}"`);
    expect(rail).not.toContain("Выпуск");
    expect(html).toContain('aria-label="Сборка: LYNO//HARDWIRED"');
    expect(html).toContain("LYNO");
    expect(html).not.toContain(">Coop<");
    expect(html).not.toContain("Nexus: не выполнен вход");
  });

  it("marks the launcher as beta even with the panel closed", () => {
    vi.stubGlobal("localStorage", { getItem: (key: string) => key === "lyno.sidebarCollapsed" ? "1" : null });
    const html = renderToStaticMarkup(<Sidebar />);
    expect(html).toMatch(/title="Tessera в бете: возможны ошибки"[^>]*>beta</);
  });

  it("keeps the rail available with the panel closed", () => {
    vi.stubGlobal("localStorage", { getItem: (key: string) => key === "lyno.sidebarCollapsed" ? "1" : null });
    state.page = "catalog";
    const html = renderToStaticMarkup(<Sidebar />);
    expect(html).toMatch(/aria-label="Каталог Nexus"[^>]*aria-current="page"/);
    expect(html).toContain('aria-label="Развернуть панель"');
    expect(html).not.toContain('aria-label="Ширина боковой панели"');
  });

  it("shows downloaded archives grouped by installation state in the open panel", () => {
    const html = renderToStaticMarkup(<Downloads />);
    expect(html).toContain("Не установлены");
    expect(html).toContain("Photo Mode Unlocker");
    expect(html).toContain("Установлены");
    expect(html).toContain("Better Lightning");
  });

  it("shows the rate limits in the Nexus account instead of the sidebar", () => {
    expect(renderToStaticMarkup(<Sidebar />)).not.toContain("в сутки");
    const html = renderToStaticMarkup(<NexusAccount />);
    expect(html).toContain("в сутки");
    expect(html).toContain("в час");
  });

  it("warns when both Nexus allowances are running low", () => {
    state.nexusLimits.hourly = 42;
    expect(renderToStaticMarkup(<Inbox />)).toContain("Уведомления: 1");
    state.nexusLimits.hourly = 500;
    expect(renderToStaticMarkup(<Inbox />)).not.toContain("Уведомления: 1");
  });

  it("keeps build updates and launcher notifications accessible above the page", async () => {
    state.launcherUpdate = await mock.checkLauncherUpdate();
    state.build = { ...(await mock.fetchBuild())!, lastUpdate: null };
    const html = renderToStaticMarkup(<Topbar />);
    expect(html).toContain("Уведомления: 1");
    expect(html).toContain(`Сборка ${state.build?.latestVersion}`);
  });

  it("offers the release tools to a build author", () => {
    state.settings = { ...state.settings!, authorMode: true };
    state.page = "release";
    const html = renderToStaticMarkup(<Sidebar />);
    expect(html).toMatch(/aria-label="Выпуск"[^>]*aria-current="page"/);
    expect(html).toContain("Новая версия");
  });

  it("offers the release tools for an author's own portable MO2 before the first release", () => {
    state.settings = {
      ...state.settings!,
      authorMode: true,
      instanceDir: "D:\\Modding\\MO2",
      instances: [{ name: "My MO2", dir: "D:\\Modding\\MO2", game: "cyberpunk2077", modpack: null }],
    };
    state.status = { installedVersion: null };
    state.page = "release";
    const html = renderToStaticMarkup(<Sidebar />);
    expect(html).toMatch(/aria-label="Выпуск"[^>]*aria-current="page"/);
    expect(html).toContain("Новая версия");
    expect(html).toContain("Мастер установки");
    expect(html).not.toContain("Список модов");
    expect(html).not.toContain("Файлы модов");
    expect(html).not.toContain("Версии сборки");
  });
});
