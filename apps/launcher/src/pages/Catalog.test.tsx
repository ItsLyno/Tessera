import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Catalog } from "./Catalog";

const state = vi.hoisted(() => ({
  settings: { activeGame: "cyberpunk2077", games: {} },
  build: null,
  userMods: [],
  nexusUpdates: null,
  downloads: [],
  nexusJobs: [],
  nexusWebQueue: [],
  nexus: { account: null },
  openSettings: vi.fn(),
}));

vi.mock("../store", () => ({
  useApp: (selector?: (s: typeof state) => unknown) => (selector ? selector(state) : state),
}));

describe("Catalog", () => {
  beforeEach(() => {
    vi.stubGlobal("localStorage", { getItem: () => null, setItem: vi.fn() });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("shows discovery presets with month selected by default", () => {
    const html = renderToStaticMarkup(<Catalog />);
    expect(html).toContain('aria-label="Подборка модов"');
    for (const label of ["За неделю", "За месяц", "Свежие", "Обновлённые", "За всё время"]) {
      expect(html).toContain(label);
    }
    expect(html).toMatch(/aria-pressed="true"[^>]*>За месяц</);
  });

  it("renders hide-installed toggle in the main toolbar and restores it from localStorage", () => {
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => (key === "lyno.catalogHideInstalled" ? "1" : null),
      setItem: vi.fn(),
    });
    const html = renderToStaticMarkup(<Catalog />);
    expect(html).toContain("Скрыть установленные");
    expect(html).toMatch(/aria-checked="true"/);
    expect(html).toContain("Поиск по названию, URL или #id");
  });

  it("hides the download hint for signed-in users once dismissed", () => {
    state.nexus = { account: { name: "V", premium: true } } as never;
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => (key === "lyno.catalogHintDismissed" ? "1" : null),
      setItem: vi.fn(),
    });
    const html = renderToStaticMarkup(<Catalog />);
    expect(html).not.toContain("Premium: файлы скачиваются прямо в лаунчер");
    state.nexus = { account: null };
  });
});
