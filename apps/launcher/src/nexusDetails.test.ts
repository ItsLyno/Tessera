import { beforeEach, describe, expect, it, vi } from "vitest";
import type { CatalogDetails } from "./api";

const fetched = vi.hoisted(() => ({ calls: [] as number[] }));

vi.mock("./api", () => ({
  api: {
    nexusCatalogMod: async (modId: number): Promise<CatalogDetails> => {
      fetched.calls.push(modId);
      return { modInfo: null, description: `mod ${modId}`, files: [], requirements: [] };
    },
  },
}));

const { cachedNexusDetails, loadNexusDetails } = await import("./nexusDetails");

describe("Nexus mod details", () => {
  beforeEach(() => {
    fetched.calls = [];
  });

  it("asks Nexus once per mod and serves the card from the cache afterwards", async () => {
    expect(cachedNexusDetails("cyberpunk2077", 501)).toBeNull();
    const first = await loadNexusDetails("cyberpunk2077", 501);
    const again = await loadNexusDetails("cyberpunk2077", 501);
    expect(again).toBe(first);
    expect(cachedNexusDetails("cyberpunk2077", 501)).toBe(first);
    expect(fetched.calls).toEqual([501]);
  });

  it("asks again when the caller wants a fresh card", async () => {
    await loadNexusDetails("cyberpunk2077", 502);
    await loadNexusDetails("cyberpunk2077", 502, true);
    expect(fetched.calls).toEqual([502, 502]);
  });
});
