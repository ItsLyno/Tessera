import { isBuildMod, rowKey, type BuildMod, type BuildModIndex, type ModGroup, type UserGroup, type UserMod } from "./modsModel";

export type ModsView = "overview" | "order";

export const CORE_KEY = "__core__";
export const OVERVIEW_SECTION_HEIGHT = 44;
export const OVERVIEW_ROW_HEIGHT = 64;

export interface OverviewSection {
  key: string;
  area: string | null;
  title: string;
  color: string | null;
  count: number;
  enabled: number;
}

export type OverviewRow =
  | (OverviewSection & { kind: "section"; groupKey: string; open: boolean; top: number; height: number })
  | { kind: "mod"; key: string; groupKey: string; color: string | null; mod: BuildMod | UserMod; top: number; height: number };

export type OverviewSectionRow = Extract<OverviewRow, { kind: "section" }>;

export interface Overview {
  items: OverviewRow[];
  sections: OverviewSection[];
  totalHeight: number;
  selectableKeys: string[];
  groupTops: Map<string, number>;
}

export function initialView(saved: string | null, ctx: { isBuild: boolean; author: boolean }): ModsView {
  if (saved === "overview" || saved === "order") return saved;
  return ctx.isBuild && !ctx.author ? "overview" : "order";
}

export function sectionTitle(separator: string): { area: string | null; name: string } {
  const title = separator.replace(/^\d+\s*-\s*/, "");
  const cut = title.indexOf(" - ");
  return cut > 0 ? { area: title.slice(0, cut).trim(), name: title.slice(cut + 3).trim() } : { area: null, name: title };
}

const isOn = (m: BuildMod | UserMod) => (isBuildMod(m) ? m.installed && m.enabled && !m.removed : m.enabled);

export function buildOverview(input: {
  groups: ModGroup[];
  userGroups: UserGroup[];
  collapsed: Set<string>;
  expandAll: boolean;
  isBuild: boolean;
  ownKey: string;
}): Overview {
  const own: UserMod[] = [];
  const core: BuildMod[] = [];
  const categories: { section: Omit<OverviewSection, "count" | "enabled">; mods: BuildMod[] }[] = [];
  for (const g of input.groups) {
    const mods: BuildMod[] = [];
    for (const m of g.mods) {
      if (!isBuildMod(m)) own.push(m);
      else if (m.optional) mods.push(m);
      else core.push(m);
    }
    const { area, name } = sectionTitle(g.title ?? "Без категории");
    categories.push({ section: { key: g.title ?? "", area, title: name, color: g.color }, mods });
  }

  const overview: Overview = { items: [], sections: [], totalHeight: 0, selectableKeys: [], groupTops: new Map() };
  const add = (section: Omit<OverviewSection, "count" | "enabled">, mods: (BuildMod | UserMod)[]) => {
    if (mods.length === 0) return;
    const { key, color } = section;
    const full = { ...section, count: mods.length, enabled: mods.filter(isOn).length };
    const open = input.expandAll || !input.collapsed.has(key);
    overview.sections.push(full);
    overview.groupTops.set(key, overview.totalHeight);
    overview.items.push({ ...full, kind: "section", groupKey: key, open, top: overview.totalHeight, height: OVERVIEW_SECTION_HEIGHT });
    overview.totalHeight += OVERVIEW_SECTION_HEIGHT;
    if (!open) return;
    for (const mod of mods) {
      overview.selectableKeys.push(mod.name);
      overview.items.push({ kind: "mod", key: mod.name, groupKey: key, color, mod, top: overview.totalHeight, height: OVERVIEW_ROW_HEIGHT });
      overview.totalHeight += OVERVIEW_ROW_HEIGHT;
    }
  };

  const [loose, ...separated] = input.userGroups;
  add({ key: input.ownKey, area: null, title: input.isBuild ? "Мои моды" : "Моды", color: null }, [...own, ...(loose?.mods ?? [])]);
  for (const g of separated) {
    if (g.sep) add({ key: rowKey(g.sep), area: null, title: g.sep.title, color: g.sep.color }, g.mods);
  }
  add({ key: CORE_KEY, area: null, title: "Основа сборки", color: null }, core);
  for (const c of categories) add(c.section, c.mods);
  return overview;
}

export function overviewSectionAt(items: readonly OverviewRow[], scrollTop: number): { groupKey: string | null; sticky: OverviewSectionRow | null } {
  let current: OverviewSectionRow | null = null;
  for (const item of items) {
    if (item.top > scrollTop) break;
    if (item.kind === "section") current = item;
  }
  return { groupKey: current?.key ?? null, sticky: current && scrollTop > current.top ? current : null };
}

export type AttentionItem =
  | { kind: "dependencies"; mods: BuildMod[]; enable: BuildMod[] }
  | { kind: "damaged"; mods: BuildMod[] }
  | { kind: "updates"; count: number };

export function attentionItems(index: BuildModIndex, ctx: { author: boolean; updates: number }): AttentionItem[] {
  const items: AttentionItem[] = [];
  const active = index.all.filter((m) => m.installed && m.enabled && !m.removed);
  const broken = active.filter((m) => index.missingDependency.has(m.id));
  if (broken.length > 0) items.push({ kind: "dependencies", mods: broken, enable: dependenciesToEnable(broken, index, ctx.author) });
  const damaged = ctx.author ? [] : index.all.filter((m) => m.damaged && !m.removed);
  if (damaged.length > 0) items.push({ kind: "damaged", mods: damaged });
  if (ctx.updates > 0) items.push({ kind: "updates", count: ctx.updates });
  return items;
}

function dependenciesToEnable(broken: BuildMod[], index: BuildModIndex, author: boolean): BuildMod[] {
  const enable = new Set<BuildMod>();
  const collect = (m: BuildMod, chain: Set<BuildMod>): boolean => {
    for (const id of m.requires) {
      const dep = index.byId.get(id);
      if (!dep || dep.removed) return false;
      if ((dep.installed && dep.enabled) || enable.has(dep) || chain.has(dep)) continue;
      if (author ? !dep.installed : !dep.optional) return false;
      chain.add(dep);
      if (!collect(dep, chain)) return false;
      chain.delete(dep);
      chain.add(dep);
    }
    return true;
  };
  for (const m of broken) {
    const chain = new Set<BuildMod>();
    if (collect(m, chain)) for (const dep of chain) enable.add(dep);
  }
  return [...enable];
}

export interface RowStatus {
  label: string;
  tone: "warning" | "success" | "secondary" | "outline";
  title?: string;
}

export function overviewStatus(
  m: BuildMod,
  ctx: { missingDependency: boolean; installedVersion: string | null },
): RowStatus | null {
  if (m.removed) return { label: "Удалён вами", tone: "outline", title: "Обновления сборки его не вернут. Вернуть можно в меню мода" };
  if (ctx.missingDependency) return { label: "Нет зависимости", tone: "warning", title: "Обязательный мод выключен или отсутствует" };
  if (m.damaged) return { label: "Повреждён", tone: "warning", title: "Проверка нашла изменённые или удалённые файлы" };
  if (!m.installed && ctx.installedVersion) {
    return m.enabled || !m.optional
      ? { label: "Придёт с обновлением", tone: "secondary", title: "Установится со следующим обновлением сборки" }
      : { label: "Не скачан", tone: "outline", title: "Включите, чтобы загрузить" };
  }
  if (m.outdated) return { label: "Обновится", tone: "secondary", title: "Обновится со следующим обновлением сборки" };
  if (m.recent) return { label: m.recent === "added" ? "Новый" : "Обновлён", tone: "success" };
  return null;
}
