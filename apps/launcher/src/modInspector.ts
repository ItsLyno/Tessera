import { formatBytes } from "./format";
import type { BuildMod, BuildModIndex, UserMod } from "./modsModel";

export type Tone = "ok" | "warn" | "muted";
export interface Fact {
  label: string;
  value: string;
  tone?: Tone;
}
export interface ModView {
  title: string;
  author: string | null;
  description: string | null;
  nexusUrl: string | null;
  facts: Fact[];
  requires: { title: string; ok: boolean }[];
  requiredBy: string[];
}
type Update = { version: string | null };

const fact = (label: string, value: string, tone?: Tone): Fact => (tone ? { label, value, tone } : { label, value });

function nexusFact(update: Update | undefined): Fact[] {
  return update ? [fact("На Nexus", update.version ?? "новая версия", "ok")] : [];
}

function priorityFact(priority: number | undefined): Fact[] {
  return priority === undefined ? [] : [fact("Порядок", String(priority))];
}

function buildModState(m: BuildMod): Fact {
  if (m.removed) return fact("Состояние", "Удалён вами: обновления его не вернут", "warn");
  if (!m.installed) return fact("Состояние", "Установится со следующим обновлением сборки", "muted");
  if (m.damaged) return fact("Состояние", "Файлы изменены: восстановится при обновлении", "warn");
  return m.enabled ? fact("Состояние", "Включён") : fact("Состояние", "Выключен", "muted");
}

export function buildModView(
  m: BuildMod,
  ctx: { index: BuildModIndex; priority?: number; update?: Update; lastTo: string | null },
): ModView {
  const facts = [
    fact("Версия", m.version ?? "не указана"),
    ...nexusFact(ctx.update),
    ...(m.outdated && !ctx.update ? [fact("Обновление", "Придёт с обновлением сборки", "ok")] : []),
    fact("Источник", m.optional ? "Сборка, по выбору" : "Сборка, основа"),
    buildModState(m),
    ...priorityFact(ctx.priority),
    ...(m.size > 0 ? [fact("Размер", formatBytes(m.size))] : []),
    ...(m.recent && ctx.lastTo ? [fact("В сборке", `${m.recent === "added" ? "Добавлен" : "Обновлён"} в ${ctx.lastTo}`)] : []),
  ];
  const requires = m.requires.map((id) => {
    const dep = ctx.index.byId.get(id);
    return { title: dep?.title ?? dep?.name ?? id, ok: !!dep && dep.installed && dep.enabled && !dep.removed };
  });
  const requiredBy = (ctx.index.requiredBy.get(m.id) ?? []).map((d) => d.title ?? d.name);
  return { title: m.title ?? m.name, author: m.author, description: m.description, nexusUrl: m.nexusUrl, facts, requires, requiredBy };
}

export function userModView(r: UserMod, ctx: { priority?: number; update?: Update }): ModView {
  const facts = [
    fact("Версия", r.version ?? "не указана"),
    ...nexusFact(ctx.update),
    fact("Источник", r.buildId ? "Ваша версия мода сборки" : "Ваш мод"),
    r.enabled ? fact("Состояние", "Включён") : fact("Состояние", "Выключен", "muted"),
    ...priorityFact(ctx.priority),
  ];
  return { title: r.name, author: null, description: null, nexusUrl: r.nexusUrl, facts, requires: [], requiredBy: [] };
}
