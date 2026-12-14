import type { InstallWizard, WizardInfo, WizardItem, WizardPage } from "../../api";

export type WizardMode = "full" | "pending";

export function wizardMode(info: WizardInfo | null, installedVersion: string | null): WizardMode | null {
  if (!info) return null;
  if (installedVersion === null) return "full";
  return info.pending.length > 0 ? "pending" : null;
}

export function itemMods(item: WizardItem): string[] {
  return item.kind === "mod" ? [item.id] : item.mods;
}

export function wizardMods(wizard: InstallWizard): string[] {
  return wizard.pages.flatMap((p) => p.items.flatMap(itemMods));
}

export function pagesFor(wizard: InstallWizard, pending: string[]): WizardPage[] {
  if (pending.length === 0) return wizard.pages;
  const asked = new Set(pending);
  return wizard.pages
    .map((page) => ({ ...page, items: page.items.filter((item) => itemMods(item).some((id) => asked.has(id))) }))
    .filter((page) => page.items.length > 0);
}

function groupOf(wizard: InstallWizard, id: string) {
  for (const page of wizard.pages) {
    for (const item of page.items) {
      if (item.kind === "group" && item.mods.includes(id)) return item;
    }
  }
  return null;
}

export function toggle(wizard: InstallWizard, requires: (id: string) => string[], picks: Set<string>, id: string, on: boolean): Set<string> {
  const asked = new Set(wizardMods(wizard));
  const next = new Set(picks);
  const remove = (mod: string) => {
    if (!next.delete(mod)) return;
    for (const other of [...next]) if (requires(other).includes(mod)) remove(other);
  };
  const add = (mod: string) => {
    if (!asked.has(mod) || next.has(mod)) return;
    const group = groupOf(wizard, mod);
    if (group && group.pick !== "any") for (const sibling of group.mods) if (sibling !== mod) remove(sibling);
    next.add(mod);
    for (const dep of requires(mod)) add(dep);
  };
  if (on) add(id);
  else if (groupOf(wizard, id)?.pick !== "one") remove(id);
  return next;
}

export function pageProblem(page: WizardPage, picks: Set<string>): string | null {
  for (const item of page.items) {
    if (item.kind !== "group") continue;
    const count = item.mods.filter((id) => picks.has(id)).length;
    if (item.pick === "one" && count === 0) return `Выберите вариант в группе «${item.title}»`;
    if (item.pick !== "any" && count > 1) return `В группе «${item.title}» можно выбрать только один вариант`;
  }
  return null;
}

export function presetOf(wizard: InstallWizard, picks: Set<string>): string | null {
  const preset = wizard.presets?.find((p) => p.mods.length === picks.size && p.mods.every((id) => picks.has(id)));
  return preset?.name ?? null;
}

export function downloadSize(rows: { id: string; size: number; installed: boolean }[], picks: Set<string>): number {
  return rows.filter((r) => picks.has(r.id) && !r.installed).reduce((sum, r) => sum + r.size, 0);
}

function groups(wizard: InstallWizard) {
  return wizard.pages.flatMap((p) => p.items.flatMap((i) => (i.kind === "group" ? [i] : [])));
}

function groupProblem(wizard: InstallWizard, picks: Set<string>): string | null {
  for (const g of groups(wizard)) {
    const count = g.mods.filter((id) => picks.has(id)).length;
    if (g.pick === "one" && count !== 1) return `в группе «${g.title}» выберите один вариант`;
    if (g.pick === "atMostOne" && count > 1) return `в группе «${g.title}» можно выбрать только один вариант`;
  }
  return null;
}

export function draftProblems(wizard: InstallWizard): string[] {
  const problems = wizard.pages.flatMap((p, i) => (p.title.trim() ? [] : [`У страницы ${i + 1} нет названия`]));
  for (const g of groups(wizard)) {
    if (g.mods.length < (g.pick === "any" ? 1 : 2)) problems.push(`В группе «${g.title}» не из чего выбирать`);
  }
  for (const preset of wizard.presets ?? []) {
    const problem = groupProblem(wizard, new Set(preset.mods));
    if (problem) problems.push(`Пресет «${preset.name}»: ${problem}`);
  }
  return problems;
}

export function unassigned(wizard: InstallWizard, optional: string[]): string[] {
  const asked = new Set(wizardMods(wizard));
  return optional.filter((id) => !asked.has(id));
}

export function fomodOffPages(wizard: InstallWizard): string[] {
  const onPages = new Set(wizardMods(wizard));
  return (wizard.fomod ?? []).filter((id) => !onPages.has(id));
}

export function normalize(wizard: InstallWizard, picks: Set<string>): Set<string> {
  const next = new Set(picks);
  for (const g of groups(wizard).filter((g) => g.pick !== "any")) {
    for (const extra of g.mods.filter((id) => next.has(id)).slice(1)) next.delete(extra);
  }
  return next;
}
