import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { GamePlugins } from "./GamePlugins";

vi.mock("../store", () => ({
  useApp: () => ({ games: { games: [], errors: [] } }),
}));

describe("game plugin settings", () => {
  it("offers a copyable prompt with the launcher format and installation steps", () => {
    const html = renderToStaticMarkup(<GamePlugins />);
    expect(html).toMatch(/<button[^>]*>.*?Скопировать промпт<\/button>/);
    expect(html).toMatch(/<button[^>]*aria-expanded="false"[^>]*>.*?Показать промпт<\/button>/);
    expect(html).toMatch(/<div[^>]*\bhidden=""[^>]*><pre[^>]*>/);
    expect(html).toContain("api = 1");
    expect(html).toContain("game_name");
    expect(html).toContain("Добавить плагин…");
    expect(html).toContain("Перезапустить лаунчер");
  });
});
