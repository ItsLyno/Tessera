import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { TesseraBuild } from "../../api";
import { BuildShowcase } from "./BuildShowcase";

const verifiedBuild: TesseraBuild = {
  id: "tessera:lyno",
  name: "LYNO//HARDWIRED",
  author: "LYNO",
  summary: "Сбалансированная сборка модов для Cyberpunk 2077",
  image: "https://example.com/cover.jpg",
  url: "https://github.com/LynoBa/LYNO-HARDWIRED",
  mods: 210,
  size: 15 * 1024 * 1024 * 1024,
  downloads: null,
  endorsements: null,
  updatedAt: "2026-12-15T00:00:00Z",
  version: "2.0.0",
  gameVersion: "2.31",
  tags: [],
  adult: false,
  manifest: "https://raw.githubusercontent.com/LynoBa/LYNO-HARDWIRED/main/build/manifest.json",
  game: "cyberpunk2077",
  verified: true,
  own: false,
  installed: false,
};

const customBuild: TesseraBuild = {
  ...verifiedBuild,
  id: "tessera:custom",
  name: "Night City Lite",
  author: "V",
  manifest: "https://example.com/custom/manifest.json",
  verified: false,
  own: true,
};

describe("BuildShowcase", () => {
  it("renders a single verified build as a centered onboarding glass card", () => {
    const html = renderToStaticMarkup(
      <BuildShowcase
        gameName="Cyberpunk 2077"
        builds={[verifiedBuild]}
        loading={false}
        error={null}
        registryUnavailable={false}
        selected={verifiedBuild}
        onSelect={() => undefined}
        onRetry={() => undefined}
        onPreviewLink={async () => undefined}
      />,
    );
    expect(html).toContain("Выберите сборку.");
    expect(html).toContain("LYNO//HARDWIRED");
    expect(html).toContain("backdrop-blur-md");
    expect(html).toContain("ring-accent");
    expect(html).toContain("Игра 2.31");
    expect(html).toContain("210");
    expect(html).not.toContain("Эту сборку не проверяли");
  });

  it("shows search and a multi-column grid when multiple builds are available", () => {
    const html = renderToStaticMarkup(
      <BuildShowcase
        gameName="Cyberpunk 2077"
        builds={[verifiedBuild, customBuild]}
        loading={false}
        error={null}
        registryUnavailable={false}
        selected={customBuild}
        onSelect={() => undefined}
        onRetry={() => undefined}
        onPreviewLink={async () => undefined}
      />,
    );
    expect(html).toContain("Поиск по названию или автору");
    expect(html).toContain("LYNO//HARDWIRED");
    expect(html).toContain("Night City Lite");
    expect(html).toContain("Не проверена");
    expect(html).toContain("Эту сборку не проверяли");
  });

  it("shows the link form immediately when no builds are listed for the game", () => {
    const html = renderToStaticMarkup(
      <BuildShowcase
        gameName="Skyrim"
        builds={[]}
        loading={false}
        error={null}
        registryUnavailable={false}
        selected={null}
        onSelect={() => undefined}
        onRetry={() => undefined}
        onPreviewLink={async () => undefined}
      />,
    );
    expect(html).toContain("Ссылка на manifest.json, репозиторий GitHub или tessera://");
    expect(html).toContain("Найти");
  });
});
