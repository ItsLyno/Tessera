import { describe, expect, it, vi } from "vitest";
import type { ModCard } from "./api";
import { createModCards } from "./modCards";

const url = (id: number, game = "cyberpunk2077") => `https://www.nexusmods.com/${game}/mods/${id}`;
const card = (modId: number): ModCard => ({ modId, summary: `About ${modId}`, cover: `cover:${modId}` });
const answer = async (_game: string, ids: number[]) => ids.map(card);

describe("createModCards", () => {
  it("asks for each mod once, in one request per game", async () => {
    const fetch = vi.fn(answer);
    const cards = createModCards(fetch);
    await cards.load([url(1), url(2), url(1), url(3, "site"), null]);
    await cards.load([url(1), url(2)]);
    expect(fetch.mock.calls).toEqual([
      ["cyberpunk2077", [1, 2]],
      ["site", [3]],
    ]);
    expect(cards.get(url(2))).toEqual(card(2));
  });

  it("splits a long list so the first cards show early", async () => {
    const fetch = vi.fn(answer);
    await createModCards(fetch).load(Array.from({ length: 90 }, (_, i) => url(i + 1)));
    expect(fetch.mock.calls.map(([, ids]) => ids.length)).toEqual([40, 40, 10]);
  });

  it("keeps what is known offline and asks for the rest after a pause", async () => {
    let now = 0;
    const fetch = vi.fn(answer);
    fetch.mockResolvedValueOnce([card(1)]);
    const cards = createModCards(fetch, () => now);
    await cards.load([url(1), url(2)]);
    expect(cards.get(url(1))).toEqual(card(1));
    expect(cards.get(url(2))).toBeNull();
    await cards.load([url(2)]);
    expect(fetch).toHaveBeenCalledTimes(1);
    now = 60_000;
    await cards.load([url(2)]);
    expect(cards.get(url(2))).toEqual(card(2));
  });

  it("stops at the first failed request", async () => {
    const fetch = vi.fn(answer);
    fetch.mockRejectedValueOnce(new Error("offline"));
    await createModCards(fetch).load(Array.from({ length: 90 }, (_, i) => url(i + 1)));
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});
