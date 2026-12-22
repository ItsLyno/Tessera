import type { ModRow, UserRow } from "./api";

export type BuildMod = Extract<ModRow, { kind: "mod" }>;
export type UserMod = Extract<UserRow, { kind: "mod" }>;
export type UserSeparator = Extract<UserRow, { kind: "separator" }>;
export type ModGroup = { title: string | null; color: string | null; mods: (BuildMod | UserMod)[] };
export type UserGroup = { sep: UserSeparator | null; mods: UserMod[] };

export const SEPARATOR_HEIGHT = 32;
export const ROW_HEIGHT = 40;
export const HEADER_HEIGHT = 36;
export const EMPTY_HINT_HEIGHT = 52;

export function isBuildMod(m: BuildMod | UserMod): m is BuildMod {
  return "id" in m;
}

export function rowKey(r: UserRow): string {
  return r.kind === "mod" ? r.name : `${r.title}_separator`;
}

export function isBuildModChange(m: BuildMod, installedVersion: string | null): boolean {
  return !!m.recent || m.outdated || m.damaged || (!m.installed && !m.removed && (m.enabled || !m.optional) && !!installedVersion);
}

export function isBuildModOff(m: BuildMod): boolean {
  return !m.enabled || m.removed;
}

export interface BuildModIndex {
  all: BuildMod[];
  byId: Map<string, BuildMod>;
  requiredBy: Map<string, BuildMod[]>;
  missingDependency: Set<string>;
  offCount: number;
  changeCount: number;
}

export function indexBuildMods(rows: ModRow[], installedVersion: string | null): BuildModIndex {
  const all: BuildMod[] = [];
  const byId = new Map<string, BuildMod>();
  let offCount = 0;
  let changeCount = 0;

  for (const row of rows) {
    if (row.kind !== "mod") continue;
    all.push(row);
    byId.set(row.id, row);
    if (isBuildModOff(row)) offCount += 1;
    if (isBuildModChange(row, installedVersion)) changeCount += 1;
  }

  const requiredBy = new Map<string, BuildMod[]>();
  const missingDependency = new Set<string>();

  for (const m of all) {
    const active = m.installed && m.enabled && !m.removed;
    for (const depId of m.requires) {
      if (active && depId !== m.id) {
        const list = requiredBy.get(depId);
        if (list) list.push(m);
        else requiredBy.set(depId, [m]);
      }
      if (m.enabled) {
        const dep = byId.get(depId);
        if (!dep || !dep.installed || !dep.enabled || dep.removed) {
          missingDependency.add(m.id);
        }
      }
    }
  }

  return { all, byId, requiredBy, missingDependency, offCount, changeCount };
}

export function groupMods(
  rows: ModRow[],
  user: UserMod[],
  query: string,
  keep: (m: BuildMod) => boolean,
  keepUser: (m: UserMod) => boolean,
): ModGroup[] {
  const q = query.trim().toLowerCase();
  const matches = (m: BuildMod | UserMod) =>
    (isBuildMod(m) ? keep(m) : keepUser(m)) &&
    (!q || m.name.toLowerCase().includes(q) || (isBuildMod(m) && !!m.title?.toLowerCase().includes(q)));

  const under = new Map<string, UserMod[]>();
  for (const u of user) {
    const key = u.after!;
    const bucket = under.get(key);
    if (bucket) bucket.push(u);
    else under.set(key, [u]);
  }

  const groups: ModGroup[] = [{ title: null, color: null, mods: [] }];
  const add = (m: BuildMod | UserMod) => {
    if (matches(m)) groups[groups.length - 1].mods.push(m);
  };
  const addUnder = (key: string) => {
    const bucket = under.get(key);
    if (!bucket) return;
    for (const u of bucket) add(u);
    under.delete(key);
  };

  addUnder("");
  for (const r of rows) {
    if (r.kind === "separator") {
      groups.push({ title: r.title, color: r.color, mods: [] });
      addUnder(`${r.title}_separator`);
    } else {
      add(r);
      addUnder(r.name);
    }
  }
  for (const key of [...under.keys()]) addUnder(key);
  return groups.filter((g) => g.mods.length > 0);
}

export function computePriority(buildRows: ModRow[], userMods: UserRow[]): Map<string, number> {
  const amongBuild: UserMod[] = [];
  const tailUser: UserMod[] = [];
  for (const r of userMods) {
    if (r.kind !== "mod") continue;
    if (r.after !== null) amongBuild.push(r);
    else tailUser.push(r);
  }
  const allGroups = groupMods(buildRows, amongBuild, "", () => true, () => true);
  const priority = new Map<string, number>();
  let n = 1;
  for (const g of allGroups) {
    for (const m of g.mods) {
      if (!isBuildMod(m) || (m.installed && !m.removed)) {
        priority.set(m.name, n++);
      }
    }
  }
  for (const m of tailUser) {
    priority.set(m.name, n++);
  }
  return priority;
}

export type FlatSeparatorRow =
  | {
      kind: "buildSeparator";
      key: string;
      groupKey: string;
      group: ModGroup;
      open: boolean;
      dropKey?: string;
      top: number;
      height: number;
    }
  | {
      kind: "userSectionSeparator";
      key: string;
      groupKey: string;
      title: string;
      hint?: string;
      count: number;
      open: boolean;
      dropKey: string;
      top: number;
      height: number;
    }
  | {
      kind: "userSeparator";
      key: string;
      groupKey: string;
      sep: UserSeparator;
      count: number;
      open: boolean;
      dropKey: string;
      top: number;
      height: number;
    };

export type FlatRow =
  | FlatSeparatorRow
  | {
      kind: "buildMod";
      key: string;
      groupKey: string | null;
      mod: BuildMod;
      dropKey?: string;
      selectableKey: string;
      top: number;
      height: number;
    }
  | {
      kind: "userMod";
      key: string;
      groupKey: string | null;
      row: UserMod;
      dropKey?: string;
      selectableKey: string;
      top: number;
      height: number;
    }
  | {
      kind: "emptyDropHint";
      key: string;
      groupKey: string;
      dropKey: string;
      top: number;
      height: number;
    }
  | {
      kind: "overwrite";
      key: string;
      groupKey: string | null;
      top: number;
      height: number;
    };

export interface BuildFlatListInput {
  groups: ModGroup[];
  userGroups: UserGroup[];
  userSeps: UserGroup[];
  collapsed: Set<string>;
  query: string;
  author: boolean;
  isBuild: boolean;
  showUser: boolean;
  userOpen: boolean;
  userModsShown: number;
  expand: boolean;
  dropping: boolean;
  dragMove: boolean;
  shownUserCount: number;
  showOverwrite: boolean;
  userSeparatorKey: string;
}

export interface FlatList {
  items: FlatRow[];
  totalHeight: number;
  selectableKeys: string[];
  groupTops: Map<string, number>;
}

export function buildFlatList(input: BuildFlatListInput): FlatList {
  const {
    groups,
    userGroups,
    userSeps,
    collapsed,
    query,
    author,
    isBuild,
    showUser,
    userOpen,
    userModsShown,
    expand,
    dropping,
    dragMove,
    shownUserCount,
    showOverwrite,
    userSeparatorKey,
  } = input;

  const items: FlatRow[] = [];
  const selectableKeys: string[] = [];
  const groupTops = new Map<string, number>();
  let top = 0;
  const searching = !!query.trim();
  const groupOpen = (key: string) => searching || expand || !collapsed.has(key);

  for (const g of groups) {
    const groupKey = g.title;
    const open = !g.title || searching || !collapsed.has(g.title);
    if (g.title) {
      groupTops.set(g.title, top);
      items.push({
        kind: "buildSeparator",
        key: g.title,
        groupKey: g.title,
        group: g,
        open,
        dropKey: author ? `${g.title}_separator` : undefined,
        top,
        height: SEPARATOR_HEIGHT,
      });
      top += SEPARATOR_HEIGHT;
    }
    if (open) {
      for (const m of g.mods) {
        if (isBuildMod(m)) {
          selectableKeys.push(m.name);
          items.push({
            kind: "buildMod",
            key: m.name,
            groupKey,
            mod: m,
            dropKey: author ? m.name : undefined,
            selectableKey: m.name,
            top,
            height: ROW_HEIGHT,
          });
        } else {
          selectableKeys.push(m.name);
          items.push({
            kind: "userMod",
            key: m.name,
            groupKey,
            row: m,
            dropKey: author || m.after === null ? m.name : undefined,
            selectableKey: m.name,
            top,
            height: ROW_HEIGHT,
          });
        }
        top += ROW_HEIGHT;
      }
    }
  }

  if (showUser) {
    groupTops.set(userSeparatorKey, top);
    items.push({
      kind: "userSectionSeparator",
      key: userSeparatorKey,
      groupKey: userSeparatorKey,
      title: isBuild ? "Мои моды" : "Моды",
      hint: isBuild ? "поверх сборки: важнее любого её мода" : undefined,
      count: userModsShown,
      open: userOpen,
      dropKey: userSeparatorKey,
      top,
      height: SEPARATOR_HEIGHT,
    });
    top += SEPARATOR_HEIGHT;

    if (userOpen) {
      for (const r of userGroups[0].mods) {
        selectableKeys.push(r.name);
        items.push({
          kind: "userMod",
          key: r.name,
          groupKey: userSeparatorKey,
          row: r,
          dropKey: r.name,
          selectableKey: r.name,
          top,
          height: ROW_HEIGHT,
        });
        top += ROW_HEIGHT;
      }
    }

    if (dropping && shownUserCount === 0 && !dragMove) {
      items.push({
        kind: "emptyDropHint",
        key: "__empty-drop-hint__",
        groupKey: userSeparatorKey,
        dropKey: userSeparatorKey,
        top,
        height: EMPTY_HINT_HEIGHT,
      });
      top += EMPTY_HINT_HEIGHT;
    }

    if (userOpen) {
      for (const g of userSeps) {
        const sep = g.sep!;
        const key = rowKey(sep);
        const open = groupOpen(key);
        groupTops.set(key, top);
        items.push({
          kind: "userSeparator",
          key,
          groupKey: key,
          sep,
          count: g.mods.length,
          open,
          dropKey: key,
          top,
          height: SEPARATOR_HEIGHT,
        });
        top += SEPARATOR_HEIGHT;

        if (open) {
          for (const r of g.mods) {
            selectableKeys.push(r.name);
            items.push({
              kind: "userMod",
              key: r.name,
              groupKey: key,
              row: r,
              dropKey: r.name,
              selectableKey: r.name,
              top,
              height: ROW_HEIGHT,
            });
            top += ROW_HEIGHT;
          }
        }
      }

      if (showOverwrite) {
        items.push({
          kind: "overwrite",
          key: "overwrite",
          groupKey: null,
          top,
          height: ROW_HEIGHT,
        });
        top += ROW_HEIGHT;
      }
    }
  }

  return { items, totalHeight: top, selectableKeys, groupTops };
}

function indexAtOffset(items: readonly { top: number; height: number }[], y: number): number {
  let lo = 0;
  let hi = items.length - 1;
  let result = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    const item = items[mid];
    if (y < item.top) {
      hi = mid - 1;
    } else if (y >= item.top + item.height) {
      lo = mid + 1;
    } else {
      result = mid;
      break;
    }
  }
  return result;
}

export function clampScrollTop(scrollTop: number, totalHeight: number, viewportHeight: number): number {
  const maxScroll = Math.max(0, totalHeight - Math.max(viewportHeight, 0));
  return Math.max(0, Math.min(scrollTop, maxScroll));
}

export function visibleRange(
  items: readonly { top: number; height: number }[],
  scrollTop: number,
  viewportHeight: number,
  overscan = 8,
): { start: number; end: number } {
  if (items.length === 0) return { start: 0, end: 0 };
  const last = items[items.length - 1];
  const offset = clampScrollTop(scrollTop, last.top + last.height, viewportHeight);
  let lo = 0;
  let hi = items.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (items[mid].top + items[mid].height <= offset) lo = mid + 1;
    else hi = mid;
  }
  const first = lo;
  const bottom = offset + Math.max(viewportHeight, 0);
  lo = first;
  hi = items.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (items[mid].top < bottom) lo = mid + 1;
    else hi = mid;
  }
  return {
    start: Math.max(0, first - overscan),
    end: Math.min(items.length, lo + overscan),
  };
}

function isSeparatorRow(row: FlatRow): row is FlatSeparatorRow {
  return row.kind === "buildSeparator" || row.kind === "userSectionSeparator" || row.kind === "userSeparator";
}

export function activeGroupAt(
  items: readonly FlatRow[],
  scrollTop: number,
): { groupKey: string | null; stickySeparator: FlatSeparatorRow | null } {
  if (items.length === 0) return { groupKey: null, stickySeparator: null };
  let idx = indexAtOffset(items, Math.max(0, scrollTop));
  if (idx < 0) idx = items.length - 1;
  const current = items[idx];
  const groupKey = current.groupKey;
  if (!groupKey) return { groupKey: null, stickySeparator: null };
  for (let i = idx; i >= 0; i -= 1) {
    const item = items[i];
    if (isSeparatorRow(item) && item.groupKey === groupKey) {
      return {
        groupKey,
        stickySeparator: scrollTop > item.top ? item : null,
      };
    }
  }
  return { groupKey, stickySeparator: null };
}

export interface DropMatch {
  after: string | null;
  lineY: number;
}

export function findDropSpot(items: readonly FlatRow[], yInContent: number): DropMatch {
  let endLineY = 0;
  for (let i = items.length - 1; i >= 0; i -= 1) {
    const item = items[i];
    if ("dropKey" in item && item.dropKey !== undefined) {
      endLineY = item.top + item.height;
      break;
    }
  }

  const idx = indexAtOffset(items, yInContent);
  if (idx < 0) return { after: null, lineY: endLineY };
  const item = items[idx];
  if (!("dropKey" in item) || item.dropKey === undefined) {
    return { after: null, lineY: endLineY };
  }
  if (yInContent < item.top + item.height / 2) {
    for (let i = idx - 1; i >= 0; i -= 1) {
      const prev = items[i];
      if ("dropKey" in prev && prev.dropKey !== undefined) {
        return { after: prev.dropKey, lineY: prev.top + prev.height };
      }
    }
  }
  return { after: item.dropKey, lineY: item.top + item.height };
}

export interface OverwriteTargetMod {
  folder: string;
  label: string;
  preferred: boolean;
}

export function overwriteTargetMods(
  buildMods: readonly ModRow[],
  userMods: readonly UserRow[],
  authorMode: boolean,
): OverwriteTargetMod[] {
  const seen = new Set<string>();
  const preferred: OverwriteTargetMod[] = [];
  const rest: OverwriteTargetMod[] = [];
  const push = (folder: string, label: string, isPreferred: boolean) => {
    if (seen.has(folder)) return;
    seen.add(folder);
    const row = { folder, label, preferred: isPreferred };
    if (isPreferred) preferred.push(row);
    else rest.push(row);
  };
  if (authorMode) {
    for (const m of buildMods) {
      if (m.kind !== "mod" || !m.installed) continue;
      const isSettings = m.id === "lyno-settings" || m.name.toLowerCase().includes("settings");
      push(m.name, m.title ?? m.name, isSettings);
    }
  }
  for (const r of userMods) {
    if (r.kind !== "mod") continue;
    const isSettings = !authorMode && r.name.toLowerCase().includes("settings");
    push(r.name, r.name, isSettings);
  }
  return [...preferred, ...rest];
}
