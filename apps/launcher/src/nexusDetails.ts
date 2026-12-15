import { api, type CatalogDetails } from "./api";

const MAX_DETAILS_CACHE = 50;
const cache = new Map<string, CatalogDetails>();

export function setBounded<K, V>(map: Map<K, V>, key: K, value: V, limit: number) {
  if (map.has(key)) map.delete(key);
  else if (map.size >= limit) {
    const oldest = map.keys().next().value;
    if (oldest !== undefined) map.delete(oldest);
  }
  map.set(key, value);
}

export function cachedNexusDetails(game: string, modId: number): CatalogDetails | null {
  return cache.get(`${game}:${modId}`) ?? null;
}

export async function loadNexusDetails(game: string, modId: number, fresh = false): Promise<CatalogDetails> {
  const cached = fresh ? null : cachedNexusDetails(game, modId);
  if (cached) return cached;
  const next = await api.nexusCatalogMod(modId);
  setBounded(cache, `${game}:${modId}`, next, MAX_DETAILS_CACHE);
  return next;
}
