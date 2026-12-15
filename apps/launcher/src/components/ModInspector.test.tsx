import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { CatalogDetails, Need } from "../api";
import type { ModView } from "../modInspector";

vi.mock("../api", () => ({
  api: {
    nexusCatalogMod: async (modId: number): Promise<CatalogDetails> => ({
      modInfo: {
        modId,
        name: "Nova LUT",
        summary: "Кинематографичная цветокоррекция",
        version: "2.4",
        category: "Visuals",
        author: "Coda",
        downloads: 1,
        endorsements: 1,
        createdAt: "",
        updatedAt: "",
        adult: false,
        thumbnail: null,
        picture: "https://example.com/nova.webp",
        pageUrl: "",
        filesUrl: "",
      },
      description: "",
      files: [],
      requirements: [],
    }),
  },
}));

const { ModInspector } = await import("./ModInspector");
const { loadNexusDetails } = await import("../nexusDetails");

const view = (extra: Partial<ModView> = {}): ModView => ({
  title: "Cyber Engine Tweaks",
  author: "yamashi",
  description: "Скриптовый фреймворк",
  nexusUrl: null,
  facts: [
    { label: "Версия", value: "1.35.0" },
    { label: "На Nexus", value: "1.36.0", tone: "ok" },
  ],
  requires: [
    { title: "RED4ext", ok: true },
    { title: "Codeware", ok: false },
  ],
  requiredBy: ["AMM"],
  ...extra,
});

const render = (v: ModView, needs: Need[] = []) =>
  renderToStaticMarkup(
    <ModInspector
      view={v}
      installed
      needs={needs}
      onClose={() => undefined}
      onMenu={() => undefined}
      onFolder={() => undefined}
      onConflicts={() => undefined}
      onOpenUrl={() => undefined}
    />,
  );

describe("mod inspector panel", () => {
  it("shows the mod's facts, what it requires with the missing one marked, and who needs it", () => {
    const html = render(view());
    expect(html).toContain('aria-label="О моде"');
    expect(html).toContain("Cyber Engine Tweaks");
    expect(html).toContain("yamashi");
    expect(html).toMatch(/На Nexus<\/dt><dd[^>]*text-ok[^>]*>1\.36\.0/);
    expect(html).toMatch(/Codeware.*не включён/);
    expect(html).not.toMatch(/RED4ext.*не включён.*Codeware/);
    expect(html).toContain("AMM");
    expect(html).toContain("Скриптовый фреймворк");
    expect(html).not.toContain("Nexus</button>");
  });

  it("lists requirements from the Nexus page that the list doesn't meet", () => {
    const html = render(view({ requires: [] }), [
      { modId: 4197, name: "Mod Settings", url: "https://www.nexusmods.com/cyberpunk2077/mods/4197", notes: "", disabled: null },
      { modId: 1511, name: "ArchiveXL", url: "https://www.nexusmods.com/cyberpunk2077/mods/1511", notes: "", disabled: "ArchiveXL" },
    ]);
    expect(html).toContain("Требования на Nexus");
    expect(html).toMatch(/Mod Settings.*не установлен/);
    expect(html).toMatch(/ArchiveXL.*выключен/);
  });

  it("uses the Nexus card for the picture and the summary a mod has no description for", async () => {
    await loadNexusDetails("cyberpunk2077", 2241);
    const html = render(view({ description: null, author: null, nexusUrl: "https://www.nexusmods.com/cyberpunk2077/mods/2241" }));
    expect(html).toContain('src="https://example.com/nova.webp"');
    expect(html).toContain("Кинематографичная цветокоррекция");
    expect(html).toContain("Coda");
    expect(html).toContain("Nexus #2241");
  });
});
