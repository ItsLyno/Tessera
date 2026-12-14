import type { GroupKind, PluginKind, Setup, SetupAnswers, SetupInfo, SetupPage, SetupPreset, SetupQuestion } from "../../api";

export type WizardMode = "full" | "pending";

export function wizardMode(info: SetupInfo | null, installedVersion: string | null): WizardMode | null {
  if (!info) return null;
  if (installedVersion === null) return "full";
  return info.pending.length > 0 ? "pending" : null;
}

export function questions(setup: Setup): SetupQuestion[] {
  return setup.pages.flatMap((p) => p.items.flatMap((i) => (i.kind === "question" ? [i] : [])));
}

function defaults(q: SetupQuestion): string[] {
  const picked = q.choices.filter((c) => c.default).map((c) => c.id);
  if (q.pick === "many") return picked;
  return picked.length > 0 ? picked.slice(0, 1) : q.choices.slice(0, 1).map((c) => c.id);
}

export function resolve(setup: Setup, given: SetupAnswers): SetupAnswers {
  const out: SetupAnswers = {};
  for (const q of questions(setup)) {
    const known = (given[q.id] ?? []).filter((id) => q.choices.some((c) => c.id === id));
    const answered = q.id in given && (q.pick === "many" || known.length === 1);
    out[q.id] = answered ? known : defaults(q);
  }
  return out;
}

export function pick(setup: Setup, answers: SetupAnswers, questionId: string, choiceId: string): SetupAnswers {
  const q = questions(setup).find((q) => q.id === questionId);
  if (!q) return answers;
  const current = answers[questionId] ?? [];
  if (q.pick === "one") return { ...answers, [questionId]: [choiceId] };
  const next = current.includes(choiceId) ? current.filter((c) => c !== choiceId) : [...current, choiceId];
  return { ...answers, [questionId]: next };
}

export function chosenMods(setup: Setup, answers: SetupAnswers): Set<string> {
  const mods = new Set<string>();
  for (const q of questions(setup)) {
    for (const c of q.choices) if (answers[q.id]?.includes(c.id)) c.mods.forEach((m) => mods.add(m));
  }
  return mods;
}

const same = (a: string[], b: string[]) => a.length === b.length && a.every((x) => b.includes(x));

export function presetOf(setup: Setup, answers: SetupAnswers): string | null {
  const match = setup.presets?.find((p) => Object.entries(p.answers).every(([q, picked]) => same(picked, answers[q] ?? [])));
  return match?.name ?? null;
}

export function applyPreset(setup: Setup, answers: SetupAnswers, preset: SetupPreset): SetupAnswers {
  return resolve(setup, { ...answers, ...preset.answers });
}

export function pagesFor(setup: Setup, pending: string[]): SetupPage[] {
  if (pending.length === 0) return setup.pages;
  const asked = new Set(pending);
  return setup.pages
    .map((page) => ({ ...page, items: page.items.filter((i) => asked.has(i.kind === "question" ? i.id : i.modId)) }))
    .filter((page) => page.items.length > 0);
}

export function downloadSize(rows: { id: string; size: number; installed: boolean }[], mods: Set<string>): number {
  return rows.filter((r) => mods.has(r.id) && !r.installed).reduce((sum, r) => sum + r.size, 0);
}

/** A click on a FOMOD option: the group's picks after it, null where the click changes nothing. */
export function fomodClick(group: GroupKind, kind: PluginKind, current: number[], plugin: number): number[] | null {
  if (kind === "required" || kind === "notUsable" || group === "all") return null;
  const has = current.includes(plugin);
  switch (group) {
    case "exactlyOne":
      return [plugin];
    case "atMostOne":
      return has ? [] : [plugin];
    default:
      return has ? current.filter((p) => p !== plugin) : [...current, plugin];
  }
}

export function draftProblems(setup: Setup): string[] {
  const problems: string[] = [];
  setup.pages.forEach((p, i) => {
    if (!p.title.trim()) problems.push(`У страницы ${i + 1} нет названия`);
  });
  for (const q of questions(setup)) {
    if (q.choices.length === 0) problems.push(`В вопросе «${q.title}» нет вариантов`);
    else if (q.pick === "one" && q.choices.length < 2) problems.push(`В вопросе «${q.title}» нужно хотя бы два варианта`);
  }
  for (const preset of setup.presets ?? []) {
    for (const [id, picked] of Object.entries(preset.answers)) {
      const q = questions(setup).find((q) => q.id === id);
      if (q?.pick === "one" && picked.length !== 1) problems.push(`Набор «${preset.name}»: в вопросе «${q.title}» выберите один вариант`);
    }
  }
  return problems;
}

/** Mod id → "question: choice" where it is used. */
export function modUsage(setup: Setup): Map<string, string[]> {
  const usage = new Map<string, string[]>();
  for (const q of questions(setup)) {
    for (const c of q.choices) {
      for (const m of c.mods) usage.set(m, [...(usage.get(m) ?? []), `${q.title}: ${c.title}`]);
    }
  }
  return usage;
}

export function nexusOf(url: string | null): { game: string; modId: number } | null {
  const m = url?.match(/nexusmods\.com\/([^/]+)\/mods\/(\d+)/);
  return m ? { game: m[1], modId: Number(m[2]) } : null;
}
