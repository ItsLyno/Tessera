import type {
  CatalogFile,
  CatalogMod,
  CatalogPage,
  CatalogPeriod,
  CatalogSort,
  DownloadItem,
  FileDownload,
  ModRow,
  ModUpdateRow,
  NexusJob,
  NexusUser,
  UpdatesView,
  UserRow,
  WebDownloadItem,
} from "./api";
import { isJobActive } from "./store";

export type DownloadWay = "direct" | "popup" | "page";

export function downloadWay(account: NexusUser | null): DownloadWay {
  if (account?.premium) return "direct";
  return account ? "popup" : "page";
}

export function updateDownloads(rows: ModUpdateRow[], premium: boolean): { direct: FileDownload[]; popup: WebDownloadItem[] } {
  const direct: FileDownload[] = [];
  const popup: WebDownloadItem[] = [];
  for (const r of rows) {
    if (r.status.kind !== "update" || !r.canUpdate) continue;
    const fileId = r.status.file?.fileId ?? null;
    const item = { game: r.game, modId: r.modId, title: r.folder, install: true };
    if (premium && fileId !== null) direct.push({ ...item, fileId });
    else popup.push({ ...item, fileId });
  }
  return { direct, popup };
}

export function fileDownloadUrl(game: string, modId: number, fileId: number): string {
  return `https://www.nexusmods.com/${game}/mods/${modId}?tab=files&file_id=${fileId}&nmm=1`;
}

export function fileSize(file: CatalogFile): number | null {
  return file.size_in_bytes ?? (file.size_kb === null ? null : file.size_kb * 1024);
}

export function primaryFile(files: CatalogFile[]): CatalogFile | null {
  if (files.length === 1) return files[0];
  const mains = files.filter((f) => f.category_name === "MAIN");
  return mains.length === 1 ? mains[0] : null;
}

export function nexusModRef(url: string | null): { game: string; modId: number } | null {
  if (!url) return null;
  const m = /nexusmods\.com\/([^/]+)\/mods\/(\d+)/i.exec(url);
  if (!m) return null;
  const modId = Number(m[2]);
  return Number.isSafeInteger(modId) && modId > 0 ? { game: m[1], modId } : null;
}

export function nexusModIdFromUrl(url: string | null): number | null {
  return nexusModRef(url)?.modId ?? null;
}

export type InstalledState = "build" | "installed" | "disabled";

export function buildInstalledIndex(
  buildMods: ModRow[] | null,
  userMods: UserRow[] | null,
  updates: UpdatesView | null,
): Map<number, InstalledState> {
  const map = new Map<number, InstalledState>();
  for (const row of buildMods ?? []) {
    if (row.kind !== "mod" || !row.installed) continue;
    const id = nexusModIdFromUrl(row.nexusUrl);
    if (id === null) continue;
    if (row.enabled) map.set(id, "build");
    else if (!map.has(id)) map.set(id, "disabled");
  }
  for (const row of userMods ?? []) {
    if (row.kind !== "mod") continue;
    const id = nexusModIdFromUrl(row.nexusUrl);
    if (id === null) continue;
    const prev = map.get(id);
    if (prev === "build") continue;
    if (row.enabled) map.set(id, "installed");
    else if (!prev) map.set(id, "disabled");
  }
  for (const row of updates?.mods ?? []) {
    if (map.has(row.modId)) continue;
    map.set(row.modId, row.managed ? "build" : "installed");
  }
  return map;
}

export function installedModState(
  modId: number,
  buildMods: ModRow[] | null,
  userMods: UserRow[] | null,
  updates: UpdatesView | null,
): InstalledState | null {
  let disabled = false;
  for (const row of buildMods ?? []) {
    if (row.kind !== "mod" || !row.installed || nexusModIdFromUrl(row.nexusUrl) !== modId) continue;
    if (row.enabled) return "build";
    disabled = true;
  }
  for (const row of userMods ?? []) {
    if (row.kind !== "mod" || nexusModIdFromUrl(row.nexusUrl) !== modId) continue;
    if (row.enabled) return "installed";
    disabled = true;
  }
  if (disabled) return "disabled";
  for (const row of updates?.mods ?? []) {
    if (row.modId !== modId) continue;
    return row.managed ? "build" : "installed";
  }
  return null;
}

export function findDownloadedFile(downloads: DownloadItem[] | null, modId: number, fileId?: number): DownloadItem | null {
  if (!downloads) return null;
  if (fileId !== undefined) {
    return downloads.find((d) => d.modId === modId && d.fileId === fileId) ?? null;
  }
  return downloads.find((d) => d.modId === modId && !d.installed) ?? downloads.find((d) => d.modId === modId) ?? null;
}

export function findActiveJob(jobs: NexusJob[], modId: number, fileId?: number): NexusJob | null {
  return (
    jobs.find((j) => isJobActive(j) && j.modId === modId && (fileId === undefined || j.fileId === fileId)) ?? null
  );
}

export function compactCount(n: number): string {
  const [value, unit] = n >= 1_000_000 ? [n / 1_000_000, " млн"] : n >= 1_000 ? [n / 1_000, " тыс."] : [n, ""];
  const digits = value < 10 && unit ? 1 : 0;
  return `${Number(value.toFixed(digits)).toString().replace(".", ",")}${unit}`;
}

export interface CatalogFilters {
  category: string | null;
  author: string | null;
  tags: string[];
  period: CatalogPeriod | null;
  hideAi: boolean;
  hideTranslations: boolean;
  hideInstalled: boolean;
  adult: boolean;
}

export const NO_FILTERS: CatalogFilters = {
  category: null,
  author: null,
  tags: [],
  period: null,
  hideAi: false,
  hideTranslations: false,
  hideInstalled: false,
  adult: false,
};

export function filtersActive(f: CatalogFilters): boolean {
  return (
    f.category !== null ||
    f.author !== null ||
    f.tags.length > 0 ||
    f.period !== null ||
    f.hideAi ||
    f.hideTranslations ||
    f.hideInstalled ||
    f.adult
  );
}

export function parseCatalogModInput(raw: string): number | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const fromUrl = nexusModIdFromUrl(trimmed);
  if (fromUrl !== null) return fromUrl;
  const match = /^(?:#|id:)(\d+)$/i.exec(trimmed);
  if (!match) return null;
  const id = Number(match[1]);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

export function modDisplayDate(mod: Pick<CatalogMod, "createdAt" | "updatedAt">, sort: CatalogSort): { iso: string; label: string } {
  if (sort === "updated" || !mod.createdAt) {
    return { iso: mod.updatedAt, label: "Обновлён" };
  }
  return { iso: mod.createdAt, label: "Опубликован" };
}

export function launcherLanguage(): string {
  if (typeof document === "undefined") return "ru";
  const lang = document.documentElement.lang.trim();
  return lang || "ru";
}

export function toggleTag(tags: string[], tag: string): string[] {
  return tags.includes(tag) ? tags.filter((t) => t !== tag) : [...tags, tag];
}

export type CatalogPresetId = "week" | "month" | "newest" | "updated" | "allTime";

export interface CatalogPreset {
  id: CatalogPresetId;
  label: string;
  sort: CatalogSort;
  period: CatalogPeriod | null;
}

export const CATALOG_PRESETS: readonly CatalogPreset[] = [
  { id: "week", label: "За неделю", sort: "endorsements", period: "week" },
  { id: "month", label: "За месяц", sort: "endorsements", period: "month" },
  { id: "newest", label: "Свежие", sort: "created", period: null },
  { id: "updated", label: "Обновлённые", sort: "updated", period: null },
  { id: "allTime", label: "За всё время", sort: "endorsements", period: null },
];

export const DEFAULT_PRESET: CatalogPresetId = "month";

export function presetById(id: CatalogPresetId): CatalogPreset {
  return CATALOG_PRESETS.find((p) => p.id === id) ?? CATALOG_PRESETS[0];
}

export function activePreset(sort: CatalogSort, period: CatalogPeriod | null): CatalogPresetId | null {
  return CATALOG_PRESETS.find((p) => p.sort === sort && p.period === period)?.id ?? null;
}

export interface CatalogFeed {
  game: string;
  total: number;
  mods: CatalogMod[];
  nextOffset: number;
  hasMore: boolean;
}

export function mergeCatalogPage(prev: CatalogFeed | null, next: CatalogPage, offset: number): CatalogFeed {
  const base = offset > 0 && prev ? prev.mods : [];
  const seen = new Set(base.map((m) => m.modId));
  const mods = [...base];
  for (const mod of next.mods) {
    if (seen.has(mod.modId)) continue;
    seen.add(mod.modId);
    mods.push(mod);
  }
  const nextOffset = (offset > 0 && prev ? offset : 0) + next.mods.length;
  return {
    game: next.game,
    total: next.total,
    mods,
    nextOffset,
    hasMore: next.mods.length > 0 && nextOffset < next.total,
  };
}

export async function loadCatalogBatch(params: {
  fetchPage: (offset: number) => Promise<CatalogPage>;
  prev: CatalogFeed | null;
  offset: number;
  isVisible: (mod: CatalogMod) => boolean;
  minVisible: number;
  maxPages: number;
  isStale?: () => boolean;
}): Promise<CatalogFeed | null> {
  let feed = params.offset > 0 ? params.prev : null;
  let offset = params.offset;
  let addedVisible = 0;
  let pages = 0;

  while (pages < params.maxPages) {
    const page = await params.fetchPage(offset);
    if (params.isStale?.()) return null;

    const existing = new Set((feed?.mods ?? []).map((m) => m.modId));
    for (const mod of page.mods) {
      if (existing.has(mod.modId)) continue;
      existing.add(mod.modId);
      if (params.isVisible(mod)) addedVisible += 1;
    }

    feed = mergeCatalogPage(feed, page, offset);
    offset = feed.nextOffset;
    pages += 1;

    if (!feed.hasMore || addedVisible >= params.minVisible) break;
  }

  return feed;
}
