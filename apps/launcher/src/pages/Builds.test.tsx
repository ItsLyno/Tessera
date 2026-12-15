import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { Builds } from "./Builds";

const state = vi.hoisted(() => ({ settings: { activeGame: "cyberpunk2077" }, libraryLink: null }));

vi.mock("../store", () => ({
  useApp: (selector?: (s: typeof state) => unknown) => (selector ? selector(state) : state),
}));

describe("Builds", () => {
  it("opens on Tessera builds, which take a link to any build", () => {
    const html = renderToStaticMarkup(<Builds />);
    expect(html).toContain('aria-label="Источник сборок"');
    expect(html).toMatch(/aria-pressed="true"[^>]*>Tessera</);
    for (const label of ["Nexus Collections", "Wabbajack"]) expect(html).toContain(label);
    expect(html).toContain("Ссылка на manifest.json, репозиторий GitHub или tessera://");
    expect(html).toContain("Добавить по ссылке");
    expect(html).not.toContain("Показывать 18+");
    expect(html).not.toContain("Популярные");
  });
});
