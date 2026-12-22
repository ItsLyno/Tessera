import {
  Anchor,
  Archive,
  ArrowUp,
  ChevronRight,
  CircleArrowUp,
  Download,
  Eraser,
  ExternalLink,
  FolderInput,
  FolderOpen,
  History,
  Info,
  Layers,
  LayoutList,
  Link2,
  ListOrdered,
  Lock,
  MoreHorizontal,
  PackagePlus,
  Palette,
  Pencil,
  SearchCheck,
  Plus,
  Power,
  PowerOff,
  Redo2,
  RefreshCw,
  RotateCw,
  ScrollText,
  Search,
  SeparatorHorizontal,
  Trash2,
  TriangleAlert,
  Undo2,
  UserRound,
  Wand2,
  Wrench,
  type LucideIcon,
} from "lucide-react";
import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent,
  type ReactNode,
} from "react";
import { useShallow } from "zustand/react/shallow";
import { api, OVERWRITE, type ModUpdateRow, type Need, type UserRow } from "../api";
import { registerDropTarget } from "../dropZone";
import { formatBytes, plural } from "../format";
import {
  activeGroupAt,
  buildFlatList,
  clampScrollTop,
  computePriority,
  findDropSpot,
  groupMods,
  HEADER_HEIGHT,
  indexBuildMods,
  isBuildMod,
  isBuildModChange,
  isBuildModOff,
  overwriteTargetMods,
  rowKey,
  visibleRange,
  type BuildMod,
  type FlatRow,
  type FlatSeparatorRow,
  type ModGroup,
  type UserGroup,
  type UserMod,
} from "../modsModel";
import { buildModView, userModView } from "../modInspector";
import { useModCards } from "../modCards";
import { availableUpdates, startModUpdates, UPDATE_ALL_HINT } from "../modUpdates";
import {
  buildOverview,
  CORE_KEY,
  initialView,
  overviewSectionAt,
  overviewStatus,
  sectionTitle,
  type ModsView,
  type OverviewRow,
  type OverviewSectionRow,
} from "../modsOverview";
import { readModsKeyContext, resolveModsHotkey } from "../modsHotkeys";
import { activeInstance, modsLockReason, useApp } from "../store";
import { Badge } from "../components/Badge";
import { Button } from "../components/Button";
import { Checkbox } from "../components/Checkbox";
import { Chip } from "../components/Chip";
import { ConflictViewer } from "../components/ConflictViewer";
import { Dialog, DialogClose } from "../components/Dialog";
import { pressToDrag } from "../components/DragGhost";
import { GameCover } from "../components/GamePicker";
import { InstanceSetup } from "../components/InstanceSetup";
import { LogViewer } from "../components/LogViewer";
import { MenuButton } from "../components/MenuButton";
import { ModInspector } from "../components/ModInspector";
import { ModMetadataEditor } from "../components/ModMetadataEditor";
import { ModlistHistory } from "../components/ModlistHistory";
import { Bisect } from "../components/Bisect";
import { OverviewModRow, OverviewSectionHeader, type OverviewControl } from "../components/ModsOverviewRows";
import { SegmentedGroup, SegmentedItem, segmentedGroupClassName } from "../components/SegmentedControl";
import { Skeleton } from "../components/Skeleton";
import { Slot } from "../components/Slot";
import { Switch } from "../components/Switch";
import { UpdateStrip } from "../components/UpdateProgress";

type Filter = "all" | "off" | "changes" | "updates";
type Target = {
  kind: "mod" | "separator" | "overwrite";
  folder: string;
  label: string;
  id: string | null;
  nexusUrl: string | null;
  installed: boolean;
  enabled: boolean;
  optional: boolean;
  removed: boolean;
  buildId: string | null;
  published: boolean;
  needs: Need[];
  color: string | null;
};
type Menu = { target: Target; x: number; y: number };
type DialogRequest = {
  kind:
    | "metadata"
    | "delete"
    | "reinstall"
    | "rollback"
    | "rename"
    | "color"
    | "separator"
    | "toMod"
    | "moveToMod"
    | "clearRuntime"
    | "clear"
    | "logs"
    | "conflicts";
  target: Target;
  after?: string | null;
  many?: Target[];
};

const USER_SEPARATOR = "LYNO USER MODS_separator";
const ROW_GRID = "grid grid-cols-[4rem_minmax(0,1fr)_8rem_6rem] items-center";
const DEFAULT_VIEWPORT_HEIGHT = 800;
const OVERSCAN_ROWS = 8;

const EMPTY_NEEDS: Need[] = [];
const EMPTY_URLS: string[] = [];
const VIEW_KEY = "mods.view";
const OFF_HINT =
  "Выключенный мод остаётся установленным. Удалённый не вернётся с обновлением сборки, пока вы не вернёте его через меню мода.";

const openModFolder = (t: Target) => (t.id ? api.openModFolder(t.id) : api.openUserModFolder(t.folder));
const EMPTY_DEPS: BuildMod[] = [];

export function Mods() {
  const {
    run,
    build,
    buildError,
    status,
    progress,
    backupProgress,
    openSettings,
    openWizard,
    setModEnabled,
    switchMods,
    modsFocus,
    settings,
    nexus,
    nexusUpdates,
    nexusChecking,
    checkNexus,
    userMods,
    refreshLocalMods,
    dragActive,
    dragMove,
    fileOver,
    overwrite,
    installArchive,
    undoStatus,
    undoBusy,
    undoModlist,
    redoModlist,
  } = useApp(
    useShallow((s) => ({
      run: s.run,
      build: s.build,
      buildError: s.buildError,
      status: s.status,
      progress: s.progress,
      backupProgress: s.backupProgress,
      openSettings: s.openSettings,
      openWizard: s.openWizard,
      setModEnabled: s.setModEnabled,
      switchMods: s.switchMods,
      modsFocus: s.modsFocus,
      settings: s.settings,
      nexus: s.nexus,
      nexusUpdates: s.nexusUpdates,
      nexusChecking: s.nexusChecking,
      checkNexus: s.checkNexus,
      userMods: s.userMods,
      refreshLocalMods: s.refreshLocalMods,
      dragActive: s.drag !== null,
      dragMove: !!s.drag?.move,
      fileOver: s.fileOver,
      overwrite: s.overwrite,
      installArchive: s.installArchive,
      undoStatus: s.undoStatus,
      undoBusy: s.undoBusy,
      undoModlist: s.undoModlist,
      redoModlist: s.redoModlist,
    })),
  );

  const [reloading, setReloading] = useState(false);
  const reload = useCallback(async () => {
    setReloading(true);
    try {
      await refreshLocalMods();
    } finally {
      setReloading(false);
    }
  }, [refreshLocalMods]);

  useEffect(() => {
    const { build: b, userMods: u } = useApp.getState();
    if (b !== null || u !== null) void reload();
  }, [reload]);

  const nexusUpdate = useMemo(() => {
    const map = new Map<string, NexusUpdate>();
    for (const m of availableUpdates(nexusUpdates)) {
      map.set(m.folder, { version: m.status.kind === "update" ? m.status.version : null, url: m.pageUrl, row: m });
    }
    return map;
  }, [nexusUpdates]);

  const needs = useMemo(() => {
    const map = new Map<string, Need[]>();
    for (const m of nexusUpdates?.mods ?? []) {
      if (m.needs.length > 0) map.set(m.folder, m.needs);
    }
    return map;
  }, [nexusUpdates]);

  const buildIndex = useMemo(
    () => indexBuildMods(build?.mods ?? [], build?.installedVersion ?? null),
    [build],
  );

  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<Filter>("all");
  const author = !!settings?.authorMode;
  const isBuild = !!activeInstance(settings)?.modpack;
  const [savedView, setSavedView] = useState(() => localStorage.getItem(VIEW_KEY));
  const view = initialView(savedView, { isBuild, author });
  const viewRef = useRef(view);
  viewRef.current = view;
  const changeView = (next: ModsView) => {
    localStorage.setItem(VIEW_KEY, next);
    setSavedView(next);
  };
  const [folds, setFolds] = useState<Record<ModsView, Set<string>>>(() => ({
    order: loadCollapsed("order"),
    overview: loadCollapsed("overview"),
  }));
  const collapsed = folds[view];
  const changeCollapsed = useCallback((change: (prev: Set<string>) => Set<string>) => {
    setFolds((prev) => {
      const v = viewRef.current;
      const next = change(prev[v]);
      if (next === prev[v]) return prev;
      saveCollapsed(v, next);
      return { ...prev, [v]: next };
    });
  }, []);
  const [menu, setMenu] = useState<Menu | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const dropLineRef = useRef<HTMLDivElement>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [viewportHeight, setViewportHeight] = useState(DEFAULT_VIEWPORT_HEIGHT);
  const [dialog, setDialog] = useState<DialogRequest | null>(null);
  const [history, setHistory] = useState(false);
  const [bisecting, setBisecting] = useState(false);
  const [allConflicts, setAllConflicts] = useState(false);
  const searchRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const onType = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey || e.key.length !== 1 || e.key === " ") return;
      const t = e.target as HTMLElement | null;
      if (t?.closest("input, textarea, select, [contenteditable=true]") || document.querySelector("[aria-modal=true], [role=menu]")) return;
      searchRef.current?.focus();
    };
    window.addEventListener("keydown", onType);
    return () => window.removeEventListener("keydown", onType);
  }, []);

  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const selectedRef = useRef(selected);
  selectedRef.current = selected;
  const anchor = useRef<string | null>(null);

  useEffect(() => {
    if (!modsFocus) return;
    if (modsFocus.kind === "updates") {
      setFilter("updates");
      setQuery("");
    } else {
      setFilter("all");
      setQuery(modsFocus.name);
      setSelected(new Set([modsFocus.name]));
      anchor.current = modsFocus.name;
    }
    useApp.setState({ modsFocus: null });
  }, [modsFocus]);

  const toggleGroup = useCallback((title: string) => {
    changeCollapsed((prev) => {
      const next = new Set(prev);
      if (!next.delete(title)) next.add(title);
      return next;
    });
  }, [changeCollapsed]);

  const setAllCollapsed = useCallback((titles: string[]) => {
    changeCollapsed(() => new Set(titles));
  }, [changeCollapsed]);

  const installedVersion = build?.installedVersion ?? null;
  const amongBuild = useMemo(
    () => (userMods ?? []).filter((r): r is UserMod => r.kind === "mod" && r.after !== null),
    [userMods],
  );

  const groups = useMemo(() => {
    const keep = (m: BuildMod) =>
      filter === "all" ||
      (filter === "off"
        ? isBuildModOff(m)
        : filter === "updates"
          ? nexusUpdate.has(m.name)
          : isBuildModChange(m, installedVersion));
    const keepUser = (r: UserMod) =>
      filter === "all" || (filter === "off" ? !r.enabled : filter === "updates" && nexusUpdate.has(r.name));
    return groupMods(build?.mods ?? [], amongBuild, query, keep, keepUser);
  }, [build?.mods, amongBuild, query, filter, nexusUpdate, installedVersion]);

  const priority = useMemo(
    () => computePriority(build?.mods ?? [], userMods ?? []),
    [build?.mods, userMods],
  );

  const shown = useMemo(() => groups.reduce((n, g) => n + g.mods.length, 0), [groups]);
  const updateCount = nexusUpdate.size;
  const account = nexus?.account ?? null;
  const lockedBy = modsLockReason({ progress, backupProgress, status });
  const locked = lockedBy !== null;
  const lockReason = lockedBy ?? "";

  const buildTarget = useCallback(
    (m: BuildMod): Target => ({
      kind: "mod",
      color: null,
      folder: m.name,
      label: m.title ?? m.name,
      id: m.id,
      nexusUrl: m.nexusUrl,
      installed: m.installed,
      enabled: m.enabled,
      optional: m.optional,
      removed: m.removed,
      buildId: null,
      published: m.published,
      needs: needs.get(m.name) ?? EMPTY_NEEDS,
    }),
    [needs],
  );

  const userTarget = useCallback(
    (r: UserRow): Target =>
      r.kind === "mod"
        ? {
            kind: "mod",
            color: null,
            folder: r.name,
            label: r.name,
            id: null,
            nexusUrl: r.nexusUrl,
            installed: true,
            enabled: r.enabled,
            optional: false,
            removed: false,
            buildId: r.buildId,
            published: false,
            needs: needs.get(r.name) ?? EMPTY_NEEDS,
          }
        : {
            kind: "separator",
            color: r.color,
            folder: rowKey(r),
            label: r.title,
            id: null,
            nexusUrl: null,
            installed: true,
            enabled: true,
            optional: false,
            removed: false,
            buildId: null,
            published: false,
            needs: EMPTY_NEEDS,
          },
    [needs],
  );

  const buildSeparatorTarget = useCallback(
    (g: ModGroup): Target => ({
      kind: "separator",
      color: g.color,
      folder: `${g.title}_separator`,
      label: g.title!,
      id: null,
      nexusUrl: null,
      installed: true,
      enabled: true,
      optional: false,
      removed: false,
      buildId: null,
      published: false,
      needs: EMPTY_NEEDS,
    }),
    [],
  );

  const overwriteTarget = useMemo<Target>(
    () => ({
      kind: "overwrite",
      color: null,
      folder: "overwrite",
      label: "Overwrite",
      id: null,
      nexusUrl: null,
      installed: true,
      enabled: true,
      optional: false,
      removed: false,
      buildId: null,
      published: false,
      needs: EMPTY_NEEDS,
    }),
    [],
  );

  const targets = useMemo(() => {
    const map = new Map<string, Target>();
    for (const m of buildIndex.all) map.set(m.name, buildTarget(m));
    for (const r of userMods ?? []) {
      if (r.kind === "mod") map.set(r.name, userTarget(r));
    }
    return map;
  }, [buildIndex.all, userMods, buildTarget, userTarget]);

  const targetsRef = useRef(targets);
  targetsRef.current = targets;

  const userModNames = useMemo(() => {
    const set = new Set<string>();
    for (const r of userMods ?? []) {
      if (r.kind === "mod") set.add(r.name);
    }
    return set;
  }, [userMods]);

  const own = useCallback((folder: string) => author || userModNames.has(folder), [author, userModNames]);

  const switchable = useCallback(
    (t: Target) =>
      !t.removed &&
      (t.installed
        ? author || !t.id || (t.optional && (buildIndex.requiredBy.get(t.id)?.length ?? 0) === 0)
        : !author && !!t.id && t.optional && !!installedVersion && (buildIndex.requiredBy.get(t.id)?.length ?? 0) === 0),
    [author, buildIndex.requiredBy, installedVersion],
  );

  const deletable = useCallback(
    (t: Target) =>
      !t.id ||
      author ||
      (t.optional && t.installed && !t.removed && (buildIndex.requiredBy.get(t.id)?.length ?? 0) === 0),
    [author, buildIndex.requiredBy],
  );

  const picked = useMemo(() => {
    if (selected.size === 0) return [] as Target[];
    const list: Target[] = [];
    for (const t of targets.values()) {
      if (selected.has(t.folder)) list.push(t);
    }
    return list;
  }, [targets, selected]);

  const lastTo = build?.lastUpdate?.to ?? null;
  const inspected = useMemo(() => {
    if (selected.size !== 1) return null;
    const folder = selected.values().next().value as string;
    const target = targets.get(folder);
    if (!target || target.kind !== "mod") return null;
    const ctx = { priority: priority.get(folder), update: nexusUpdate.get(folder) };
    const mod = target.id ? buildIndex.byId.get(target.id) : undefined;
    if (mod) return { target, view: buildModView(mod, { ...ctx, index: buildIndex, lastTo }) };
    const row = (userMods ?? []).find((r): r is UserMod => r.kind === "mod" && r.name === folder);
    return row ? { target, view: userModView(row, ctx) } : null;
  }, [selected, targets, priority, nexusUpdate, buildIndex, lastTo, userMods]);

  const switchMany = useCallback(
    (ts: Target[], enabled: boolean) =>
      void switchMods(
        ts.filter((item) => switchable(item) && item.enabled !== enabled).map((t) => ({ id: t.id, folder: t.folder, enabled })),
      ),
    [switchMods, switchable],
  );

  const dropping = dragActive || fileOver;
  const expand = dropping && !dragMove;
  const q = query.trim().toLowerCase();

  const { shownUser, userModCount, userGroups, userSeps, userModsShown } = useMemo(() => {
    const keepUser = (r: UserMod) =>
      filter === "all" || (filter === "off" ? !r.enabled : filter === "updates" && nexusUpdate.has(r.name));
    const rows = (userMods ?? []).filter((r) => r.kind === "separator" || (r.after === null && keepUser(r)));
    const filtered = rows.filter((r) => !q || r.kind === "separator" || r.name.toLowerCase().includes(q));
    let modCount = 0;
    for (const r of userMods ?? []) {
      if (r.kind === "mod") modCount += 1;
    }
    const grouped: UserGroup[] = [{ sep: null, mods: [] }];
    let shownCount = 0;
    for (const r of filtered) {
      if (r.kind === "separator") grouped.push({ sep: r, mods: [] });
      else {
        grouped[grouped.length - 1].mods.push(r);
        shownCount += 1;
      }
    }
    const seps = grouped.slice(1).filter((g) => g.mods.length > 0 || (!q && filter === "all"));
    return {
      shownUser: filtered,
      userModCount: modCount,
      userGroups: grouped,
      userSeps: seps,
      userModsShown: shownCount,
    };
  }, [userMods, filter, nexusUpdate, q]);

  const userOpen = !!q || expand || !collapsed.has(USER_SEPARATOR);
  const showOverwrite = !!overwrite && overwrite.files > 0 && filter === "all" && !q;
  const showUser = (shownUser.length > 0 || dropping || showOverwrite) && filter !== "changes";

  const flatList = useMemo(
    () =>
      buildFlatList({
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
        shownUserCount: shownUser.length,
        showOverwrite,
        userSeparatorKey: USER_SEPARATOR,
      }),
    [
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
      shownUser.length,
      showOverwrite,
    ],
  );

  const flatListRef = useRef(flatList);
  flatListRef.current = flatList;

  const overview = useMemo(
    () =>
      buildOverview({
        groups,
        userGroups: filter === "changes" ? [] : userGroups,
        collapsed,
        expandAll: !!q || filter !== "all",
        isBuild,
        ownKey: USER_SEPARATOR,
      }),
    [groups, userGroups, collapsed, q, filter, isBuild],
  );
  const shownList = view === "overview" ? overview : flatList;
  const shownListRef = useRef(shownList);
  shownListRef.current = shownList;


  const listReady =
    !!settings &&
    !!activeInstance(settings) &&
    (isBuild || !status || status.mo2Installed) &&
    !(isBuild && !build) &&
    !(!isBuild && userMods === null);

  useEffect(() => {
    if (!listReady) {
      registerDropTarget(null);
      return;
    }
    const el = listRef.current;
    if (!el) return;
    setViewportHeight(el.clientHeight || DEFAULT_VIEWPORT_HEIGHT);
    const resize = new ResizeObserver(() => {
      if (listRef.current) setViewportHeight(listRef.current.clientHeight || DEFAULT_VIEWPORT_HEIGHT);
    });
    resize.observe(el);

    registerDropTarget({
      resolve: (x, y) => {
        const list = listRef.current;
        if (!list) return null;
        const rect = list.getBoundingClientRect();
        if (x < rect.left || x > rect.right || y < rect.top || y > rect.bottom) return null;
        if (viewRef.current === "overview") return { after: null, lineY: 0 };
        const yInContent = y - rect.top + list.scrollTop - HEADER_HEIGHT;
        return findDropSpot(flatListRef.current.items, yInContent);
      },
      highlight: (lineY) => {
        const lineEl = dropLineRef.current;
        if (!lineEl) return;
        if (lineY === null || viewRef.current === "overview") {
          lineEl.style.opacity = "0";
        } else {
          lineEl.style.transform = `translateY(${Math.max(0, lineY - 1)}px)`;
          lineEl.style.opacity = "1";
        }
      },
    });
    return () => {
      resize.disconnect();
      registerDropTarget(null);
    };
  }, [listReady]);

  const scrollRaf = useRef(0);
  useEffect(() => () => cancelAnimationFrame(scrollRaf.current), []);

  useEffect(() => {
    if (scrollRaf.current) {
      cancelAnimationFrame(scrollRaf.current);
      scrollRaf.current = 0;
    }
    if (listRef.current) listRef.current.scrollTop = 0;
    setScrollTop(0);
  }, [q, filter, view]);

  const handleScroll = useCallback(() => {
    if (scrollRaf.current) return;
    scrollRaf.current = requestAnimationFrame(() => {
      scrollRaf.current = 0;
      const next = listRef.current?.scrollTop ?? 0;
      setScrollTop((prev) => (prev === next ? prev : next));
    });
  }, []);

  const jump = useCallback(
    (key: string) => {
      changeCollapsed((prev) => {
        if (!prev.has(key)) return prev;
        const next = new Set(prev);
        next.delete(key);
        return next;
      });
      requestAnimationFrame(() => {
        const top = shownListRef.current.groupTops.get(key);
        if (top === undefined || !listRef.current) return;
        listRef.current.scrollTo({ top, behavior: "smooth" });
      });
    },
    [changeCollapsed],
  );

  const selectRow = useCallback((e: MouseEvent, key: string) => {
    const add = e.ctrlKey || e.metaKey;
    const rows = shownListRef.current.selectableKeys;
    const prev = selectedRef.current;
    const next = add ? new Set(prev) : new Set<string>();
    const a = rows.indexOf(anchor.current ?? "");
    const b = rows.indexOf(key);
    if (e.shiftKey && a >= 0 && b >= 0) {
      for (const k of rows.slice(Math.min(a, b), Math.max(a, b) + 1)) next.add(k);
    } else {
      if (!add || !next.delete(key)) next.add(key);
      anchor.current = key;
    }
    setSelected(next);
  }, []);

  const openTargetMenu = useCallback((e: MouseEvent, target: Target) => {
    e.preventDefault();
    if (target.kind === "mod" && !selectedRef.current.has(target.folder)) {
      setSelected(new Set([target.folder]));
      anchor.current = target.folder;
    }
    setMenu({ target, x: e.clientX, y: e.clientY });
  }, []);

  const openFolderContext = useCallback(
    (e: MouseEvent, folder: string) => {
      const target = targetsRef.current.get(folder);
      if (target) openTargetMenu(e, target);
    },
    [openTargetMenu],
  );

  const openFolderMenu = useCallback((folder: string, x: number, y: number) => {
    const target = targetsRef.current.get(folder);
    if (target) setMenu({ target, x, y });
  }, []);

  const userModsRef = useRef(userMods);
  userModsRef.current = userMods;
  const authorRef = useRef(author);
  authorRef.current = author;
  const lockedRef = useRef(locked);
  lockedRef.current = locked;

  const startMoveTarget = useCallback((e: React.PointerEvent, target: Target) => {
    if (lockedRef.current) return;
    pressToDrag(e, (ev) => {
      const currentSelected = selectedRef.current;
      const together = target.kind === "mod" && currentSelected.has(target.folder);
      const order = authorRef.current
        ? [...targetsRef.current.keys()]
        : (userModsRef.current ?? []).flatMap((r) => (r.kind === "mod" ? [r.name] : []));
      const files = together ? order.filter((f) => currentSelected.has(f)) : [target.folder];
      if (target.kind === "mod" && !together) {
        setSelected(new Set(files));
        anchor.current = target.folder;
      }
      const label = files.length > 1 ? `${files.length} ${plural(files.length, "мод", "мода", "модов")}` : target.label;
      useApp.setState({ drag: { file: target.folder, files, label, x: ev.clientX, y: ev.clientY, move: true } });
    });
  }, []);

  const startMoveFolder = useCallback(
    (e: React.PointerEvent, folder: string) => {
      const target = targetsRef.current.get(folder);
      if (target) startMoveTarget(e, target);
    },
    [startMoveTarget],
  );

  useEffect(() => {
    const onHotkey = (e: KeyboardEvent) => {
      const action = resolveModsHotkey(e, readModsKeyContext(e.target, picked.length > 0));
      if (!action) return;
      e.preventDefault();
      if (action === "reload") {
        void reload();
      } else if (action === "search") {
        searchRef.current?.focus();
        searchRef.current?.select();
      } else if (action === "undo") {
        if (!locked && !undoBusy && undoStatus.undo) void undoModlist();
      } else if (action === "redo") {
        if (!locked && !undoBusy && undoStatus.redo) void redoModlist();
      } else if (action === "selectAll") {
        setSelected(new Set(shownListRef.current.selectableKeys));
      } else if (action === "clearSelection") {
        setSelected(new Set());
      } else if (action === "rename") {
        if (!locked && picked.length === 1 && own(picked[0].folder)) {
          setDialog({ kind: "rename", target: picked[0] });
        }
      } else if (action === "toggleSelected") {
        if (!locked && picked.length > 0) switchMany(picked, !picked[0].enabled);
      } else if (action === "deleteSelected") {
        if (!locked && picked.some(deletable)) {
          const many = picked.filter(deletable);
          setDialog({ kind: "delete", target: many[0], many });
        }
      }
    };
    window.addEventListener("keydown", onHotkey);
    return () => window.removeEventListener("keydown", onHotkey);
  }, [reload, locked, undoBusy, undoStatus, undoModlist, redoModlist, picked, own, switchMany, deletable]);

  const nav = useMemo<NavItem[]>(
    () => view === "overview" ? overview.sections.map((s) => ({
      key: s.key,
      title: s.area ? `${s.area} - ${s.title}` : s.title,
      color: s.color,
      count: s.count,
    })) : [
      ...groups.flatMap((g) => (g.title ? [{ key: g.title, title: g.title, color: g.color, count: g.mods.length }] : [])),
      ...(showUser ? [{ key: USER_SEPARATOR, title: isBuild ? "Мои моды" : "Моды", color: null, count: userModsShown }] : []),
      ...(showUser ? userSeps.map((g) => ({ key: rowKey(g.sep!), title: g.sep!.title, color: g.sep!.color, count: g.mods.length })) : []),
    ],
    [view, overview.sections, groups, showUser, isBuild, userModsShown, userSeps],
  );

  const effectiveScrollTop = clampScrollTop(scrollTop, shownList.totalHeight, viewportHeight);

  const orderPosition = useMemo(() => activeGroupAt(flatList.items, effectiveScrollTop), [flatList.items, effectiveScrollTop]);
  const overviewPosition = useMemo(() => overviewSectionAt(overview.items, effectiveScrollTop), [overview.items, effectiveScrollTop]);
  const current = view === "overview" ? overviewPosition.groupKey : orderPosition.groupKey;

  const visibleRows = useMemo(() => {
    const visible = <T extends { top: number; height: number }>(items: T[]) => {
      const { start, end } = visibleRange(items, effectiveScrollTop, viewportHeight, OVERSCAN_ROWS);
      return items.slice(start, end);
    };
    return view === "overview"
      ? { view, items: visible(overview.items) }
      : { view, items: visible(flatList.items) };
  }, [view, overview.items, flatList.items, effectiveScrollTop, viewportHeight]);

  const allUrls = useMemo(
    () => (view === "overview" ? [...buildIndex.all, ...(userMods ?? [])].flatMap((m) => (m.kind === "mod" && m.nexusUrl ? [m.nexusUrl] : [])) : EMPTY_URLS),
    [view, buildIndex.all, userMods],
  );
  const cardOf = useModCards(
    visibleRows.view === "overview" ? visibleRows.items.map((r) => (r.kind === "mod" ? r.mod.nexusUrl : null)) : EMPTY_URLS,
    allUrls,
  );

  const active = nav.some((n) => n.key === current) ? current : nav[0]?.key;
  const allFolded = nav.length > 0 && nav.every((n) => collapsed.has(n.key));
  const foldedCheck = useCallback((key: string) => collapsed.has(key) && !q, [collapsed, q]);

  if (!settings) return <ModsSkeleton />;
  if (!activeInstance(settings) || (!isBuild && status && !status.mo2Installed)) return <NoInstance />;
  if (isBuild && !build && buildError) {
    return (
      <div className="mx-auto max-w-[1600px] px-6 pt-4">
        <p className="text-muted">{buildError}</p>
        {progress && <UpdateStrip progress={progress} />}
      </div>
    );
  }
  if ((isBuild && !build) || (!isBuild && userMods === null)) return <ModsSkeleton />;

  const last = build?.lastUpdate ?? null;

  const renderSeparator = (item: FlatSeparatorRow) => {
    if (item.kind === "buildSeparator") {
      const folder = `${item.group.title}_separator`;
      return (
        <SeparatorRow
          title={item.group.title!}
          color={item.group.color}
          count={item.group.mods.length}
          open={item.open}
          onToggle={() => toggleGroup(item.group.title!)}
          active={menu?.target.folder === folder}
          onMenu={author ? (x, y) => setMenu({ target: buildSeparatorTarget(item.group), x, y }) : undefined}
          onPress={author ? (e) => startMoveTarget(e, buildSeparatorTarget(item.group)) : undefined}
        />
      );
    }
    if (item.kind === "userSectionSeparator") {
      return (
        <SeparatorRow
          title={item.title}
          hint={item.hint}
          color={null}
          count={item.count}
          open={item.open}
          onToggle={() => toggleGroup(USER_SEPARATOR)}
        />
      );
    }
    const target = userTarget(item.sep);
    return (
      <SeparatorRow
        title={item.sep.title}
        color={item.sep.color}
        count={item.count}
        open={item.open}
        onToggle={() => toggleGroup(item.key)}
        active={menu?.target.folder === item.key}
        onMenu={(x, y) => setMenu({ target, x, y })}
        onPress={(e) => startMoveTarget(e, target)}
      />
    );
  };

  const renderRow = (item: FlatRow) => {
    if (item.kind === "buildSeparator" || item.kind === "userSectionSeparator" || item.kind === "userSeparator") {
      return renderSeparator(item);
    }
    if (item.kind === "buildMod") {
      const m = item.mod;
      const reqBy = buildIndex.requiredBy.get(m.id) ?? EMPTY_DEPS;
      return (
        <BuildModRow
          mod={m}
          author={author}
          priority={priority.get(m.name)}
          update={nexusUpdate.get(m.name)}
          needs={needs.get(m.name)}
          byId={buildIndex.byId}
          requiredBy={reqBy}
          missingDep={buildIndex.missingDependency.has(m.id)}
          installedVersion={installedVersion}
          lastTo={last?.to ?? null}
          locked={locked}
          lockReason={lockReason}
          active={menu?.target.folder === m.name}
          selected={selected.has(m.name)}
          onSelect={selectRow}
          onContext={openFolderContext}
          onMenu={openFolderMenu}
          onPress={startMoveFolder}
          onToggle={setModEnabled}
        />
      );
    }
    if (item.kind === "userMod") {
      const r = item.row;
      return (
        <UserModRow
          row={r}
          priority={priority.get(r.name)}
          update={nexusUpdate.get(r.name)}
          needs={needs.get(r.name)}
          locked={locked}
          lockReason={lockReason}
          active={menu?.target.folder === r.name}
          selected={selected.has(r.name)}
          onSelect={selectRow}
          onContext={openFolderContext}
          onMenu={openFolderMenu}
          onPress={startMoveFolder}
        />
      );
    }
    if (item.kind === "emptyDropHint") {
      return (
        <div className="flex h-full items-center justify-center px-5 text-center text-[13px] text-accent">
          Отпустите архив, чтобы установить его в ваши моды
        </div>
      );
    }
    return (
      <div
        onClick={(e) => openTargetMenu(e, overwriteTarget)}
        onContextMenu={(e) => openTargetMenu(e, overwriteTarget)}
        className={`${ROW_GRID} group/row h-10 cursor-pointer hover:bg-raised/50 ${menu?.target.kind === "overwrite" ? "bg-raised/50" : ""}`}
        title="Файлы, которые игра и моды создали через Mod Organizer 2: настройки CET, логи, кэш. Они важнее любого мода."
      >
        <div />
        <div className="min-w-0 pr-2">
          <div className="flex min-w-0 items-center gap-2">
            <span className="truncate text-muted">Overwrite</span>
            <ModBadge tone="outline">{`${overwrite!.files} ${plural(overwrite!.files, "файл", "файла", "файлов")} · ${formatBytes(overwrite!.size)}`}</ModBadge>
            {overwrite!.keepFiles > 0 ? (
              <ModBadge
                tone="warning"
                title={overwrite!.keepSample.join("\n")}
              >{`${overwrite!.keepFiles} ${plural(overwrite!.keepFiles, "настройка", "настройки", "настроек")}`}</ModBadge>
            ) : overwrite!.runtimeFiles > 0 ? (
              <ModBadge tone="secondary">только кэш и логи</ModBadge>
            ) : null}
          </div>
        </div>
        <div />
        <div className="pr-5">
          <div className="flex items-center justify-end gap-1" onClick={(e) => e.stopPropagation()}>
            <MenuButton onOpen={(x, y) => setMenu({ target: overwriteTarget, x, y })} />
          </div>
        </div>
      </div>
    );
  };

  const coreHealthy = !buildIndex.all.some((m) => !m.optional && (m.damaged || buildIndex.missingDependency.has(m.id)));

  const renderOverviewSection = (section: OverviewSectionRow) => (
    <OverviewSectionHeader section={section} healthy={coreHealthy} onToggle={() => toggleGroup(section.key)} />
  );

  const overviewControl = (target: Target): OverviewControl => {
    if (switchable(target)) {
      const on = target.installed && target.enabled;
      return {
        kind: "switch",
        checked: on,
        disabled: locked,
        title: locked ? lockReason : !target.installed ? "Скачать и включить мод" : on ? "Выключить мод" : "Включить мод",
        onChange: (enabled) => switchMany([target], enabled),
      };
    }
    if (!target.installed || target.removed) return null;
    const dependents = (target.id && buildIndex.requiredBy.get(target.id)) || EMPTY_DEPS;
    return {
      kind: "lock",
      title: target.optional
        ? `Нужен включённым модам: ${dependents.map((d) => d.title ?? d.name).join(", ")}`
        : "Обязательный мод: отмечен автором как основа сборки",
    };
  };

  const renderOverviewRow = (item: OverviewRow) => {
    if (item.kind === "section") return renderOverviewSection(item);
    const m = item.mod;
    const target = targets.get(m.name);
    if (!target) return null;
    const card = cardOf(m.nexusUrl);
    const update = nexusUpdate.get(m.name);
    return (
      <OverviewModRow
        folder={m.name}
        title={target.label}
        summary={(isBuildMod(m) ? m.description : null) ?? card?.summary ?? null}
        card={card}
        color={item.color}
        on={target.installed && target.enabled && !target.removed}
        status={
          isBuildMod(m)
            ? overviewStatus(m, { missingDependency: buildIndex.missingDependency.has(m.id), installedVersion })
            : m.buildId
              ? { label: "Ваша версия", tone: "secondary", title: "Обновления сборки её не трогают. Вернуть версию сборки можно в меню мода" }
              : null
        }
        update={update ? { version: update.version, onClick: () => void run(() => startNexusUpdate(update, account)) } : null}
        control={overviewControl(target)}
        tone={rowTone(selected.has(m.name), menu?.target.folder === m.name)}
        onSelect={selectRow}
        onContext={openFolderContext}
        onMenu={openFolderMenu}
      />
    );
  };

  return (
    <div className="flex h-full flex-col">
      <h1 className="sr-only">Моды</h1>
      <Slot name="toolbar">
        <SegmentedGroup<ModsView>
          aria-label="Вид списка"
          value={[view]}
          onValueChange={([next]) => next && changeView(next)}
          className="h-9 shrink-0 items-center border-line bg-surface/95 px-1"
        >
          <SegmentedItem value="overview" title="Что стоит в игре: картинки, описания, категории" className="h-7">
            <LayoutList size={14} />
            <span className="max-xl:sr-only">Обзор</span>
          </SegmentedItem>
          <SegmentedItem value="order" title="Порядок загрузки, как в Mod Organizer 2: ниже в списке — важнее" className="h-7">
            <ListOrdered size={14} />
            <span className="max-xl:sr-only">Порядок</span>
          </SegmentedItem>
        </SegmentedGroup>
        <label className="relative w-72 min-w-24 shrink">
          <Search size={15} className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-faint" />
          <input
            value={query}
            ref={searchRef}
            onKeyDown={(e) => {
              if (e.key !== "Escape") return;
              setQuery("");
              listRef.current?.focus();
            }}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Найти мод"
            title="Просто начните печатать"
            aria-label="Найти мод"
            spellCheck={false}
            className="h-9 w-full rounded-lg border border-line bg-surface/95 pr-3 pl-9 text-[13px] outline-none placeholder:text-faint focus:border-accent/64 focus:ring-2 focus:ring-accent/16"
          />
        </label>
      </Slot>
      <div className="relative z-20 px-6 pt-1 pb-2">
        <div className="flex h-8 items-center gap-3">
          <div role="group" aria-label="Фильтр модов" className={`${segmentedGroupClassName} shrink-0`}>
            <Chip active={filter === "all"} onClick={() => setFilter("all")} count={build ? buildIndex.all.length + userModCount : userModCount}>
              Все
            </Chip>
            {buildIndex.offCount > 0 && (
              <Chip active={filter === "off"} onClick={() => setFilter("off")} count={buildIndex.offCount}>
                Выключенные
              </Chip>
            )}
            {buildIndex.changeCount > 0 && (
              <Chip active={filter === "changes"} onClick={() => setFilter("changes")} count={buildIndex.changeCount}>
                Изменения
              </Chip>
            )}
            {updateCount > 0 && (
              <Chip active={filter === "updates"} onClick={() => setFilter("updates")} count={updateCount}>
                Обновления
              </Chip>
            )}
          </div>
          <div className="ml-auto flex min-w-0 items-center gap-1">
            <span className="truncate pr-2 font-mono text-xs text-muted tabular-nums max-xl:hidden">
              {build ? `сборка ${build.installedVersion ?? build.latestVersion}` : "Mod Organizer 2"}
            </span>
            {status?.coopActive && (
              <Badge variant="info" title="Профиль Coop: набор автора, не меняется" className="mr-2">Coop</Badge>
            )}
            {(status?.gameRunning || status?.mo2Running) && (
              <Badge variant="secondary" title={lockReason} className="mr-2">
                <Lock />
                Только чтение
              </Badge>
            )}
            {(reloading || nexusChecking) && (
              <span className="flex items-center gap-1.5 pr-2 text-[12px] text-muted">
                {nexusChecking ? <CircleArrowUp size={14} className="animate-pulse" /> : <RotateCw size={14} className="animate-spin" />}
                {nexusChecking && <span className="font-mono tabular-nums">{`Nexus ${nexusChecking.done}/${nexusChecking.total}`}</span>}
              </span>
            )}
            {filter === "updates" && account && updateCount > 0 && (
              <Button
                variant="ghost"
                size="sm"
                title={UPDATE_ALL_HINT}
                onClick={() => run(() => startModUpdates([...nexusUpdate.values()].map((u) => u.row), account.premium))}
              >
                <Download size={15} />
                Обновить все
              </Button>
            )}
            <Button
              variant="ghost"
              size="sm"
              title="Установить мод из архива (zip, 7z, rar), как в MO2. Архив можно и перетащить на список"
              onClick={async () => {
                for (const file of await api.pickArchives()) await installArchive(file, null);
              }}
            >
              <PackagePlus size={15} />
              Установить мод
            </Button>
            <PageMenu
              items={[
                {
                  label: "Отменить",
                  hint: "Ctrl+Z",
                  icon: Undo2,
                  disabled: locked || undoBusy || !undoStatus.undo,
                  title: locked ? lockReason : (undoStatus.undo ?? "Нечего отменять"),
                  onClick: () => void undoModlist(),
                },
                {
                  label: "Повторить",
                  hint: "Ctrl+Shift+Z",
                  icon: Redo2,
                  disabled: locked || undoBusy || !undoStatus.redo,
                  title: locked ? lockReason : (undoStatus.redo ?? "Нечего повторять"),
                  onClick: () => void redoModlist(),
                },
                { label: "Перечитать с диска", hint: "F5", icon: RotateCw, disabled: reloading, onClick: () => void reload() },
                ...(build?.setup
                  ? [{ label: "Мастер установки", icon: Wand2, title: "Поменять ответы: что из сборки поставить и как", disabled: locked, onClick: () => openWizard("full") }]
                  : []),
                { label: "История списка", icon: History, title: "Вернуть порядок и включённость модов, как было раньше", onClick: () => setHistory(true) },
                { label: "Бекапы…", icon: Archive, title: "Снимки сборки, модов и настроек для этой игры", onClick: () => openSettings("backups") },
                { label: "Найти сломанный мод", icon: SearchCheck, title: "Найти мод, из-за которого вылетает или ломается игра, выключая половину модов за шаг", onClick: () => setBisecting(true) },
                { label: "Конфликты модов", icon: Layers, title: "Какие моды заменяют файлы и ресурсы друг друга и что попадает в игру", onClick: () => setAllConflicts(true) },
                {
                  label: "Проверить обновления на Nexus",
                  icon: CircleArrowUp,
                  disabled: !!nexusChecking || !nexus?.account,
                  title: nexus?.account ? "Спросить Nexus про каждый мод сборки и списка" : "Войдите в Nexus Mods в настройках, чтобы проверять обновления",
                  onClick: () => void checkNexus(true),
                },
              ]}
            />
          </div>
        </div>

        <Bisect starting={bisecting} onStartClose={() => setBisecting(false)} locked={locked} lockReason={lockReason} onChanged={reload} />
        {filter === "off" && (
          <p className="mt-2 truncate text-xs text-muted" title={OFF_HINT}>
            {OFF_HINT}
          </p>
        )}
        {filter === "changes" && last && last.removed.length > 0 && (
          <p className="mt-2 truncate text-xs text-muted" title={last.removed.join(", ")}>
            Удалены в {last.to}: {last.removed.join(", ")}
          </p>
        )}
      </div>

      {progress && <UpdateStrip progress={progress} />}
      <div className="flex min-h-0 flex-1">
        <Slot name="categories">
          {nav.length > 0 && (
            <div className="flex h-8 items-center justify-between pl-2 text-[11px] text-faint">
              <span className="font-medium">Категории</span>
              <button
                onClick={() => setAllCollapsed(allFolded ? [] : nav.map((n) => n.key))}
                className="rounded-md px-2 py-1 hover:bg-raised hover:text-fg"
              >
                {allFolded ? "Развернуть все" : "Свернуть все"}
              </button>
            </div>
          )}
          <CategoryNav nav={nav} active={active} folded={foldedCheck} searching={!!q} onJump={jump} />
        </Slot>

        <div
          ref={listRef}
          onScroll={handleScroll}
          tabIndex={0}
          data-drop-zone
          className={`min-h-0 flex-1 overflow-y-auto border-t border-line bg-bg outline-none transition-shadow select-none ${dropping ? "ring-1 ring-accent/40 ring-inset" : ""}`}
        >
          {view === "order" && (
            <div className={`${ROW_GRID} label sticky top-0 z-10 h-9 border-b border-line bg-bg text-left`}>
              <div className="pl-5 font-medium" title={PRIORITY_HINT}>
                #
              </div>
              <div className="font-medium" title={PRIORITY_HINT}>
                Название <span className="font-normal text-faint">· ниже в списке — важнее</span>
              </div>
              <div className="font-medium">Версия</div>
              <div className="pr-5" />
            </div>
          )}
          <div className={`sticky z-[5] h-0 overflow-visible ${view === "order" ? "top-9" : "top-0"}`}>
            {view === "order"
              ? orderPosition.stickySeparator && <div className="h-8">{renderSeparator(orderPosition.stickySeparator)}</div>
              : overviewPosition.sticky && renderOverviewSection(overviewPosition.sticky)}
          </div>
          <div className="relative" style={{ height: shownList.totalHeight }}>
            {visibleRows.view === "overview"
              ? visibleRows.items.map((item) => (
                  <div key={`${item.kind}:${item.key}`} className="absolute inset-x-0" style={{ top: item.top, height: item.height }}>
                    {renderOverviewRow(item)}
                  </div>
                ))
              : visibleRows.items.map((item) => (
                  <div key={item.key} className="absolute inset-x-0" style={{ top: item.top, height: item.height }}>
                    {renderRow(item)}
                  </div>
                ))}
            <div
              ref={dropLineRef}
              aria-hidden
              className="pointer-events-none absolute inset-x-0 top-0 z-20 opacity-0 will-change-transform"
            >
              <div className="h-0.5 bg-accent shadow-[0_0_8px_var(--color-accent)]" />
              <div className="absolute -top-[3px] left-2 size-2 rounded-full bg-accent" />
            </div>
          </div>
          {shown === 0 && shownUser.length === 0 && !dropping && (
            <p className="px-5 py-8 text-center text-[13px] text-muted">Ничего не найдено</p>
          )}
        </div>
        {inspected && (
          <ModInspector
            view={inspected.view}
            installed={inspected.target.installed}
            needs={inspected.target.needs}
            onClose={() => setSelected(new Set())}
            onMenu={(x, y) => openFolderMenu(inspected.target.folder, x, y)}
            onFolder={() => void run(() => openModFolder(inspected.target))}
            onConflicts={() => setDialog({ kind: "conflicts", target: inspected.target })}
            onOpenUrl={(url) => void run(() => api.openUrl(url))}
          />
        )}
      </div>

      {menu && (
        <ModMenu
          menu={menu}
          many={menu.target.kind === "mod" && picked.length > 1 && selected.has(menu.target.folder) ? picked : null}
          byId={buildIndex.byId}
          requiredByMap={buildIndex.requiredBy}
          switchable={switchable}
          deletable={deletable}
          onSwitch={switchMany}
          locked={locked}
          lockReason={lockReason}
          onDialog={setDialog}
          onClose={() => setMenu(null)}
        />
      )}
      {allConflicts && <ConflictViewer priority={priority} own={own} locked={locked ? lockReason : null} onMoved={reload} onClose={() => setAllConflicts(false)} />}
      {history && <ModlistHistory locked={locked} lockReason={lockReason} onClose={() => setHistory(false)} onRestored={reload} />}
      {dialog?.kind === "metadata" ? (
        <ModMetadataEditor folder={dialog.target.folder} locked={locked} onClose={() => setDialog(null)} onSaved={reload} />
      ) : dialog?.kind === "logs" ? (
        <LogViewer onClose={() => setDialog(null)} />
      ) : dialog?.kind === "conflicts" ? (
        <ConflictViewer
          priority={priority}
          own={own}
          locked={locked ? lockReason : null}
          onMoved={reload}
          initial={dialog.target.kind === "overwrite" ? OVERWRITE : dialog.target.folder}
          onClose={() => setDialog(null)}
        />
      ) : (
        dialog && <ModDialog dialog={dialog} onClose={() => setDialog(null)} />
      )}
    </div>
  );
}

type NavItem = { key: string; title: string; color: string | null; count: number };

const CategoryNav = memo(function CategoryNav(props: {
  nav: NavItem[];
  active: string | null | undefined;
  folded: (key: string) => boolean;
  searching: boolean;
  onJump: (key: string) => void;
}) {
  const [open, setOpen] = useState<Set<string>>(loadOpenSections);
  const toggle = (name: string) => {
    const next = new Set(open);
    if (!next.delete(name)) next.add(name);
    setOpen(next);
    saveOpenSections(next);
  };
  const sections = useMemo(() => navSections(props.nav), [props.nav]);
  const item = (n: NavItem, label: string, nested: boolean) => (
    <button
      key={n.key}
      onClick={() => props.onJump(n.key)}
      title={n.title}
      className={`flex h-7 w-full items-center gap-2.5 rounded-md pr-2 text-left text-[13px] transition-colors hover:bg-raised hover:text-fg ${nested ? "pl-7" : "pl-2"} ${
        props.active === n.key ? "bg-raised text-fg" : "text-muted"
      } ${props.folded(n.key) ? "opacity-70" : ""}`}
    >
      <span className="size-2 shrink-0 rounded-full" style={{ background: n.color ?? "var(--color-faint)" }} />
      <span className="min-w-0 flex-1 truncate">{label}</span>
      <span className="font-mono text-[11px] text-muted tabular-nums">{n.count}</span>
    </button>
  );
  return (
    <nav className="py-0.5">
      {sections.map((e) => {
        if (!("section" in e)) return item(e.item, e.label, false);
        const shown = props.searching || open.has(e.section);
        const here = e.items.some((i) => i.item.key === props.active);
        return (
          <div key={`section-${e.items[0].item.key}`}>
            <button
              onClick={() => toggle(e.section)}
              aria-expanded={shown}
              className={`flex h-7 w-full items-center gap-2 rounded-md pr-2 pl-2 text-left text-[13px] font-medium transition-colors hover:bg-raised hover:text-fg ${
                here && !shown ? "bg-raised text-fg" : "text-muted"
              }`}
            >
              <ChevronRight size={14} className={`shrink-0 opacity-60 transition-transform ${shown ? "rotate-90" : ""}`} />
              <span className="flex shrink-0 gap-0.5">
                {[...new Set(e.items.map((i) => i.item.color ?? "var(--color-faint)"))].slice(0, 3).map((c) => (
                  <span key={c} className="size-2 rounded-full" style={{ background: c }} />
                ))}
              </span>
              <span className="min-w-0 flex-1 truncate">{e.section}</span>
              <span className="font-mono text-[11px] font-normal text-muted tabular-nums">{e.items.reduce((n, i) => n + i.item.count, 0)}</span>
            </button>
            {shown && e.items.map((i) => item(i.item, i.label, true))}
          </div>
        );
      })}
    </nav>
  );
});

type Item = { label: string; icon: LucideIcon; onClick: () => void; disabled?: boolean; title?: string; danger?: boolean; hint?: string };

function PageMenu({ items }: { items: Item[] }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const outside = (e: Event) => !ref.current?.contains(e.target as Node) && setOpen(false);
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    window.addEventListener("mousedown", outside);
    window.addEventListener("keydown", esc);
    return () => {
      window.removeEventListener("mousedown", outside);
      window.removeEventListener("keydown", esc);
    };
  }, [open]);
  return (
    <div ref={ref} className="relative">
      <Button size="icon" title="Ещё" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)}>
        <MoreHorizontal size={16} />
      </Button>
      {open && (
        <div role="menu" className="popover absolute top-full right-0 z-50 mt-2 w-72 p-1 shadow-lg">
          {items.map((it) => (
            <button
              key={it.label}
              role="menuitem"
              disabled={it.disabled}
              title={it.title}
              onClick={() => {
                setOpen(false);
                it.onClick();
              }}
              className="flex h-8 w-full items-center gap-2.5 rounded-md px-2.5 text-left text-[13px] text-fg outline-none hover:bg-raised focus:bg-raised disabled:cursor-not-allowed disabled:text-faint"
            >
              <it.icon size={14} className="shrink-0 opacity-80" />
              <span className="flex-1 truncate">{it.label}</span>
              {it.hint && <span className="font-mono text-[11px] text-faint">{it.hint}</span>}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function ModMenu(props: {
  menu: Menu;
  many: Target[] | null;
  byId: Map<string, BuildMod>;
  requiredByMap: Map<string, BuildMod[]>;
  switchable: (t: Target) => boolean;
  deletable: (t: Target) => boolean;
  onSwitch: (ts: Target[], enabled: boolean) => void;
  locked: boolean;
  lockReason: string;
  onDialog: (d: DialogRequest) => void;
  onClose: () => void;
}) {
  const { run, build, settings, userMods, overwrite, refreshLocalMods, openSettings, verify } = useApp(
    useShallow((s) => ({
      run: s.run,
      build: s.build,
      settings: s.settings,
      userMods: s.userMods,
      overwrite: s.overwrite,
      refreshLocalMods: s.refreshLocalMods,
      openSettings: s.openSettings,
      verify: s.verify,
    })),
  );
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ left: props.menu.x, top: props.menu.y });
  const t = props.menu.target;
  const author = !!settings?.authorMode;
  const own = !t.id || author;
  const requiredBy = t.id ? (props.requiredByMap.get(t.id) ?? EMPTY_DEPS) : EMPTY_DEPS;
  const spec = t.id ? props.byId.get(t.id) : undefined;
  const removable = own || (t.optional && t.installed && requiredBy.length === 0);
  const dialog = (kind: DialogRequest["kind"], after?: string | null) => () => props.onDialog({ kind, target: t, after });
  const repair = !!t.id && !author;
  const lock = props.locked ? props.lockReason : undefined;
  const moveTargets = t.kind === "overwrite" ? overwriteTargetMods(build?.mods ?? [], userMods ?? [], author) : [];
  const section = (userMods ?? []).filter((r) => r.kind === "separator" || r.after === null);
  const at = section.findIndex((r) => rowKey(r) === t.folder);
  const above = at > 0 ? rowKey(section[at - 1]) : USER_SEPARATOR;
  const many = props.many;
  const off = many?.filter((m) => props.switchable(m) && !m.enabled).length ?? 0;
  const on = many?.filter((m) => props.switchable(m) && m.enabled).length ?? 0;
  const gone = many?.filter(props.deletable) ?? [];
  const items: (Item | null)[] = many
    ? [
        { label: `Включить (${off})`, icon: Power, disabled: off === 0 || props.locked, title: lock, onClick: () => props.onSwitch(many, true) },
        { label: `Выключить (${on})`, icon: PowerOff, disabled: on === 0 || props.locked, title: lock, onClick: () => props.onSwitch(many, false) },
        null,
        {
          label: `Удалить (${gone.length})`,
          icon: Trash2,
          danger: true,
          disabled: gone.length === 0 || props.locked,
          title: lock ?? (gone.length < many.length ? "Основу сборки удалить нельзя" : undefined),
          onClick: () => props.onDialog({ kind: "delete", target: gone[0], many: gone }),
        },
      ]
    : t.kind === "separator"
      ? [
          { label: "Переименовать", icon: Pencil, disabled: props.locked, title: lock, onClick: dialog("rename") },
          { label: "Цвет", icon: Palette, disabled: props.locked, title: lock, onClick: dialog("color") },
          { label: "Удалить", icon: Trash2, danger: true, disabled: props.locked, title: lock, onClick: dialog("delete") },
        ]
      : t.kind === "overwrite"
        ? [
            ...(!author && activeInstance(settings)?.modpack
              ? [
                  {
                    label: "Настройки и переопределения",
                    icon: Wrench,
                    disabled: props.locked,
                    title: lock,
                    onClick: () => {
                      openSettings("tools");
                      void verify();
                    },
                  },
                ]
              : []),
            { label: "Логи игры", icon: ScrollText, onClick: dialog("logs") },
            { label: "Конфликты", icon: Layers, onClick: dialog("conflicts") },
            { label: "Открыть в проводнике", icon: FolderOpen, onClick: () => run(() => api.openFolder("overwrite")) },
            null,
            {
              label: "Перенести настройки в мод…",
              icon: FolderInput,
              disabled: props.locked || !overwrite?.keepFiles || moveTargets.length === 0,
              title:
                lock ??
                (!overwrite?.keepFiles
                  ? "В overwrite нет настроек — только кэш и логи"
                  : moveTargets.length === 0
                    ? "Нет подходящего мода для переноса"
                    : undefined),
              onClick: dialog("moveToMod"),
            },
            { label: "Сделать модом", icon: PackagePlus, disabled: props.locked, title: lock, onClick: dialog("toMod") },
            null,
            {
              label: "Очистить кэш и логи",
              icon: Eraser,
              disabled: props.locked || !overwrite?.runtimeFiles,
              title: lock ?? (!overwrite?.runtimeFiles ? "В overwrite нет кэша и логов" : undefined),
              onClick: dialog("clearRuntime"),
            },
            { label: "Очистить всё", icon: Trash2, danger: true, disabled: props.locked, title: lock, onClick: dialog("clear") },
          ]
        : [
            {
              label: "Открыть в проводнике",
              icon: FolderOpen,
              disabled: !t.installed,
              title: t.installed ? undefined : "Мод ещё не установлен",
              onClick: () => run(() => openModFolder(t)),
            },
            {
              label: "Открыть на Nexus",
              icon: ExternalLink,
              disabled: !t.nexusUrl,
              title: t.nexusUrl ?? "У мода нет страницы на Nexus",
              onClick: () => run(() => api.openUrl(t.nexusUrl!)),
            },
            { label: "Конфликты", icon: Layers, disabled: !t.installed, title: t.installed ? undefined : "Мод ещё не установлен", onClick: dialog("conflicts") },
            null,
            {
              label: "Переустановить",
              icon: RefreshCw,
              disabled: !t.installed || (repair && props.locked),
              title: !t.installed ? "Мод ещё не установлен" : repair && props.locked ? props.lockReason : undefined,
              onClick: dialog("reinstall"),
            },
            {
              label: "Переименовать",
              icon: Pencil,
              disabled: !own || props.locked,
              title: !own ? "Мод сборки можно только выключить" : props.locked ? props.lockReason : undefined,
              onClick: dialog("rename"),
            },
            ...(author && t.installed && (t.id || !activeInstance(settings)?.modpack)
              ? [{ label: "Метаданные и зависимости", icon: Pencil, disabled: props.locked, title: lock, onClick: dialog("metadata") }]
              : []),
            ...(spec?.requires ?? []).map((id) => {
              const dep = props.byId.get(id);
              return { label: `Обязательный мод: ${dep?.title ?? dep?.name ?? id}`, icon: Lock, disabled: true, onClick: () => {} };
            }),
            ...requiredBy.map((m) => ({ label: `Нужен: ${m.title ?? m.name}`, icon: Lock, disabled: true, onClick: () => {} })),
            ...(author && t.id && t.published
              ? [
                  {
                    label: "Вернуть опубликованную версию",
                    icon: History,
                    disabled: props.locked,
                    title: props.locked ? props.lockReason : "Мод скачается с GitHub в том виде, в каком вышел в установленной версии сборки",
                    onClick: dialog("rollback"),
                  },
                ]
              : []),
            ...(t.buildId
              ? [
                  {
                    label: "Вернуть версию сборки",
                    icon: Undo2,
                    disabled: props.locked,
                    title: props.locked ? props.lockReason : "Версия сборки скачается со следующим обновлением и заменит вашу",
                    onClick: () =>
                      void run(async () => {
                        await api.restoreBuildMod(t.buildId!);
                        await refreshLocalMods();
                      }),
                  },
                ]
              : []),
            t.removed
              ? {
                  label: "Вернуть в сборку",
                  icon: Undo2,
                  disabled: props.locked,
                  title: props.locked ? props.lockReason : "Мод установится со следующим обновлением сборки",
                  onClick: () =>
                    void run(async () => {
                      await api.restoreBuildMod(t.id!);
                      await refreshLocalMods();
                    }),
                }
              : {
                  label: "Удалить",
                  icon: Trash2,
                  danger: true,
                  disabled: !removable || props.locked,
                  title: !removable
                    ? t.installed
                      ? "Основа сборки: от этого мода зависят другие, удалить его нельзя"
                      : "Мод ещё не установлен"
                    : props.locked
                      ? props.lockReason
                      : undefined,
                  onClick: dialog("delete"),
                },
            ...(t.id || at < 0
              ? []
              : [null, { label: "Разделитель над модом", icon: SeparatorHorizontal, disabled: props.locked, title: lock, onClick: dialog("separator", above) }]),
            ...(t.needs.length > 0 ? [null] : []),
            ...t.needs.map((n) => ({
              label: `Nexus: ${n.name}${n.disabled ? " — выключен" : ""}`,
              icon: ExternalLink,
              disabled: !n.url,
              title: [n.disabled && `Включите «${n.disabled}»`, n.notes, n.url].filter(Boolean).join("\n") || undefined,
              onClick: () => run(() => api.openUrl(n.url)),
            })),
          ];

  useLayoutEffect(() => {
    const r = ref.current!.getBoundingClientRect();
    setPos({
      left: Math.max(8, Math.min(props.menu.x, window.innerWidth - r.width - 8)),
      top: props.menu.y + r.height > window.innerHeight - 8 ? Math.max(8, props.menu.y - r.height) : props.menu.y,
    });
    ref.current!.querySelector<HTMLButtonElement>("button:not(:disabled)")?.focus();
  }, [props.menu]);

  useEffect(() => {
    const outside = (e: Event) => !ref.current?.contains(e.target as Node) && props.onClose();
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") props.onClose();
      if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
      e.preventDefault();
      const buttons = [...ref.current!.querySelectorAll<HTMLButtonElement>("button:not(:disabled)")];
      const atIdx = buttons.indexOf(document.activeElement as HTMLButtonElement);
      buttons[(atIdx + (e.key === "ArrowDown" ? 1 : buttons.length - 1)) % buttons.length]?.focus();
    };
    window.addEventListener("mousedown", outside);
    window.addEventListener("contextmenu", outside, true);
    window.addEventListener("scroll", props.onClose, true);
    window.addEventListener("resize", props.onClose);
    window.addEventListener("blur", props.onClose);
    window.addEventListener("keydown", key);
    return () => {
      window.removeEventListener("mousedown", outside);
      window.removeEventListener("contextmenu", outside, true);
      window.removeEventListener("scroll", props.onClose, true);
      window.removeEventListener("resize", props.onClose);
      window.removeEventListener("blur", props.onClose);
      window.removeEventListener("keydown", key);
    };
  }, [props.onClose]);

  return (
    <div
      ref={ref}
      role="menu"
      style={pos}
      onContextMenu={(e) => e.preventDefault()}
      className="popover fixed z-50 w-60 p-1 shadow-lg"
    >
      <div className="truncate px-3.5 pt-1 pb-2 text-[12px] font-semibold text-muted">
        {many ? `Выбрано: ${many.length} ${plural(many.length, "мод", "мода", "модов")}` : t.label}
      </div>
      {items.map((it, i) =>
        it === null ? (
          <div key={i} className="my-1.5 border-t border-line" />
        ) : (
          <button
            key={`${i}-${it.label}`}
            role="menuitem"
            disabled={it.disabled}
            title={it.title}
            onClick={() => {
              props.onClose();
              it.onClick();
            }}
            className={`flex h-8 w-full items-center gap-2.5 rounded-md px-2.5 text-left text-[13px] transition-colors outline-none disabled:cursor-not-allowed disabled:text-faint ${
              it.danger ? "text-bad hover:bg-bad/10 focus:bg-bad/10" : "text-fg hover:bg-raised focus:bg-raised"
            }`}
          >
            <it.icon size={14} className="shrink-0 opacity-80" />
            <span className="truncate">{it.label}</span>
          </button>
        ),
      )}
    </div>
  );
}

function ModDialog({ dialog, onClose }: { dialog: DialogRequest; onClose: () => void }) {
  const { run, build, settings, status, userMods, overwrite, refreshUserMods, refreshLocalMods, startRepair, startRollback } = useApp(
    useShallow((s) => ({
      run: s.run,
      build: s.build,
      settings: s.settings,
      status: s.status,
      userMods: s.userMods,
      overwrite: s.overwrite,
      refreshUserMods: s.refreshUserMods,
      refreshLocalMods: s.refreshLocalMods,
      startRepair: s.startRepair,
      startRollback: s.startRollback,
    })),
  );
  const t = dialog.target;
  const initial = { rename: t.kind === "separator" ? t.label : t.folder, separator: "", toMod: "Overwrite" }[dialog.kind as string] ?? "";
  const moveTargets = useMemo(
    () => (dialog.kind === "moveToMod" ? overwriteTargetMods(build?.mods ?? [], userMods ?? [], !!settings?.authorMode) : []),
    [dialog.kind, build?.mods, userMods, settings?.authorMode],
  );
  const [name, setName] = useState(initial);
  const [targetMod, setTargetMod] = useState(() => moveTargets[0]?.folder ?? "");
  const [color, setColor] = useState(t.color ?? "#3cf2a0");
  const [keepSettings, setKeepSettings] = useState(false);
  const repair = !!t.id && !settings?.authorMode;
  const selectedTarget = targetMod || moveTargets[0]?.folder || "";

  const act = (action: () => Promise<unknown>) => {
    onClose();
    void run(async () => {
      await action();
      if (t.id || t.kind === "separator") await refreshLocalMods();
      else await refreshUserMods();
    });
  };
  const newName = name.trim();
  const named = dialog.kind === "rename" || dialog.kind === "separator" || dialog.kind === "toMod";
  const submit = () => {
    if (!newName || newName === initial) return;
    if (dialog.kind === "rename") act(() => api.renameMod(t.folder, newName));
    if (dialog.kind === "separator") act(() => api.addSeparator(newName, dialog.after ?? null));
    if (dialog.kind === "toMod") act(() => api.overwriteToMod(newName));
  };
  const nameInput = (
    <input
      autoFocus
      value={name}
      onChange={(e) => setName(e.target.value)}
      onFocus={(e) => e.target.select()}
      onKeyDown={(e) => e.key === "Enter" && submit()}
      placeholder={dialog.kind === "separator" ? "Название разделителя" : undefined}
      spellCheck={false}
      className="h-9 w-full rounded-control border border-input bg-input/32 px-3 text-sm text-fg outline-none placeholder:text-faint focus:border-accent/64 focus:ring-2 focus:ring-accent/16"
    />
  );

  const view: Record<Exclude<DialogRequest["kind"], "logs" | "metadata" | "conflicts">, { title: string; body: ReactNode; confirm: string; danger?: boolean; ok: () => void }> = {
    delete:
      t.kind === "separator"
        ? {
            title: "Удалить разделитель?",
            body: <p>Моды под ним останутся на своих местах.</p>,
            confirm: "Удалить",
            danger: true,
            ok: () => act(() => api.deleteMod(t.folder)),
          }
        : repair
          ? {
              title: "Удалить мод сборки?",
              body: (
                <p>
                  Папка мода удалится с диска, мод пропадёт из списка, и обновления сборки его не вернут. Пока лаунчер открыт, это
                  можно отменить через Ctrl+Z, а позже — вернуть через «Вернуть в сборку» в меню мода. Если от мода зависят другие,
                  удалите или выключите и их.
                </p>
              ),
              confirm: "Удалить",
              danger: true,
              ok: () => act(() => api.removeBuildMod(t.id!)),
            }
          : {
              title: "Удалить мод?",
              body: (
                <p>
                  Папка мода удалится с диска вместе со всеми файлами, мод пропадёт из списка во всех профилях. Пока лаунчер открыт,
                  удаление можно отменить через Ctrl+Z.
                </p>
              ),
              confirm: "Удалить",
              danger: true,
              ok: () => act(() => api.deleteMod(t.folder)),
            },
    reinstall: {
      title: "Переустановить мод?",
      body: repair ? (
        <p>Мод скачается заново из сборки. Изменённые вами файлы настроек сохранятся.</p>
      ) : (
        <p>Мод установится заново из своего архива в загрузках Mod Organizer 2. Файлы мода заменятся целиком, место в списке и включённость сохранятся.</p>
      ),
      confirm: "Переустановить",
      ok: () => {
        if (!repair) return act(() => api.reinstallMod(t.folder));
        onClose();
        void startRepair([t.id!], false, false);
      },
    },
    rollback: {
      title: "Вернуть опубликованную версию?",
      body: (
        <>
          <p>
            Файлы мода заменятся версией из сборки {status?.installedVersion ?? ""}, скачанной с GitHub: ваши правки и обновления
            с Nexus пропадут. Название папки, место в списке и включённость останутся.
          </p>
          <label className="flex cursor-pointer items-start gap-2.5">
            <Checkbox checked={keepSettings} onChange={(v) => setKeepSettings(v)} className="mt-0.5" />
            <span>Оставить мои файлы настроек мода. Иначе вернутся и настройки, с которыми мод вышел.</span>
          </label>
        </>
      ),
      confirm: "Вернуть",
      danger: true,
      ok: () => {
        onClose();
        void startRollback(t.id!, t.folder, keepSettings);
      },
    },
    rename: { title: t.kind === "separator" ? "Переименовать разделитель" : "Переименовать мод", body: t.kind === "separator" ? <>{nameInput}{SEPARATOR_HINT}</> : nameInput, confirm: "Переименовать", ok: submit },
    separator: { title: "Новый разделитель", body: <>{nameInput}{SEPARATOR_HINT}</>, confirm: "Добавить", ok: submit },
    toMod: {
      title: "Сделать модом",
      body: (
        <>
          <p>Файлы из overwrite станут отдельным модом в конце вашего списка: их можно будет выключить или удалить как обычный мод.</p>
          {nameInput}
        </>
      ),
      confirm: "Создать мод",
      ok: submit,
    },
    moveToMod: {
      title: "Перенести настройки в мод",
      body: (
        <>
          <p>
            Перенесутся только настройки и пользовательские файлы (
            {overwrite?.keepFiles ?? 0} {plural(overwrite?.keepFiles ?? 0, "файл", "файла", "файлов")} ·{" "}
            {formatBytes(overwrite?.keepSize ?? 0)}). Кэш и логи останутся в overwrite, существующие файлы в выбранном моде обновятся.
          </p>
          <select
            autoFocus
            value={selectedTarget}
            onChange={(e) => setTargetMod(e.target.value)}
            className="h-9 w-full rounded-control border border-input bg-input/32 px-3 text-sm text-fg outline-none focus:border-accent/64 focus:ring-2 focus:ring-accent/16"
          >
            {moveTargets.map((m) => (
              <option key={m.folder} value={m.folder} className="bg-surface text-fg">
                {m.label}
              </option>
            ))}
          </select>
          {overwrite && overwrite.keepSample.length > 0 && (
            <div className="space-y-1">
              <p className="max-h-40 overflow-y-auto break-all font-mono text-xs text-faint whitespace-pre-line">
                {overwrite.keepSample.join("\n")}
              </p>
              {overwrite.keepFiles > overwrite.keepSample.length && (
                <p className="text-xs text-faint">И ещё {overwrite.keepFiles - overwrite.keepSample.length}</p>
              )}
            </div>
          )}
        </>
      ),
      confirm: "Перенести",
      ok: () => {
        if (!selectedTarget) return;
        onClose();
        void run(async () => {
          await api.moveOverwriteToMod(selectedTarget);
          await refreshLocalMods();
        });
      },
    },
    clearRuntime: {
      title: "Очистить кэш и логи?",
      body: (
        <p>
          Удалятся только временные файлы игры и фреймворков ({overwrite?.runtimeFiles ?? 0}{" "}
          {plural(overwrite?.runtimeFiles ?? 0, "файл", "файла", "файлов")} · {formatBytes(overwrite?.runtimeSize ?? 0)}):
          кэши, логи и modlist.txt. Настройки модов в overwrite останутся на месте.
        </p>
      ),
      confirm: "Очистить кэш",
      ok: () => act(() => api.clearOverwriteRuntime()),
    },
    clear: {
      title: "Очистить весь overwrite?",
      body: (
        <>
          <p>
            Удалятся все файлы из overwrite, включая кэш, логи и настройки модов. Отменить это нельзя.
          </p>
          {overwrite && overwrite.keepFiles > 0 && (
            <div className="space-y-1.5 rounded-lg border border-warn/30 bg-warn/10 p-3 text-xs text-warn">
              <p>
                Будет удалено {overwrite.keepFiles} {plural(overwrite.keepFiles, "файл", "файла", "файлов")} настроек (
                {formatBytes(overwrite.keepSize)}). Если они нужны, сначала перенесите их в мод или очистите только кэш и логи.
              </p>
              <p className="max-h-32 overflow-y-auto break-all font-mono text-[11px] opacity-90 whitespace-pre-line">
                {overwrite.keepSample.join("\n")}
              </p>
              {overwrite.keepFiles > overwrite.keepSample.length && (
                <p className="opacity-80">И ещё {overwrite.keepFiles - overwrite.keepSample.length}</p>
              )}
            </div>
          )}
        </>
      ),
      confirm: "Очистить всё",
      danger: true,
      ok: () => act(() => api.clearOverwrite()),
    },
    color: {
      title: "Цвет разделителя",
      body: (
        <div className="flex items-center gap-3">
          <input type="color" value={color} onChange={(e) => setColor(e.target.value)} className="h-9 w-14 cursor-pointer rounded-lg bg-raised" />
          <span className="font-mono text-xs">{color}</span>
          {t.color && (
            <button onClick={() => act(() => api.setSeparatorColor(t.folder, null))} className="ml-auto text-[13px] text-muted hover:text-fg">
              Убрать цвет
            </button>
          )}
        </div>
      ),
      confirm: "Сохранить",
      ok: () => act(() => api.setSeparatorColor(t.folder, color)),
    },
  };
  const many = dialog.many && dialog.many.length > 1 ? dialog.many : null;
  if (many) {
    const fromBuild = (m: Target) => !!m.id && !settings?.authorMode;
    view.delete = {
      title: `Удалить ${many.length} ${plural(many.length, "мод", "мода", "модов")}?`,
      body: (
        <>
          <p>
            Папки модов удалятся с диска. Пока лаунчер открыт, удаление можно отменить одним нажатием Ctrl+Z.
          </p>
          <p className="max-h-40 overflow-y-auto font-mono text-xs text-faint">{many.map((m) => m.label).join("\n")}</p>
        </>
      ),
      confirm: "Удалить",
      danger: true,
      ok: () => {
        onClose();
        void run(async () => {
          await api.deleteMods(many.map((m) => ({ id: fromBuild(m) ? m.id : null, folder: m.folder, label: m.label })));
          await refreshLocalMods();
        });
      },
    };
  }
  const v = view[dialog.kind as Exclude<DialogRequest["kind"], "logs" | "metadata" | "conflicts">];

  return (
    <Dialog onClose={onClose} className="max-w-md">
      <div className="flex h-14 shrink-0 items-center gap-3 border-b border-line px-5">
        <div className="min-w-0 flex-1">
          <div className="text-sm font-semibold">{v.title}</div>
          <div className="truncate text-xs text-muted">{t.label}</div>
        </div>
        <DialogClose onClick={onClose} label="Отмена" />
      </div>
      <div className="space-y-2 px-5 py-4 text-[13px] text-muted">{v.body}</div>
      <div className="flex justify-end gap-2 border-t border-line px-5 py-3">
        <Button variant="ghost" onClick={onClose}>
          Отмена
        </Button>
        <Button
          variant={v.danger ? "danger" : "primary"}
          autoFocus={!named && dialog.kind !== "moveToMod"}
          disabled={
            (named && (!newName || newName === initial)) ||
            (dialog.kind === "moveToMod" && (!selectedTarget || !overwrite?.keepFiles))
          }
          onClick={v.ok}
        >
          {v.confirm}
        </Button>
      </div>
    </Dialog>
  );
}

const ModBadge = memo(function ModBadge({
  children,
  tone,
  icon: Icon,
  title,
}: {
  children?: string;
  tone: "outline" | "success" | "secondary" | "warning";
  icon?: LucideIcon;
  title?: string;
}) {
  return (
    <Badge variant={tone} title={title} role={children ? undefined : "img"} aria-label={children ? undefined : title}>
      {Icon && <Icon aria-hidden />}
      {children}
    </Badge>
  );
});

const NeedsBadge = memo(function NeedsBadge({ needs }: { needs?: Need[] }) {
  const missing = (needs ?? EMPTY_NEEDS).filter((n) => n.modId !== null);
  if (missing.length === 0) return null;
  const lines = missing.map((n) => (n.disabled ? `${n.name} — выключен` : `${n.name} — не установлен`));
  return (
    <ModBadge
      tone="outline"
      icon={Info}
      title={`Nexus: ${missing.length} ${plural(missing.length, "подсказка", "подсказки", "подсказок")}. Указано на странице Nexus (может относиться к другим вариантам установки):\n${lines.join("\n")}\n\nЭто подсказки, а не подтверждённые зависимости сборки. Ссылки — в меню мода`}
    >
      {String(missing.length)}
    </ModBadge>
  );
});

type NexusUpdate = { version: string | null; url: string; row: ModUpdateRow };

const startNexusUpdate = (update: NexusUpdate, account: { premium: boolean } | null) =>
  account ? startModUpdates([update.row], account.premium) : api.openUrl(update.url);

const TOOLTIP_WIDTH = 288;

const VersionCell = memo(function VersionCell({ version, update }: { version: string | null; update?: NexusUpdate }) {
  const run = useApp((s) => s.run);
  const account = useApp((s) => s.nexus?.account ?? null);
  const [tip, setTip] = useState<{ left: number; top: number } | null>(null);
  useEffect(() => {
    if (!tip) return;
    const hide = () => setTip(null);
    window.addEventListener("scroll", hide, true);
    return () => window.removeEventListener("scroll", hide, true);
  }, [tip]);
  if (!update) return <div className="truncate font-mono text-xs text-muted tabular-nums">{version ?? "—"}</div>;
  const show = (e: { currentTarget: HTMLElement }) => {
    const r = e.currentTarget.getBoundingClientRect();
    setTip({ left: Math.max(8, Math.min(r.left, window.innerWidth - TOOLTIP_WIDTH - 8)), top: r.bottom + 6 });
  };
  return (
    <div className="truncate" onClick={(e) => e.stopPropagation()}>
      <Badge
        render={<button type="button" />}
        variant="warning"
        onClick={() => run(() => startNexusUpdate(update, account))}
        onMouseEnter={show}
        onMouseLeave={() => setTip(null)}
        onFocus={show}
        onBlur={() => setTip(null)}
        aria-label={`Новая версия на Nexus: ${update.version ?? "без номера"}`}
        className="font-mono tabular-nums"
      >
        {version ?? "—"}
      </Badge>
      {tip && (
        <div role="tooltip" style={tip} className="popover pointer-events-none fixed z-50 w-72 px-3.5 py-2.5 shadow-2xl">
          <div className="flex items-center gap-2 text-[13px]">
            <span className="text-muted">Новая версия</span>
            <span className="font-mono text-xs text-warn tabular-nums">{update.version ?? "без номера"}</span>
          </div>
          <div className="mt-1 flex items-center gap-1.5 text-[11px] text-faint">
            {account ? <Download size={11} /> : <ExternalLink size={11} />}
            {account ? "Нажмите, чтобы скачать и поставить вместо старой" : "Нажмите, чтобы открыть на Nexus Mods"}
          </div>
        </div>
      )}
    </div>
  );
});

function rowTone(selected: boolean, active: boolean): string {
  return selected ? "bg-accent/10 hover:bg-accent/15" : active ? "bg-raised/50" : "hover:bg-raised/50";
}

const BuildModRow = memo(function BuildModRow(props: {
  mod: BuildMod;
  author: boolean;
  priority?: number;
  update?: NexusUpdate;
  needs?: Need[];
  byId: Map<string, BuildMod>;
  requiredBy: BuildMod[];
  missingDep: boolean;
  installedVersion: string | null;
  lastTo: string | null;
  locked: boolean;
  lockReason: string;
  active: boolean;
  selected: boolean;
  onSelect: (e: MouseEvent, folder: string) => void;
  onContext: (e: MouseEvent, folder: string) => void;
  onMenu: (folder: string, x: number, y: number) => void;
  onPress: (e: React.PointerEvent, folder: string) => void;
  onToggle: (id: string, enabled: boolean) => void;
}) {
  const m = props.mod;
  const depReason =
    props.requiredBy.length > 0
      ? `Нужен включённым модам: ${props.requiredBy.map((d) => d.title ?? d.name).join(", ")}`
      : undefined;
  const requiresTitle =
    m.requires.length > 0
      ? `Обязательные моды: ${m.requires.map((id) => props.byId.get(id)?.title ?? props.byId.get(id)?.name ?? id).join(", ")}`
      : undefined;
  const handleMenu = useCallback((x: number, y: number) => props.onMenu(m.name, x, y), [props.onMenu, m.name]);

  return (
    <div
      data-row={m.name}
      onPointerDown={props.author ? (e) => props.onPress(e, m.name) : undefined}
      onClick={(e) => props.onSelect(e, m.name)}
      onContextMenu={(e) => props.onContext(e, m.name)}
      className={`${ROW_GRID} group/row h-10 cursor-pointer border-b border-line/60 ${rowTone(props.selected, props.active)}`}
    >
      <PriorityCell n={props.priority} />
      <div className="min-w-0 pr-2">
        <div className="flex min-w-0 items-center gap-2">
          <span title={m.description ?? undefined} className={`truncate ${m.enabled && !m.removed ? "" : "text-faint"}`}>
            {m.title ?? m.name}
          </span>
          <span className="flex shrink-0 items-center gap-1">
            {m.removed && <ModBadge tone="outline" icon={Trash2} title="Вы удалили этот мод: обновления сборки его не вернут" />}
            {m.recent && props.lastTo && (
              <ModBadge tone="success" icon={m.recent === "added" ? Plus : ArrowUp} title={`${m.recent === "added" ? "Добавлен" : "Обновлён"} в версии ${props.lastTo}`} />
            )}
            {m.outdated && <ModBadge tone="secondary" icon={ArrowUp} title="Обновится со следующим обновлением сборки" />}
            {m.damaged && !m.outdated && (
              <ModBadge tone="secondary" icon={Wrench} title="Восстановится: проверка нашла изменённые или удалённые файлы" />
            )}
            {!m.installed && !m.removed && (m.enabled || !m.optional) && props.installedVersion && (
              <ModBadge tone="secondary" icon={Plus} title="Новый: установится со следующим обновлением сборки" />
            )}
            {!m.installed && !m.removed && !m.enabled && m.optional && props.installedVersion && (
              <ModBadge tone="outline" icon={Download} title="Не скачан: включите, чтобы загрузить" />
            )}
            {requiresTitle && <ModBadge tone="outline" icon={Link2} title={requiresTitle}>{String(m.requires.length)}</ModBadge>}
            {depReason && <ModBadge tone="outline" icon={Anchor} title={depReason} />}
            {props.missingDep && (
              <ModBadge tone="warning" icon={TriangleAlert} title="Обязательный мод выключен или отсутствует">
                нет зависимости
              </ModBadge>
            )}
            <NeedsBadge needs={props.needs} />
          </span>
        </div>
      </div>
      <VersionCell version={m.version} update={props.update} />
      <div className="pr-5">
        <div className="flex items-center justify-end gap-1" onClick={(e) => e.stopPropagation()} onPointerDown={(e) => e.stopPropagation()}>
          {(props.author
            ? m.installed
            : m.optional && props.requiredBy.length === 0 && (m.installed || (!m.removed && !!props.installedVersion))) && (
            <Switch
              checked={m.installed && m.enabled}
              disabled={props.locked}
              title={
                props.locked
                  ? props.lockReason
                  : !m.installed
                    ? "Скачать и включить мод"
                    : m.enabled
                      ? "Выключить мод"
                      : "Включить мод"
              }
              onChange={(v) => props.onToggle(m.id, v)}
            />
          )}
          {m.installed && !props.author && (!m.optional || props.requiredBy.length > 0) && (
            <span
              className="mr-1 inline-flex h-[18px] w-8 items-center justify-center text-faint"
              title={!m.optional ? "Обязательный мод: отмечен автором как основа сборки" : depReason}
            >
              <Lock size={14} />
            </span>
          )}
          <MenuButton onOpen={handleMenu} />
        </div>
      </div>
    </div>
  );
});

const UserModRow = memo(function UserModRow(props: {
  row: UserMod;
  priority?: number;
  update?: NexusUpdate;
  needs?: Need[];
  locked: boolean;
  lockReason: string;
  active: boolean;
  selected: boolean;
  onSelect: (e: MouseEvent, folder: string) => void;
  onContext: (e: MouseEvent, folder: string) => void;
  onMenu: (folder: string, x: number, y: number) => void;
  onPress: (e: React.PointerEvent, folder: string) => void;
}) {
  const run = useApp((s) => s.run);
  const refreshUserMods = useApp((s) => s.refreshUserMods);
  const r = props.row;
  const toggle = useCallback(
    (enabled: boolean) =>
      run(async () => {
        await api.setUserModEnabled(r.name, enabled);
        await refreshUserMods();
      }),
    [run, refreshUserMods, r.name],
  );
  const handleMenu = useCallback((x: number, y: number) => props.onMenu(r.name, x, y), [props.onMenu, r.name]);

  return (
    <div
      data-row={r.name}
      onPointerDown={(e) => props.onPress(e, r.name)}
      onClick={(e) => props.onSelect(e, r.name)}
      onContextMenu={(e) => props.onContext(e, r.name)}
      className={`${ROW_GRID} group/row h-10 cursor-pointer border-b border-line/60 ${rowTone(props.selected, props.active)}`}
    >
      <PriorityCell n={props.priority} />
      <div className="min-w-0 pr-2">
        <div className="flex min-w-0 items-center gap-2">
          <span className={`truncate ${r.enabled ? "" : "text-faint"}`}>{r.name}</span>
          <span className="flex shrink-0 items-center gap-1">
            {r.buildId && (
              <ModBadge tone="success" icon={UserRound} title="Своя версия мода сборки: обновления сборки её не трогают. Вернуть версию сборки — в меню мода" />
            )}
            <NeedsBadge needs={props.needs} />
          </span>
        </div>
      </div>
      <VersionCell version={r.version} update={props.update} />
      <div className="pr-5">
        <div className="flex items-center justify-end gap-1" onClick={(e) => e.stopPropagation()} onPointerDown={(e) => e.stopPropagation()}>
          <Switch
            checked={r.enabled}
            disabled={props.locked}
            title={props.locked ? props.lockReason : r.enabled ? "Выключить мод" : "Включить мод"}
            onChange={toggle}
          />
          <MenuButton onOpen={handleMenu} />
        </div>
      </div>
    </div>
  );
});

const SeparatorRow = memo(function SeparatorRow(props: {
  title: string;
  color: string | null;
  count: number;
  open: boolean;
  onToggle: () => void;
  hint?: string;
  active?: boolean;
  onMenu?: (x: number, y: number) => void;
  onPress?: (e: React.PointerEvent) => void;
}) {
  const onMenu = props.onMenu;
  const tint = { "--sep": props.color ?? "var(--color-faint)" } as React.CSSProperties;
  return (
    <div
      style={tint}
      onPointerDown={props.onPress}
      onContextMenu={
        onMenu &&
        ((e) => {
          e.preventDefault();
          onMenu(e.clientX, e.clientY);
        })
      }
      className={`group/sep flex h-8 items-center border-b border-line bg-[color-mix(in_srgb,var(--sep)_10%,var(--color-surface))] pr-5 shadow-[inset_3px_0_0_var(--sep)] transition-[filter] hover:brightness-125 ${props.active ? "brightness-125" : ""}`}
    >
      <button
        onClick={props.onToggle}
        aria-expanded={props.open}
        className="flex h-full min-w-0 flex-1 items-center gap-2 pl-4 text-left text-[13px] font-semibold text-fg"
      >
        <ChevronRight size={14} className={`shrink-0 text-muted transition-transform ${props.open ? "rotate-90" : ""}`} />
        <span className="truncate">{props.title}</span>
        <Badge variant="secondary" size="sm" className="font-mono tabular-nums">{props.count}</Badge>
        {props.hint && <span className="truncate text-[12px] font-normal text-faint">{props.hint}</span>}
      </button>
      {onMenu && (
        <span onPointerDown={(e) => e.stopPropagation()}>
          <MenuButton onOpen={onMenu} />
        </span>
      )}
    </div>
  );
});

const SEPARATOR_HINT = (
  <p className="text-[12px] text-muted">
    «02 - Fixes - Engine» попадёт в раздел «Fixes» в сайдбаре вместе с соседними разделителями этого раздела. Номер в
    начале держит порядок в MO2 и в сайдбаре не показывается.
  </p>
);

const PRIORITY_HINT =
  "Порядок, в котором Mod Organizer 2 подключает моды. Если два мода меняют один и тот же файл, побеждает тот, что ниже в списке (с большим номером). Ваши моды всегда ниже сборки.";

function PriorityCell({ n }: { n?: number }) {
  return <div className="pl-5 font-mono text-[11px] text-faint tabular-nums">{n ?? ""}</div>;
}

const COLLAPSED_KEYS: Record<ModsView, string> = { order: "mods.collapsed", overview: "mods.overview.collapsed" };
const DEFAULT_COLLAPSED: Record<ModsView, string[]> = { order: [], overview: [CORE_KEY] };

function loadCollapsed(view: ModsView): Set<string> {
  try {
    return new Set(JSON.parse(localStorage.getItem(COLLAPSED_KEYS[view]) ?? "null") ?? DEFAULT_COLLAPSED[view]);
  } catch {
    return new Set(DEFAULT_COLLAPSED[view]);
  }
}

function saveCollapsed(view: ModsView, titles: Set<string>) {
  try {
    localStorage.setItem(COLLAPSED_KEYS[view], JSON.stringify([...titles]));
  } catch {
  }
}

const SECTIONS_KEY = "mods.sections";

function loadOpenSections(): Set<string> {
  try {
    return new Set(JSON.parse(localStorage.getItem(SECTIONS_KEY) ?? "[]") as string[]);
  } catch {
    return new Set();
  }
}

function saveOpenSections(names: Set<string>) {
  try {
    localStorage.setItem(SECTIONS_KEY, JSON.stringify([...names]));
  } catch {
  }
}

type NavEntry = { item: NavItem; label: string } | { section: string; items: { item: NavItem; label: string }[] };

function navSections(nav: NavItem[]): NavEntry[] {
  const out: NavEntry[] = [];
  for (const item of nav) {
    const { area: section, name } = sectionTitle(item.title);
    const last = out[out.length - 1];
    if (!section) out.push({ item, label: name });
    else if (last && "section" in last && last.section === section) last.items.push({ item, label: name });
    else out.push({ section, items: [{ item, label: name }] });
  }
  return out.map((e) => ("section" in e && e.items.length === 1 ? { item: e.items[0].item, label: `${e.section} · ${e.items[0].label}` } : e));
}

const SKELETON_GROUPS = [
  { title: "w-28", rows: ["w-2/5", "w-1/3", "w-1/2", "w-1/4"] },
  { title: "w-20", rows: ["w-1/3", "w-3/5", "w-2/5"] },
  { title: "w-32", rows: ["w-1/2", "w-1/4", "w-2/5", "w-1/3", "w-3/5"] },
];

function ModsSkeleton() {
  return (
    <div role="status" aria-label="Загрузка списка модов…" className="flex h-full flex-col">
      <Slot name="toolbar">
        <Skeleton className="h-9 w-48 rounded-lg" />
        <Skeleton className="h-9 w-72 rounded-lg" />
      </Slot>
      <div className="flex items-center justify-between px-6 pt-1 pb-2">
        <Skeleton className="h-8 w-72 rounded-control" />
        <Skeleton className="h-8 w-40 rounded-control" />
      </div>
      <div className="min-h-0 flex-1 overflow-hidden border-t border-line">
        <div className="flex h-9 items-center gap-6 border-b border-line pl-5">
          <Skeleton shape="pill" className="h-2.5 w-3" />
          <Skeleton shape="pill" className="h-2.5 w-20" />
        </div>
        {SKELETON_GROUPS.map((g, i) => (
          <div key={i}>
            <div className="flex h-8 items-center gap-2 border-b border-line bg-surface pl-4">
              <Skeleton className="size-3.5" />
              <Skeleton shape="pill" className={`h-3 ${g.title}`} />
              <Skeleton className="h-4 w-6 rounded-md" />
            </div>
            {g.rows.map((w, j) => (
              <div key={j} className="flex h-10 items-center border-b border-line/60 pr-5 pl-5">
                <Skeleton shape="pill" className="h-2.5 w-4" />
                <div className="ml-7 min-w-0 flex-1">
                  <Skeleton shape="pill" className={`h-3 ${w}`} />
                </div>
                <Skeleton shape="pill" className="h-2.5 w-14" />
                <div className="flex w-24 items-center justify-end gap-2">
                  <Skeleton shape="pill" className="h-[18px] w-8" />
                  <Skeleton className="size-5" />
                </div>
              </div>
            ))}
          </div>
        ))}
      </div>
    </div>
  );
}

function NoInstance() {
  const { settings, games } = useApp(useShallow((s) => ({ settings: s.settings, games: s.games })));
  const game = games?.games.find((g) => g.id === settings?.activeGame);
  if (!game || !settings) return null;
  return (
    <div className="mx-auto max-w-2xl py-10">
      <div className="flex flex-col items-center text-center">
        <GameCover game={game} className="mb-4 h-24 w-18 text-xl" />
        <h1 className="text-base font-semibold">Для {game.name} ещё нет Mod Organizer 2</h1>
        <p className="mt-1 text-[13px] text-muted">
          {game.dir ? `Игра найдена: ${game.dir}` : "Игра не найдена: укажите её папку в настройках, без неё MO2 не запустит игру."}
        </p>
      </div>
      <div className="panel mt-6">
        <InstanceSetup key={game.id} modpack={game.modpack} />
      </div>
    </div>
  );
}
