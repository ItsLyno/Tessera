import { useEffect, useSyncExternalStore } from "react";
import { api, type ModCard } from "./api";
import { nexusModRef } from "./catalog";

const BATCH = 40;
const RETRY_AFTER_MS = 30_000;
const SCROLL_SETTLE_MS = 120;
const REST_AFTER_MS = 800;

export function createModCards(fetch: (game: string, modIds: number[]) => Promise<ModCard[]>, now: () => number = Date.now) {
  const cards = new Map<string, ModCard>();
  const pending = new Set<string>();
  const listeners = new Set<() => void>();
  let failedAt: number | null = null;
  let version = 0;

  const resting = () => failedAt !== null && now() - failedAt < RETRY_AFTER_MS;

  const loadBatch = async (game: string, ids: number[]) => {
    const keys = ids.map((id) => `${game}:${id}`);
    for (const k of keys) pending.add(k);
    try {
      const found = await fetch(game, ids);
      for (const card of found) cards.set(`${game}:${card.modId}`, card);
      if (found.length < ids.length) failedAt = now();
      version += 1;
      for (const notify of listeners) notify();
    } catch {
      failedAt = now();
    } finally {
      for (const k of keys) pending.delete(k);
    }
  };

  return {
    get(url: string | null): ModCard | null {
      const ref = nexusModRef(url);
      return ref ? (cards.get(`${ref.game}:${ref.modId}`) ?? null) : null;
    },
    async load(urls: (string | null)[]) {
      const byGame = new Map<string, Set<number>>();
      for (const url of urls) {
        const ref = nexusModRef(url);
        if (ref) byGame.set(ref.game, (byGame.get(ref.game) ?? new Set()).add(ref.modId));
      }
      for (const [game, wanted] of byGame) {
        const ids = [...wanted];
        for (let i = 0; i < ids.length; i += BATCH) {
          if (resting()) return;
          const batch = ids.slice(i, i + BATCH).filter((id) => !cards.has(`${game}:${id}`) && !pending.has(`${game}:${id}`));
          if (batch.length > 0) await loadBatch(game, batch);
        }
      }
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    version: () => version,
  };
}

const shared = createModCards((game, modIds) => api.nexusModCards(game, modIds));

export function useModCards(visible: (string | null)[], all: (string | null)[]): (url: string | null) => ModCard | null {
  useSyncExternalStore(shared.subscribe, shared.version, shared.version);
  const visibleKey = visible.filter((u) => u !== null).join("\n");
  useEffect(() => {
    if (!visibleKey) return;
    const timer = setTimeout(() => void shared.load(visibleKey.split("\n")), shared.version() === 0 ? 0 : SCROLL_SETTLE_MS);
    return () => clearTimeout(timer);
  }, [visibleKey]);
  useEffect(() => {
    if (all.length === 0) return;
    const timer = setTimeout(() => void shared.load(all), REST_AFTER_MS);
    return () => clearTimeout(timer);
  }, [all]);
  return shared.get;
}
