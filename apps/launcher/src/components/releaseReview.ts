import type { BuiltRelease, Damaged, Files, Pending } from "../api";

export type ModListGroupVariant = "success" | "error" | "info" | "warning" | "secondary";

export interface ModListGroup {
  id: "added" | "removed" | "renamed" | "toggled" | "separators" | "metadata";
  label: string;
  hint?: string;
  variant: ModListGroupVariant;
  items: string[];
}

export function buildModListGroups(p: Pending): ModListGroup[] {
  const groups: ModListGroup[] = [];
  if (p.added.length > 0) {
    groups.push({ id: "added", label: "Новые", variant: "success", items: p.added });
  }
  if (p.removed.length > 0) {
    groups.push({ id: "removed", label: "Удалены", variant: "error", items: p.removed });
  }
  if (p.renamed.length > 0) {
    groups.push({
      id: "renamed",
      label: "Переименованы",
      variant: "info",
      items: p.renamed.map(([from, to]) => `${from} → ${to}`),
    });
  }
  if (p.toggled.length > 0) {
    groups.push({ id: "toggled", label: "Включены или выключены", variant: "warning", items: p.toggled });
  }
  if (p.separators.length > 0) {
    groups.push({
      id: "separators",
      label: "Разделители",
      hint: "Новые, переименованы или изменён цвет",
      variant: "secondary",
      items: p.separators,
    });
  }
  if (p.metadata.length > 0) {
    groups.push({ id: "metadata", label: "Метаданные и зависимости", variant: "secondary", items: p.metadata });
  }
  return groups;
}

export type RepackedItem = BuiltRelease["repacked"][number];
export type RepackedKind = "settings" | "changed" | "new";
export type RepackedFilter = "all" | RepackedKind;

const KIND_ORDER: Record<RepackedKind, number> = { settings: 0, changed: 1, new: 2 };

export function classifyRepacked(item: RepackedItem): RepackedKind {
  if (item.files && item.files.changed.count + item.files.added.count + item.files.missing.count === 0) {
    return "settings";
  }
  return item.changed ? "changed" : "new";
}

export function sortRepacked(items: RepackedItem[]): RepackedItem[] {
  return [...items].sort((a, b) => KIND_ORDER[classifyRepacked(a)] - KIND_ORDER[classifyRepacked(b)]);
}

export function countRepacked(items: RepackedItem[]): { total: number; settings: number; changed: number; new: number } {
  const counts = { total: items.length, settings: 0, changed: 0, new: 0 };
  for (const item of items) {
    counts[classifyRepacked(item)] += 1;
  }
  return counts;
}

function matchesQuery(item: RepackedItem, query: string): boolean {
  const displayName = item.name === "base" ? "Mod Organizer 2 и профиль" : item.name;
  if (displayName.toLowerCase().includes(query) || item.name.toLowerCase().includes(query)) return true;
  if (!item.files) return false;
  const samples = [
    ...item.files.changed.sample,
    ...item.files.added.sample,
    ...item.files.missing.sample,
    ...item.files.settings.sample,
  ];
  return samples.some((path) => path.toLowerCase().includes(query));
}

export function filterRepacked(items: RepackedItem[], filter: RepackedFilter, rawQuery: string): RepackedItem[] {
  const query = rawQuery.trim().toLowerCase();
  return items.filter(
    (item) => (filter === "all" || classifyRepacked(item) === filter) && (!query || matchesQuery(item, query)),
  );
}

export type FileGroupKind = "changed" | "added" | "missing" | "settings";

export interface FileEntry {
  name: string;
  path: string;
}

export interface FileGroup {
  kind: FileGroupKind;
  label: string;
  count: number;
  files: FileEntry[];
  more: number;
}

export interface FileSummaryToken {
  kind: FileGroupKind;
  text: string;
}

function toFileGroup(kind: FileGroupKind, label: string, files: Files): FileGroup | null {
  if (files.count === 0) return null;
  const entries = files.sample.map((path) => ({
    name: path.slice(path.lastIndexOf("/") + 1),
    path,
  }));
  return {
    kind,
    label,
    count: files.count,
    files: entries,
    more: Math.max(0, files.count - entries.length),
  };
}

export function buildFileGroups(files: NonNullable<RepackedItem["files"]>): FileGroup[] {
  return [
    toFileGroup("changed", "Изменены", files.changed),
    toFileGroup("added", "Добавлены", files.added),
    toFileGroup("missing", "Удалены", files.missing),
    toFileGroup("settings", "Настройки уйдут игрокам", files.settings),
  ].filter((g): g is FileGroup => g !== null);
}

export function buildDamagedFileGroups(damaged: Damaged, settings?: Files | null): FileGroup[] {
  const groups: FileGroup[] = [];
  if (damaged.problem.kind === "files") {
    const changed = toFileGroup("changed", "Изменены", damaged.problem.changed);
    const added = toFileGroup("added", "Добавлены", damaged.problem.added);
    const missing = toFileGroup("missing", "Удалены", damaged.problem.missing);
    if (changed) groups.push(changed);
    if (added) groups.push(added);
    if (missing) groups.push(missing);
  }
  if (settings) {
    const settingsGroup = toFileGroup("settings", "Настройки уйдут игрокам", settings);
    if (settingsGroup) groups.push(settingsGroup);
  }
  return groups;
}

export function buildSettingsFileGroups(settings: Files): FileGroup[] {
  const group = toFileGroup("settings", "Настройки уйдут игрокам", settings);
  return group ? [group] : [];
}

export function summarizeFileGroups(groups: FileGroup[]): FileSummaryToken[] {
  return groups.map((g) => {
    switch (g.kind) {
      case "changed":
        return { kind: g.kind, text: `~${g.count}` };
      case "added":
        return { kind: g.kind, text: `+${g.count}` };
      case "missing":
        return { kind: g.kind, text: `−${g.count}` };
      case "settings":
        return { kind: g.kind, text: `настройки: ${g.count}` };
    }
  });
}
