import { describe, expect, it, vi } from "vitest";
import type { CatalogMod, CatalogPage, ModUpdateRow } from "./api";
import {
  activePreset,
  buildInstalledIndex,
  CATALOG_PRESETS,
  compactCount,
  DEFAULT_PRESET,
  downloadWay,
  fileDownloadUrl,
  filtersActive,
  installedModState,
  launcherLanguage,
  loadCatalogBatch,
  mergeCatalogPage,
  modDisplayDate,
  nexusModIdFromUrl,
  NO_FILTERS,
  parseCatalogModInput,
  presetById,
  updateDownloads,
  primaryFile,
  toggleTag,
} from "./catalog";

describe("a catalog download", () => {
  it("goes straight to the queue for a Premium account", () => {
    expect(downloadWay({ name: "V", premium: true })).toBe("direct");
  });

  it("uses a browser popup window for a logged-in free account", () => {
    expect(downloadWay({ name: "V", premium: false })).toBe("popup");
  });

  it("opens the files page when not logged in", () => {
    expect(downloadWay(null)).toBe("page");
  });

  it("builds a direct nmm file download url", () => {
    expect(fileDownloadUrl("cyberpunk2077", 107, 9876)).toBe(
      "https://www.nexusmods.com/cyberpunk2077/mods/107?tab=files&file_id=9876&nmm=1",
    );
  });
});

describe("primaryFile", () => {
  const file = (file_id: number, category_name: string | null) => ({
    file_id,
    name: `f${file_id}`,
    version: "1.0",
    category_name,
    file_name: `f${file_id}.zip`,
    size_in_bytes: 1024,
    size_kb: null,
    uploaded_timestamp: 100,
  });

  it("picks the sole MAIN file or the only file", () => {
    expect(primaryFile([file(1, "MAIN"), file(2, "OPTIONAL")])?.file_id).toBe(1);
    expect(primaryFile([file(5, "OPTIONAL")])?.file_id).toBe(5);
  });

  it("returns null when multiple MAIN files exist or the list is empty", () => {
    expect(primaryFile([file(1, "MAIN"), file(2, "MAIN")])).toBeNull();
    expect(primaryFile([])).toBeNull();
  });
});

describe("installedModState", () => {
  it("parses Nexus mod ids from URLs", () => {
    expect(nexusModIdFromUrl("https://www.nexusmods.com/cyberpunk2077/mods/107?tab=files")).toBe(107);
    expect(nexusModIdFromUrl("https://example.com/foo")).toBeNull();
    expect(nexusModIdFromUrl(null)).toBeNull();
  });

  it("detects build, enabled user and disabled mods", () => {
    const buildMods = [
      { kind: "mod" as const, id: "cet", name: "CET", title: null, version: "1.0", author: null, nexusUrl: "https://www.nexusmods.com/cyberpunk2077/mods/107", enabled: true, optional: false, description: null, requires: [], size: 1, outdated: false, installed: true, recent: null, damaged: false, removed: false, published: true },
    ];
    const userMods = [
      { kind: "mod" as const, name: "My Mod", enabled: true, version: "1.0", nexusUrl: "https://www.nexusmods.com/cyberpunk2077/mods/200", after: null, buildId: null },
      { kind: "mod" as const, name: "Off Mod", enabled: false, version: "1.0", nexusUrl: "https://www.nexusmods.com/cyberpunk2077/mods/300", after: null, buildId: null },
    ];
    expect(installedModState(107, buildMods, userMods, null)).toBe("build");
    expect(installedModState(200, buildMods, userMods, null)).toBe("installed");
    expect(installedModState(300, buildMods, userMods, null)).toBe("disabled");
    expect(installedModState(999, buildMods, userMods, null)).toBeNull();
    const index = buildInstalledIndex(buildMods, userMods, null);
    expect(index.get(107)).toBe("build");
    expect(index.get(200)).toBe("installed");
    expect(index.get(300)).toBe("disabled");
    expect(index.get(999)).toBeUndefined();
  });

  it("keeps disabled state even when the mod is listed in Nexus updates", () => {
    const userMods = [
      { kind: "mod" as const, name: "Off Mod", enabled: false, version: "1.0", nexusUrl: "https://www.nexusmods.com/cyberpunk2077/mods/300", after: null, buildId: null },
    ];
    const updates = {
      mods: [
        { folder: "Off Mod", game: "cyberpunk2077", modId: 300, version: "1.0", personal: true, managed: false, canUpdate: true, status: { kind: "upToDate" as const }, pageUrl: "", needs: [] },
        { folder: "Tracked Only", game: "cyberpunk2077", modId: 400, version: "1.0", personal: false, managed: true, canUpdate: false, status: { kind: "upToDate" as const }, pageUrl: "", needs: [] },
      ],
      untracked: [],
      checkedAt: 1,
      rateLimit: null,
    };
    expect(installedModState(300, null, userMods, updates)).toBe("disabled");
    expect(installedModState(400, null, userMods, updates)).toBe("build");
  });
});

describe("catalog presets", () => {
  it("matches known sort and period pairs and returns null for custom ones", () => {
    expect(CATALOG_PRESETS.map((p) => p.id)).toEqual(["week", "month", "newest", "updated", "allTime"]);
    expect(presetById(DEFAULT_PRESET)).toMatchObject({ id: "month", sort: "endorsements", period: "month" });
    expect(activePreset("endorsements", "week")).toBe("week");
    expect(activePreset("endorsements", "month")).toBe("month");
    expect(activePreset("created", null)).toBe("newest");
    expect(activePreset("updated", null)).toBe("updated");
    expect(activePreset("endorsements", null)).toBe("allTime");
    expect(activePreset("updated", "day")).toBeNull();
    expect(activePreset("endorsements", "year")).toBeNull();
  });
});

describe("catalog pagination and batch loading", () => {
  const mod = (modId: number): CatalogMod => ({
    modId,
    name: `Mod ${modId}`,
    summary: "",
    version: "1.0",
    category: "Gameplay",
    author: "author",
    downloads: 100,
    endorsements: 10,
    createdAt: "2026-11-15T00:00:00Z",
    updatedAt: "2026-12-01T00:00:00Z",
    adult: false,
    thumbnail: null,
    picture: null,
    pageUrl: `https://www.nexusmods.com/cyberpunk2077/mods/${modId}`,
    filesUrl: `https://www.nexusmods.com/cyberpunk2077/mods/${modId}?tab=files`,
  });

  const page = (ids: number[], total: number): CatalogPage => ({
    game: "cyberpunk2077",
    total,
    mods: ids.map(mod),
  });

  it("deduplicates merged pages while advancing offset by fetched count", () => {
    const first = mergeCatalogPage(null, page([1, 2, 3], 6), 0);
    expect(first.mods.map((m) => m.modId)).toEqual([1, 2, 3]);
    expect(first.nextOffset).toBe(3);
    expect(first.hasMore).toBe(true);

    const second = mergeCatalogPage(first, page([3, 4, 5], 6), 3);
    expect(second.mods.map((m) => m.modId)).toEqual([1, 2, 3, 4, 5]);
    expect(second.nextOffset).toBe(6);
    expect(second.hasMore).toBe(false);

    const empty = mergeCatalogPage(first, page([], 100), 3);
    expect(empty.hasMore).toBe(false);
  });

  it("loads a single page when enough mods are visible", async () => {
    const fetchPage = vi.fn(async () => page([1, 2, 3, 4], 10));
    const feed = await loadCatalogBatch({
      fetchPage,
      prev: null,
      offset: 0,
      isVisible: () => true,
      minVisible: 3,
      maxPages: 5,
    });
    expect(fetchPage).toHaveBeenCalledTimes(1);
    expect(fetchPage).toHaveBeenCalledWith(0);
    expect(feed?.mods.map((m) => m.modId)).toEqual([1, 2, 3, 4]);
    expect(feed?.hasMore).toBe(true);
  });

  it("keeps fetching pages until minVisible uninstalled mods are found", async () => {
    const installed = new Set([1, 2, 3, 4, 5]);
    const pages: Record<number, CatalogPage> = {
      0: page([1, 2, 3], 9),
      3: page([4, 5, 6], 9),
      6: page([7, 8, 9], 9),
    };
    const fetchPage = vi.fn(async (offset: number) => pages[offset]);
    const feed = await loadCatalogBatch({
      fetchPage,
      prev: null,
      offset: 0,
      isVisible: (m) => !installed.has(m.modId),
      minVisible: 3,
      maxPages: 5,
    });
    expect(fetchPage.mock.calls).toEqual([[0], [3], [6]]);
    expect(feed?.mods.filter((m) => !installed.has(m.modId)).map((m) => m.modId)).toEqual([6, 7, 8, 9]);
    expect(feed?.hasMore).toBe(false);
  });

  it("stops after maxPages when all fetched mods are hidden", async () => {
    const fetchPage = vi.fn(async (offset: number) => page([offset + 1, offset + 2], 100));
    const feed = await loadCatalogBatch({
      fetchPage,
      prev: null,
      offset: 0,
      isVisible: () => false,
      minVisible: 3,
      maxPages: 2,
    });
    expect(fetchPage).toHaveBeenCalledTimes(2);
    expect(feed?.nextOffset).toBe(4);
    expect(feed?.hasMore).toBe(true);
  });

  it("aborts immediately when the request becomes stale mid-batch", async () => {
    let stale = false;
    const fetchPage = vi.fn(async (offset: number) => {
      if (offset === 0) stale = true;
      return page([offset + 1], 10);
    });
    const feed = await loadCatalogBatch({
      fetchPage,
      prev: null,
      offset: 0,
      isVisible: () => false,
      minVisible: 3,
      maxPages: 5,
      isStale: () => stale,
    });
    expect(fetchPage).toHaveBeenCalledTimes(1);
    expect(feed).toBeNull();
  });
});

describe("a catalog count", () => {
  it("shortens thousands and millions the Russian way", () => {
    expect(compactCount(950)).toBe("950");
    expect(compactCount(45_136)).toBe("45 тыс.");
    expect(compactCount(1_500)).toBe("1,5 тыс.");
    expect(compactCount(2_106_387)).toBe("2,1 млн");
  });
});

describe("catalog filters", () => {
  it("are active once anything narrows the list", () => {
    expect(filtersActive(NO_FILTERS)).toBe(false);
    expect(filtersActive({ ...NO_FILTERS, category: "Vehicles" })).toBe(true);
    expect(filtersActive({ ...NO_FILTERS, tags: ["Gameplay"] })).toBe(true);
    expect(filtersActive({ ...NO_FILTERS, period: "week" })).toBe(true);
    expect(filtersActive({ ...NO_FILTERS, hideAi: true })).toBe(true);
    expect(filtersActive({ ...NO_FILTERS, hideTranslations: true })).toBe(true);
    expect(filtersActive({ ...NO_FILTERS, author: "yamashi" })).toBe(true);
    expect(filtersActive({ ...NO_FILTERS, hideInstalled: true })).toBe(true);
    expect(filtersActive({ ...NO_FILTERS, adult: true })).toBe(true);
  });

  it("toggle a tag in and out keeping the order of choice", () => {
    expect(toggleTag(["Gameplay"], "Vehicles")).toEqual(["Gameplay", "Vehicles"]);
    expect(toggleTag(["Gameplay", "Vehicles"], "Gameplay")).toEqual(["Vehicles"]);
  });

  it("extracts a Nexus mod id from a pasted URL or #id without breaking numeric searches", () => {
    expect(parseCatalogModInput("https://www.nexusmods.com/cyberpunk2077/mods/107?tab=description")).toBe(107);
    expect(parseCatalogModInput(" #4198 ")).toBe(4198);
    expect(parseCatalogModInput("id:2380")).toBe(2380);
    expect(parseCatalogModInput("2077")).toBeNull();
    expect(parseCatalogModInput("Porsche 911")).toBeNull();
  });

  it("picks creation date for new/popular sorts and update date for updated sort", () => {
    const sample = {
      createdAt: "2026-11-10T00:00:00Z",
      updatedAt: "2026-12-01T00:00:00Z",
    };
    expect(modDisplayDate(sample, "endorsements")).toEqual({ iso: "2026-11-10T00:00:00Z", label: "Опубликован" });
    expect(modDisplayDate(sample, "created")).toEqual({ iso: "2026-11-10T00:00:00Z", label: "Опубликован" });
    expect(modDisplayDate(sample, "updated")).toEqual({ iso: "2026-12-01T00:00:00Z", label: "Обновлён" });
    expect(modDisplayDate({ createdAt: "", updatedAt: "2026-12-01T00:00:00Z" }, "endorsements")).toEqual({
      iso: "2026-12-01T00:00:00Z",
      label: "Обновлён",
    });
  });

  it("defaults launcher language to ru when document is unavailable", () => {
    expect(launcherLanguage()).toBe("ru");
  });
});

describe("updateDownloads", () => {
  const row = (modId: number, status: ModUpdateRow["status"], canUpdate = true): ModUpdateRow => ({
    folder: `Mod ${modId}`,
    game: "cyberpunk2077",
    modId,
    version: "1.0",
    personal: true,
    managed: false,
    canUpdate,
    status,
    pageUrl: "",
    needs: [],
  });
  const file = (fileId: number) => ({ fileId, name: "", fileName: "", size: null });
  const rows = [
    row(1, { kind: "update", file: file(11), version: "2.0" }),
    row(2, { kind: "update", file: null, version: "2.0" }),
    row(3, { kind: "update", file: file(33), version: "2.0" }, false),
    row(4, { kind: "upToDate" }),
  ];

  it("opens every update the player may take as a download page that installs over the old version", () => {
    expect(updateDownloads(rows, false)).toEqual({
      direct: [],
      popup: [
        { game: "cyberpunk2077", modId: 1, fileId: 11, title: "Mod 1", install: true },
        { game: "cyberpunk2077", modId: 2, fileId: null, title: "Mod 2", install: true },
      ],
    });
  });

  it("downloads known files directly for Premium and leaves only the unknown ones to the site", () => {
    expect(updateDownloads(rows, true)).toEqual({
      direct: [{ game: "cyberpunk2077", modId: 1, fileId: 11, title: "Mod 1", install: true }],
      popup: [{ game: "cyberpunk2077", modId: 2, fileId: null, title: "Mod 2", install: true }],
    });
  });
});
