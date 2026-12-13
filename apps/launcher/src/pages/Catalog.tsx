import {
  ArrowLeft,
  Check,
  Download,
  ExternalLink,
  Languages,
  Layers,
  Loader2,
  PackagePlus,
  Search,
  ThumbsUp,
  TriangleAlert,
  X,
} from "lucide-react";
import { memo, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useShallow } from "zustand/react/shallow";
import {
  api,
  autoInstallMode,
  type CatalogDetails,
  type CatalogFacets,
  type CatalogFile,
  type CatalogMod,
  type CatalogPeriod,
  type CatalogRequirement,
  type CatalogSort,
  type DownloadItem,
  type Facet,
  type FileDownload,
  type NexusJob,
  type WebDownloadItem,
} from "../api";
import { Badge } from "../components/Badge";
import { BBCode } from "../components/BBCode";
import { BetaBadge } from "../components/BetaBadge";
import { Button } from "../components/Button";
import { Checkbox } from "../components/Checkbox";
import { Dialog, DialogClose } from "../components/Dialog";
import { PageTitle } from "../components/PageTitle";
import { SegmentedGroup, SegmentedItem } from "../components/SegmentedControl";
import { Skeleton } from "../components/Skeleton";
import { Slot } from "../components/Slot";
import {
  activePreset,
  buildInstalledIndex,
  CATALOG_PRESETS,
  compactCount,
  DEFAULT_PRESET,
  downloadWay,
  fileDownloadUrl,
  fileSize,
  filtersActive,
  findActiveJob,
  findDownloadedFile,
  installedModState,
  launcherLanguage,
  loadCatalogBatch,
  modDisplayDate,
  NO_FILTERS,
  parseCatalogModInput,
  presetById,
  primaryFile,
  toggleTag,
  type CatalogFeed,
  type CatalogFilters,
  type InstalledState,
} from "../catalog";
import { formatBytes, plural } from "../format";
import { useApp } from "../store";

const PERIODS: [CatalogPeriod | null, string][] = [
  [null, "За всё время"],
  ["day", "24 часа"],
  ["week", "Неделя"],
  ["month", "Месяц"],
  ["year", "Год"],
];

const TAGS_SHOWN = 16;

const SEARCH_DELAY_MS = 400;

const HIDE_INSTALLED_KEY = "lyno.catalogHideInstalled";

const HINT_DISMISSED_KEY = "lyno.catalogHintDismissed";

const MIN_VISIBLE_BATCH = 12;

const MAX_AUTO_PAGES = 5;

const readFlag = (key: string) => typeof localStorage !== "undefined" && localStorage.getItem(key) === "1";

const writeFlag = (key: string, value: boolean) => {
  if (typeof localStorage !== "undefined") localStorage.setItem(key, value ? "1" : "0");
};

const CATEGORIES: Record<string, string> = {
  MAIN: "Основной",
  OPTIONAL: "Дополнительный",
  UPDATE: "Обновление",
  MISCELLANEOUS: "Прочее",
};

const dayFormat = new Intl.DateTimeFormat("ru-RU");
const day = (iso: string) => (iso ? dayFormat.format(new Date(iso)) : "");

const MAX_DETAILS_CACHE = 50;
const MAX_TRANSLATION_CACHE = 40;

function setBounded<K, V>(map: Map<K, V>, key: K, value: V, limit: number) {
  if (map.has(key)) map.delete(key);
  else if (map.size >= limit) {
    const oldest = map.keys().next().value;
    if (oldest !== undefined) map.delete(oldest);
  }
  map.set(key, value);
}

interface SavedCatalog {
  game: string;
  input: string;
  text: string;
  sort: CatalogSort;
  filters: CatalogFilters;
  facets: CatalogFacets | null;
  facetsAdult: boolean;
  page: CatalogFeed | null;
}

let savedCatalog: SavedCatalog | null = null;
const detailsCache = new Map<string, CatalogDetails>();
const translationCache = new Map<string, string>();

interface CardEntry {
  modId: number;
  mod: CatalogMod | null;
  fallbackName: string;
}

export function Catalog() {
  const { settings, build, userMods, nexusUpdates, downloads, nexusJobs, nexusWebQueue } = useApp(
    useShallow((s) => ({
      settings: s.settings,
      build: s.build,
      userMods: s.userMods,
      nexusUpdates: s.nexusUpdates,
      downloads: s.downloads,
      nexusJobs: s.nexusJobs,
      nexusWebQueue: s.nexusWebQueue,
    })),
  );
  const activeGame = settings?.activeGame ?? "";
  const initial = savedCatalog && savedCatalog.game === activeGame ? savedCatalog : null;
  const defaultPreset = presetById(DEFAULT_PRESET);
  const [input, setInput] = useState(initial?.input ?? "");
  const [text, setText] = useState(initial?.text ?? "");
  const [sort, setSort] = useState<CatalogSort>(initial?.sort ?? defaultPreset.sort);
  const [filters, setFilters] = useState<CatalogFilters>(
    () => initial?.filters ?? { ...NO_FILTERS, period: defaultPreset.period, hideInstalled: readFlag(HIDE_INSTALLED_KEY) },
  );
  const [facets, setFacets] = useState<CatalogFacets | null>(initial?.facets ?? null);
  const [page, setPage] = useState<CatalogFeed | null>(initial?.page ?? null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [batchDry, setBatchDry] = useState(false);
  const [stack, setStack] = useState<CardEntry[]>([]);
  const request = useRef(0);
  const loadingRef = useRef(false);
  const pageRef = useRef<CatalogFeed | null>(page);
  const sentinelRef = useRef<HTMLDivElement | null>(null);
  const skipFirstLoad = useRef(!!initial?.page);
  const skipFirstFacets = useRef(!!initial?.facets && initial.facetsAdult === (initial.filters.adult ?? false));

  pageRef.current = page;

  useEffect(() => {
    savedCatalog = { game: activeGame, input, text, sort, filters, facets, facetsAdult: filters.adult, page };
  }, [activeGame, input, text, sort, filters, facets, page]);

  useEffect(() => {
    writeFlag(HIDE_INSTALLED_KEY, filters.hideInstalled);
  }, [filters.hideInstalled]);

  const directModId = parseCatalogModInput(input);

  useEffect(() => {
    if (directModId !== null) return;
    if (text === input) return;
    const timer = setTimeout(() => setText(input), SEARCH_DELAY_MS);
    return () => clearTimeout(timer);
  }, [input, text, directModId]);

  const installedIndex = useMemo(
    () => buildInstalledIndex(build?.mods ?? null, userMods, nexusUpdates),
    [build?.mods, userMods, nexusUpdates],
  );
  const downloadByMod = useMemo(() => {
    const map = new Map<number, DownloadItem>();
    for (const d of downloads ?? []) {
      const prev = map.get(d.modId);
      if (!prev || (prev.installed && !d.installed)) map.set(d.modId, d);
    }
    return map;
  }, [downloads]);
  const activeJobByMod = useMemo(() => {
    const map = new Map<number, NexusJob>();
    for (const j of nexusJobs) {
      if (!["done", "failed", "cancelled"].includes(j.state.kind) && !map.has(j.modId)) {
        map.set(j.modId, j);
      }
    }
    return map;
  }, [nexusJobs]);
  const webQueueIds = useMemo(() => new Set(nexusWebQueue.map((w) => w.modId)), [nexusWebQueue]);

  const isVisible = useCallback(
    (m: CatalogMod) => !filters.hideInstalled || !installedIndex.has(m.modId),
    [filters.hideInstalled, installedIndex],
  );

  const load = async (offset: number) => {
    if (offset > 0 && loadingRef.current) return;
    const id = ++request.current;
    loadingRef.current = true;
    setLoading(true);
    setError(null);
    setBatchDry(false);
    try {
      const { hideInstalled: _, ...apiFilters } = filters;
      const prev = offset > 0 ? pageRef.current : null;
      const prevVisible = prev ? prev.mods.filter(isVisible).length : 0;
      const next = await loadCatalogBatch({
        fetchPage: (nextOffset) => api.nexusCatalog({ text, sort, offset: nextOffset, ...apiFilters }),
        prev,
        offset,
        isVisible,
        minVisible: MIN_VISIBLE_BATCH,
        maxPages: MAX_AUTO_PAGES,
        isStale: () => id !== request.current,
      });
      if (id !== request.current || !next) return;
      const addedVisible = next.mods.filter(isVisible).length - prevVisible;
      pageRef.current = next;
      setPage(next);
      setBatchDry(addedVisible === 0 && next.hasMore);
    } catch (e) {
      if (id === request.current) setError(String(e));
    } finally {
      if (id === request.current) {
        loadingRef.current = false;
        setLoading(false);
      }
    }
  };

  const loadRef = useRef(load);
  loadRef.current = load;

  useEffect(() => {
    if (skipFirstLoad.current) {
      skipFirstLoad.current = false;
      return;
    }
    pageRef.current = null;
    setPage(null);
    setBatchDry(false);
    void load(0);
  }, [
    activeGame,
    text,
    sort,
    filters.category,
    filters.author,
    filters.tags,
    filters.period,
    filters.hideAi,
    filters.hideTranslations,
    filters.adult,
  ]);

  useEffect(() => {
    if (skipFirstFacets.current) {
      skipFirstFacets.current = false;
      return;
    }
    api.nexusCatalogFacets(filters.adult).then(setFacets, () => setFacets(null));
  }, [activeGame, filters.adult]);

  const visibleMods = useMemo(() => (page?.mods ?? []).filter(isVisible), [page?.mods, isVisible]);
  const hiddenCount = (page?.mods.length ?? 0) - visibleMods.length;
  const currentPreset = activePreset(sort, filters.period);
  const openTile = useCallback((m: CatalogMod) => setStack([{ modId: m.modId, mod: m, fallbackName: m.name }]), []);

  useEffect(() => {
    if (typeof IntersectionObserver === "undefined") return;
    const sentinel = sentinelRef.current;
    if (!sentinel || !page || !page.hasMore || loading || error || batchDry) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) void loadRef.current(page.nextOffset);
      },
      { rootMargin: "400px 0px" },
    );
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [page?.nextOffset, page?.hasMore, loading, error, batchDry]);

  const openDirectMod = (modId: number) => {
    setStack([{ modId, mod: null, fallbackName: `Мод #${modId}` }]);
    setInput("");
    setText("");
  };

  const currentCard = stack[stack.length - 1] ?? null;

  return (
    <div className="mx-auto max-w-[1800px] space-y-5">
      <PageTitle sub={page ? `${page.total} ${plural(page.total, "мод", "мода", "модов")}` : undefined}>
        <span className="flex items-center gap-2">
          Каталог Nexus
          <BetaBadge />
        </span>
      </PageTitle>
      <Slot name="catalogFilters">
        <Filters filters={filters} sort={sort} facets={facets} onChange={setFilters} />
      </Slot>

      <div className="flex flex-wrap items-center gap-3">
        <label className="relative w-72">
          <Search size={15} className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-faint" />
          <input
            autoFocus
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                setInput("");
                setText("");
              } else if (e.key === "Enter" && directModId !== null) {
                e.preventDefault();
                openDirectMod(directModId);
              }
            }}
            placeholder="Поиск по названию, URL или #id"
            spellCheck={false}
            className="h-8 w-full rounded-control border border-input bg-surface pr-8 pl-9 text-[13px] outline-none placeholder:text-faint focus:border-accent/64 focus:ring-2 focus:ring-accent/16"
          />
          {input && (
            <button
              type="button"
              aria-label="Очистить поиск"
              onClick={() => {
                setInput("");
                setText("");
              }}
              className="absolute top-1/2 right-2 -translate-y-1/2 rounded p-0.5 text-faint hover:bg-raised hover:text-fg"
            >
              <X size={13} />
            </button>
          )}
        </label>
        {directModId !== null && (
          <Button size="sm" variant="primary" onClick={() => openDirectMod(directModId)}>
            Открыть мод #{directModId}
          </Button>
        )}
        <SegmentedGroup
          aria-label="Подборка модов"
          className="flex-wrap"
          value={currentPreset ? [currentPreset] : []}
          onValueChange={([next]) => {
            if (!next) return;
            const preset = presetById(next);
            setSort(preset.sort);
            setFilters((f) => ({ ...f, period: preset.period }));
          }}
        >
          {CATALOG_PRESETS.map((preset) => (
            <SegmentedItem key={preset.id} value={preset.id}>{preset.label}</SegmentedItem>
          ))}
        </SegmentedGroup>
        <label
          className={`flex h-8 cursor-pointer items-center gap-2 rounded-control border border-input bg-surface px-3 text-[13px] transition-colors ${
            filters.hideInstalled ? "text-fg" : "text-muted hover:text-fg"
          }`}
        >
          <Checkbox
            checked={filters.hideInstalled}
            onChange={(hideInstalled) => {
              if (!hideInstalled) setBatchDry(false);
              setFilters((f) => ({ ...f, hideInstalled }));
            }}
          />
          <span>Скрыть установленные</span>
          {filters.hideInstalled && hiddenCount > 0 && (
            <span className="font-mono text-[11px] text-faint tabular-nums">{hiddenCount}</span>
          )}
        </label>
      </div>

      <ActiveFilterChips filters={filters} sort={sort} onChange={setFilters} />

      <WayHint />

      {error && (
        <div className="panel flex items-center gap-3 px-4 py-3 text-[13px]">
          <TriangleAlert size={16} className="shrink-0 text-bad" />
          <span className="flex-1">{error}</span>
          <Button size="sm" onClick={() => void load(page ? page.nextOffset : 0)}>
            Повторить
          </Button>
        </div>
      )}

      {page && visibleMods.length === 0 && !loading && (
        <div className="flex flex-wrap items-center gap-3 text-[13px] text-muted">
          <span>
            {filters.hideInstalled && page.mods.length > 0 && page.hasMore
              ? `Все просмотренные моды (${page.mods.length}) уже установлены.`
              : filters.hideInstalled && page.mods.length > 0
                ? "Все найденные моды уже установлены."
                : text.trim() && filters.period
                  ? "За выбранный период ничего не нашлось."
                  : "Ничего не нашлось."}
          </span>
          {filters.hideInstalled && page.mods.length > 0 && page.hasMore && (
            <Button size="sm" onClick={() => void load(page.nextOffset)}>
              Искать дальше
            </Button>
          )}
          {text.trim() && filters.period && (
            <Button size="sm" onClick={() => setFilters((f) => ({ ...f, period: null }))}>
              Искать за всё время
            </Button>
          )}
        </div>
      )}

      <div className="grid grid-cols-[repeat(auto-fill,minmax(19rem,1fr))] gap-4">
        {visibleMods.map((m) => (
          <ModTile
            key={m.modId}
            mod={m}
            sort={sort}
            installed={installedIndex.get(m.modId) ?? null}
            downloaded={downloadByMod.get(m.modId) ?? null}
            job={activeJobByMod.get(m.modId) ?? null}
            inWebQueue={webQueueIds.has(m.modId)}
            onOpen={openTile}
          />
        ))}
        {loading && Array.from({ length: page ? 4 : 12 }, (_, i) => <TileSkeleton key={`s${i}`} />)}
      </div>

      {page && page.hasMore && !error && !batchDry && (
        <div ref={sentinelRef} className="h-1" />
      )}

      {page && !loading && page.hasMore && batchDry && visibleMods.length > 0 && (
        <div className="flex justify-center">
          <Button onClick={() => void load(page.nextOffset)}>Искать дальше</Button>
        </div>
      )}

      {currentCard && (
        <ModCard
          key={currentCard.modId}
          game={page?.game ?? activeGame}
          entry={currentCard}
          canBack={stack.length > 1}
          onBack={() => setStack((s) => s.slice(0, -1))}
          onOpenMod={(modId, fallbackName) => setStack((s) => [...s, { modId, mod: null, fallbackName }])}
          onFilterAuthor={(author) => {
            setFilters((f) => ({ ...f, author, period: null }));
            setStack([]);
          }}
          onFilterCategory={(category) => {
            setFilters((f) => ({ ...f, category }));
            setStack([]);
          }}
          onClose={() => setStack([])}
        />
      )}
    </div>
  );
}

function ActiveFilterChips(props: { filters: CatalogFilters; sort: CatalogSort; onChange: (f: CatalogFilters) => void }) {
  const { filters, sort, onChange } = props;
  const set = (patch: Partial<CatalogFilters>) => onChange({ ...filters, ...patch });
  const chips: { key: string; label: string; remove: () => void }[] = [];
  if (filters.author) {
    chips.push({ key: "author", label: `Автор: ${filters.author}`, remove: () => set({ author: null }) });
  }
  if (filters.category) {
    chips.push({ key: "category", label: filters.category, remove: () => set({ category: null }) });
  }
  for (const tag of filters.tags) {
    chips.push({ key: `tag:${tag}`, label: `#${tag}`, remove: () => set({ tags: toggleTag(filters.tags, tag) }) });
  }
  if (filters.period && activePreset(sort, filters.period) === null) {
    const label = PERIODS.find(([v]) => v === filters.period)?.[1] ?? filters.period;
    chips.push({ key: "period", label: `${sort === "updated" ? "Обновлён" : "Опубликован"}: ${label}`, remove: () => set({ period: null }) });
  }
  if (filters.hideTranslations) {
    chips.push({ key: "hideTranslations", label: "Без переводов", remove: () => set({ hideTranslations: false }) });
  }
  if (filters.hideAi) {
    chips.push({ key: "hideAi", label: "Без ИИ", remove: () => set({ hideAi: false }) });
  }
  if (filters.adult) {
    chips.push({ key: "adult", label: "18+", remove: () => set({ adult: false }) });
  }
  if (chips.length === 0) return null;
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {chips.map((c) => (
        <button
          key={c.key}
          type="button"
          onClick={c.remove}
          className="inline-flex h-6 items-center gap-1 rounded-md border border-input bg-surface px-2 text-[12px] text-muted transition-colors hover:bg-raised hover:text-fg"
        >
          <span>{c.label}</span>
          <X size={12} className="text-faint" />
        </button>
      ))}
      {chips.length > 1 && (
        <button
          type="button"
          onClick={() => onChange({ ...NO_FILTERS, period: filters.period, hideInstalled: filters.hideInstalled })}
          className="h-6 rounded-md px-2 text-[12px] text-faint hover:text-fg"
        >
          Сбросить фильтры
        </button>
      )}
    </div>
  );
}

function Filters(props: { filters: CatalogFilters; sort: CatalogSort; facets: CatalogFacets | null; onChange: (f: CatalogFilters) => void }) {
  const { filters, facets, onChange } = props;
  const [allTags, setAllTags] = useState(false);
  const set = (patch: Partial<CatalogFilters>) => onChange({ ...filters, ...patch });
  const sidebarActive = filtersActive({ ...filters, hideInstalled: false });
  const tags = facets ? (allTags ? facets.tags : facets.tags.slice(0, TAGS_SHOWN)) : [];
  const shownTags = [...filters.tags.filter((t) => !tags.some((f) => f.name === t)).map((name) => ({ name, count: 0 })), ...tags];
  return (
    <div className="space-y-1 pb-2">
      <FilterLabel action={sidebarActive ? <ResetButton onClick={() => onChange({ ...NO_FILTERS, hideInstalled: filters.hideInstalled })} /> : undefined}>
        {props.sort === "updated" ? "Обновлены за" : "Опубликованы за"}
      </FilterLabel>
      <SegmentedGroup
        aria-label={props.sort === "updated" ? "Обновлены за" : "Опубликованы за"}
        className="mx-2 max-w-[calc(100%_-_1rem)] flex-wrap"
        value={[filters.period ?? "all"]}
        onValueChange={([next]) => {
          if (next) set({ period: next === "all" ? null : next });
        }}
      >
        {PERIODS.map(([value, label]) => (
          <SegmentedItem key={value ?? "all"} value={value ?? "all"}>{label}</SegmentedItem>
        ))}
      </SegmentedGroup>

      <FilterLabel>Категории</FilterLabel>
      {!facets && <FacetSkeleton />}
      {facets && (
        <div>
          <FacetRow on={filters.category === null} onClick={() => set({ category: null })} name="Все категории" />
          {facets.categories.map((c) => (
            <FacetRow key={c.name} on={filters.category === c.name} onClick={() => set({ category: c.name })} name={c.name} count={c.count} />
          ))}
        </div>
      )}

      <FilterLabel>Теги</FilterLabel>
      {!facets && <FacetSkeleton />}
      {facets && (
        <div className="flex flex-wrap gap-1 px-2">
          {shownTags.map((t) => (
            <SegmentedItem
              key={t.name}
              pressed={filters.tags.includes(t.name)}
              onClick={() => set({ tags: toggleTag(filters.tags, t.name) })}
              className="max-w-full"
            >
              <span className="truncate">{t.name}</span>
            </SegmentedItem>
          ))}
          {facets.tags.length > TAGS_SHOWN && (
            <button onClick={() => setAllTags(!allTags)} className="h-6 rounded-md px-2 text-[11px] text-faint hover:text-fg">
              {allTags ? "Меньше" : `Ещё ${facets.tags.length - TAGS_SHOWN}`}
            </button>
          )}
        </div>
      )}
      {filters.tags.length > 1 && <div className="px-2 text-[11px] text-faint">Моды со всеми выбранными тегами</div>}

      <FilterLabel>Содержимое</FilterLabel>
      <label className="flex h-8 cursor-pointer items-center gap-2 px-2 text-[13px] text-muted hover:text-fg">
        <Checkbox checked={filters.hideTranslations} onChange={(hideTranslations) => set({ hideTranslations })} />
        Скрыть переводы
      </label>
      <label className="flex h-8 cursor-pointer items-center gap-2 px-2 text-[13px] text-muted hover:text-fg">
        <Checkbox checked={filters.hideAi} onChange={(hideAi) => set({ hideAi })} />
        Скрыть ИИ-контент
      </label>
      <label className="flex h-8 cursor-pointer items-center gap-2 px-2 text-[13px] text-muted hover:text-fg">
        <Checkbox checked={filters.adult} onChange={(adult) => set({ adult })} />
        Показывать 18+
      </label>
    </div>
  );
}

function FilterLabel(props: { children: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex h-8 items-center justify-between pt-3 pr-1 pl-2 text-[11px] font-medium text-faint">
      {props.children}
      {props.action}
    </div>
  );
}

function ResetButton({ onClick }: { onClick: () => void }) {
  return (
    <button onClick={onClick} className="rounded-md px-1.5 py-0.5 text-[11px] text-faint transition-colors hover:bg-raised hover:text-fg">
      Сбросить
    </button>
  );
}

function FacetRow(props: Partial<Facet> & { name: string; on: boolean; onClick: () => void }) {
  return (
    <button
      onClick={props.onClick}
      aria-pressed={props.on}
      className={`flex h-7 w-full items-center gap-2 rounded-md px-2 text-left text-[13px] transition-colors ${
        props.on ? "bg-raised text-fg" : "text-muted hover:bg-raised hover:text-fg"
      }`}
    >
      <span className="min-w-0 flex-1 truncate">{props.name}</span>
      {props.count !== undefined && <span className="font-mono text-[11px] text-faint tabular-nums">{compactCount(props.count)}</span>}
    </button>
  );
}

function FacetSkeleton() {
  return (
    <div className="space-y-2 px-2 py-1">
      {["w-24", "w-32", "w-20"].map((w) => (
        <Skeleton key={w} shape="pill" className={`h-3 ${w}`} />
      ))}
    </div>
  );
}

function WayHint() {
  const { nexus, settings, openSettings, run } = useApp(
    useShallow((s) => ({
      nexus: s.nexus,
      settings: s.settings,
      openSettings: s.openSettings,
      run: s.run,
    })),
  );
  const [dismissed, setDismissed] = useState(() => readFlag(HINT_DISMISSED_KEY));
  const way = downloadWay(nexus?.account ?? null);
  const auto = settings ? autoInstallMode(settings) : "off";
  const autoNote =
    auto === "replaceUpdates"
      ? "Автоустановка и замена обновлений включены для этой игры."
      : auto === "newOnly"
        ? "Автоустановка новых модов включена для этой игры."
        : "Скачанные архивы попадают в «Загрузки» (автоустановку можно включить в настройках игры).";

  const dismiss = () => {
    setDismissed(true);
    writeFlag(HINT_DISMISSED_KEY, true);
  };

  const registerNxm = () =>
    run(async () => {
      if (!nexus) return;
      const handler = await api.nxmRegister();
      useApp.setState({ nexus: { ...nexus, handler } });
    });

  if (way === "direct") {
    if (dismissed) return null;
    return (
      <div className="flex items-center gap-3 text-[13px] text-muted">
        <span className="flex-1">Premium: файлы скачиваются прямо в лаунчер. {autoNote}</span>
        <button type="button" aria-label="Скрыть подсказку" onClick={dismiss} className="rounded p-1 text-faint hover:bg-raised hover:text-fg">
          <X size={14} />
        </button>
      </div>
    );
  }
  if (way === "popup") {
    const handler = nexus?.handler;
    if (handler?.supported && !handler.ours) {
      return (
        <div className="flex items-center gap-3 text-[13px] text-muted">
          <span className="flex-1 text-warn">
            Чтобы загрузки из окна браузера приходили в Tessera, привяжите ссылки nxm:// (сейчас их открывает{" "}
            {handler.other ?? "другая программа"}).
          </span>
          <Button size="sm" variant="primary" onClick={registerNxm}>
            Открывать в лаунчере
          </Button>
        </div>
      );
    }
    if (dismissed) return null;
    return (
      <div className="flex items-center gap-3 text-[13px] text-muted">
        <span className="flex-1">
          Бесплатный аккаунт: «Скачать» откроет ваш браузер в отдельном окне сразу на нужном файле — нажмите «Slow Download», и окно закроется само. {autoNote}
        </span>
        <Button size="sm" variant="ghost" onClick={() => openSettings("game")}>
          Автоустановка
        </Button>
        <button type="button" aria-label="Скрыть подсказку" onClick={dismiss} className="rounded p-1 text-faint hover:bg-raised hover:text-fg">
          <X size={14} />
        </button>
      </div>
    );
  }
  return (
    <div className="flex items-center gap-3 text-[13px] text-muted">
      <span className="flex-1">
        Войдите в Nexus Mods, чтобы скачивать файлы прямо через лаунчер. Без входа файлы открываются в браузере.
      </span>
      <Button size="sm" onClick={() => openSettings("nexus")}>
        Настройки Nexus
      </Button>
    </div>
  );
}

function jobLabel(job: NexusJob): string {
  const s = job.state;
  if (s.kind === "downloading" && s.total > 0) return `${Math.floor((s.done / s.total) * 100)}%`;
  if (s.kind === "downloading") return "Скачивается";
  if (s.kind === "queued") return "В очереди";
  if (s.kind === "installing") return "Установка…";
  if (s.kind === "choosing") return "Выбрать FOMOD";
  if (s.kind === "choosingRoot") return "Выбрать папку";
  if (s.kind === "waitingMo2") return "Ждёт закрытия MO2";
  if (s.kind === "retry") return `Повтор ${s.attempt}…`;
  return "Ожидание";
}

function ModStatusBadge(props: { installed: InstalledState | null; downloaded: DownloadItem | null; job: NexusJob | null; inWebQueue: boolean }) {
  const { installed, downloaded, job, inWebQueue } = props;
  if (job) {
    const tone = job.state.kind === "choosing" || job.state.kind === "choosingRoot" ? "warning" : "info";
    return <Badge variant={tone}>{jobLabel(job)}</Badge>;
  }
  if (inWebQueue) return <Badge variant="info">В окне браузера</Badge>;
  if (installed === "build") return <Badge variant="secondary">В сборке</Badge>;
  if (installed === "installed") return <Badge variant="success">Установлен</Badge>;
  if (installed === "disabled") return <Badge variant="warning">Выключен</Badge>;
  if (downloaded && !downloaded.installed) return <Badge variant="info">Скачан</Badge>;
  return null;
}

const ModTile = memo(function ModTile(props: {
  mod: CatalogMod;
  sort: CatalogSort;
  installed: InstalledState | null;
  downloaded: DownloadItem | null;
  job: NexusJob | null;
  inWebQueue: boolean;
  onOpen: (mod: CatalogMod) => void;
}) {
  const { mod, sort, installed, downloaded, job, inWebQueue, onOpen } = props;
  const metaLine = [mod.author, mod.category].filter(Boolean).join(" · ");
  return (
    <button onClick={() => onOpen(mod)} className="panel flex flex-col overflow-hidden text-left transition-colors hover:border-accent/40">
      <div className="relative">
        <Thumbnail src={mod.thumbnail} className="aspect-video w-full" />
        {(job || inWebQueue || installed || (downloaded && !downloaded.installed)) && (
          <div className="absolute top-2 right-2">
            <ModStatusBadge installed={installed} downloaded={downloaded} job={job} inWebQueue={inWebQueue} />
          </div>
        )}
      </div>
      <div className="flex flex-1 flex-col gap-1.5 px-4 py-3.5">
        <div className="line-clamp-2 text-[14px] leading-snug font-medium">{mod.name}</div>
        <div className="truncate text-[12px] text-faint">{metaLine}</div>
        <div className="line-clamp-3 text-[13px] leading-relaxed text-muted">{mod.summary}</div>
        <Stats mod={mod} sort={sort} />
      </div>
    </button>
  );
});

function Stats({ mod, sort }: { mod: CatalogMod; sort: CatalogSort }) {
  const shown = modDisplayDate(mod, sort);
  const dateTip = [
    mod.createdAt ? `Опубликован: ${day(mod.createdAt)}` : null,
    mod.updatedAt ? `Обновлён: ${day(mod.updatedAt)}` : null,
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <div className="mt-auto flex items-center gap-3 pt-1 font-mono text-[11px] text-faint tabular-nums">
      <span className="flex items-center gap-1" title="Одобрения">
        <ThumbsUp size={11} />
        {compactCount(mod.endorsements)}
      </span>
      <span className="flex items-center gap-1" title="Загрузки">
        <Download size={11} />
        {compactCount(mod.downloads)}
      </span>
      <span className="ml-auto" title={dateTip || shown.label}>
        {day(shown.iso)}
      </span>
    </div>
  );
}

function Thumbnail({ src, className }: { src: string | null; className: string }) {
  return src ? (
    <img src={src} alt="" loading="lazy" decoding="async" className={`${className} bg-raised object-cover`} />
  ) : (
    <div className={`${className} bg-raised`} />
  );
}

function TileSkeleton() {
  return (
    <div className="panel overflow-hidden">
      <Skeleton className="aspect-video w-full rounded-none" />
      <div className="space-y-2 px-4 py-3.5">
        <Skeleton shape="pill" className="h-3 w-3/4" />
        <Skeleton shape="pill" className="h-2.5 w-1/3" />
        <Skeleton shape="pill" className="h-2.5 w-full" />
      </div>
    </div>
  );
}

function ModCard(props: {
  game: string;
  entry: CardEntry;
  canBack: boolean;
  onBack: () => void;
  onOpenMod: (modId: number, fallbackName: string) => void;
  onFilterAuthor: (author: string) => void;
  onFilterCategory: (category: string) => void;
  onClose: () => void;
}) {
  const { game, entry, canBack, onBack, onOpenMod, onFilterAuthor, onFilterCategory, onClose } = props;
  const {
    nexus,
    build,
    userMods,
    nexusUpdates,
    downloads,
    nexusJobs,
    nexusWebQueue,
    installArchive,
    setModEnabled,
    setFomodJob,
    setRootJob,
    refreshBuild,
    refreshUserMods,
    run,
  } = useApp(
    useShallow((s) => ({
      nexus: s.nexus,
      build: s.build,
      userMods: s.userMods,
      nexusUpdates: s.nexusUpdates,
      downloads: s.downloads,
      nexusJobs: s.nexusJobs,
      nexusWebQueue: s.nexusWebQueue,
      installArchive: s.installArchive,
      setModEnabled: s.setModEnabled,
      setFomodJob: s.setFomodJob,
      setRootJob: s.setRootJob,
      refreshBuild: s.refreshBuild,
      refreshUserMods: s.refreshUserMods,
      run: s.run,
    })),
  );
  const cacheKey = `${game}:${entry.modId}`;
  const [details, setDetails] = useState<CatalogDetails | null>(() => detailsCache.get(cacheKey) ?? null);
  const [error, setError] = useState<string | null>(null);
  const [batchBusy, setBatchBusy] = useState(false);
  const [translated, setTranslated] = useState<string | null>(null);
  const [translating, setTranslating] = useState(false);
  const [translateFailed, setTranslateFailed] = useState(false);
  const [showOriginal, setShowOriginal] = useState(false);
  const [translateAttempt, setTranslateAttempt] = useState(0);
  const way = downloadWay(nexus?.account ?? null);

  const loadDetails = (fresh = false) => {
    setError(null);
    if (!fresh) {
      const cached = detailsCache.get(cacheKey);
      if (cached) {
        setDetails(cached);
        return;
      }
    }
    api.nexusCatalogMod(entry.modId).then(
      (next) => {
        setBounded(detailsCache, cacheKey, next, MAX_DETAILS_CACHE);
        setDetails(next);
      },
      (e) => setError(String(e)),
    );
  };

  useEffect(() => {
    setDetails(detailsCache.get(cacheKey) ?? null);
    setTranslated(null);
    setTranslating(false);
    setTranslateFailed(false);
    setShowOriginal(false);
    loadDetails();
  }, [cacheKey]);

  const mod = entry.mod ?? details?.modInfo ?? null;
  const rawDescription = details ? details.description || mod?.summary || "" : "";

  useEffect(() => {
    if (!rawDescription.trim()) return;
    const lang = launcherLanguage();
    const trKey = `${lang}:${rawDescription}`;
    const cached = translationCache.get(trKey);
    if (cached !== undefined) {
      setTranslated(cached === rawDescription ? null : cached);
      setTranslating(false);
      setTranslateFailed(false);
      return;
    }
    let cancelled = false;
    setTranslating(true);
    setTranslateFailed(false);
    api.translateText(rawDescription, lang).then(
      (next) => {
        if (cancelled) return;
        setBounded(translationCache, trKey, next, MAX_TRANSLATION_CACHE);
        setTranslated(next === rawDescription ? null : next);
        setTranslating(false);
      },
      () => {
        if (cancelled) return;
        setTranslating(false);
        setTranslateFailed(true);
      },
    );
    return () => {
      cancelled = true;
    };
  }, [rawDescription, translateAttempt]);

  const title = mod?.name || entry.fallbackName;
  const pageUrl = mod?.pageUrl ?? `https://www.nexusmods.com/${game}/mods/${entry.modId}`;
  const filesUrl = mod?.filesUrl ?? `https://www.nexusmods.com/${game}/mods/${entry.modId}?tab=files`;
  const installed = installedModState(entry.modId, build?.mods ?? null, userMods, nexusUpdates);
  const main = details ? primaryFile(details.files) : null;

  const startFileDownload = (file: CatalogFile) =>
    run(async () => {
      if (way === "direct") {
        await api.nexusDownload(game, entry.modId, file.file_id);
      } else if (way === "popup") {
        const label = file.name && file.name.toLowerCase() !== title.toLowerCase() ? `${title} — ${file.name}` : title;
        await api.nexusOpenDownload([{ game, modId: entry.modId, fileId: file.file_id, title: label }]);
      } else {
        await api.openUrl(fileDownloadUrl(game, entry.modId, file.file_id));
      }
    });

  const downloadWithRequirements = (missingReqs: CatalogRequirement[]) =>
    run(async () => {
      setBatchBusy(true);
      try {
        const toResolve = missingReqs
          .filter((r): r is CatalogRequirement & { modId: number } => r.modId !== null)
          .map((r) => ({ modId: r.modId, title: r.name }));
        const queue: FileDownload[] = await api.nexusResolveDownloads(toResolve);
        if (main && !findDownloadedFile(downloads, entry.modId, main.file_id)) {
          queue.push({ game, modId: entry.modId, fileId: main.file_id, title });
        }
        if (queue.length === 0) return;
        if (way === "direct") {
          for (const item of queue) await api.nexusDownload(item.game, item.modId, item.fileId);
        } else if (way === "popup") {
          await api.nexusOpenDownload(queue);
        }
      } finally {
        setBatchBusy(false);
      }
    });

  const enableDisabledMod = (folder: string) =>
    run(async () => {
      const buildMod = build?.mods.find((m) => m.kind === "mod" && m.name === folder);
      if (buildMod?.kind === "mod") await setModEnabled(buildMod.id, true);
      else await api.setUserModEnabled(folder, true);
      await Promise.all([refreshUserMods(), refreshBuild()]);
      loadDetails(true);
    });

  const openExternal = useCallback((url: string) => void run(() => api.openUrl(url)), [run]);

  return (
    <Dialog onClose={onClose} label={title} className="max-h-[90vh] max-w-5xl">
      <div className="flex items-start gap-3 border-b border-line px-5 py-4">
        {canBack && (
          <Button variant="ghost" size="sm" onClick={onBack} title="Назад к предыдущему моду">
            <ArrowLeft size={15} />
          </Button>
        )}
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <span className="truncate text-base font-medium">{title}</span>
            <ModStatusBadge
              installed={installed}
              downloaded={findDownloadedFile(downloads, entry.modId)}
              job={findActiveJob(nexusJobs, entry.modId)}
              inWebQueue={nexusWebQueue.some((w) => w.modId === entry.modId)}
            />
          </div>
          {mod && (
            <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[12px] text-muted">
              {mod.author && (
                <button
                  type="button"
                  title="Показать другие моды этого автора"
                  onClick={() => onFilterAuthor(mod.author)}
                  className="hover:text-accent hover:underline"
                >
                  {mod.author}
                </button>
              )}
              {mod.category && (
                <>
                  <span className="text-faint">·</span>
                  <button
                    type="button"
                    title="Показать моды этой категории"
                    onClick={() => onFilterCategory(mod.category!)}
                    className="hover:text-accent hover:underline"
                  >
                    {mod.category}
                  </button>
                </>
              )}
              {mod.version && <span className="font-mono text-faint">· {mod.version}</span>}
            </div>
          )}
        </div>
        {main && (
          <FileActionButton
            game={game}
            modId={entry.modId}
            file={main}
            primary
            way={way}
            downloaded={findDownloadedFile(downloads, entry.modId, main.file_id)}
            job={findActiveJob(nexusJobs, entry.modId, main.file_id)}
            inWebQueue={nexusWebQueue.some((w) => w.modId === entry.modId && w.fileId === main.file_id)}
            onDownload={() => void startFileDownload(main)}
            onInstall={(fileName) => void installArchive(fileName, null)}
            onChooseFomod={setFomodJob}
            onChooseRoot={setRootJob}
          />
        )}
        {!main && way === "page" && (
          <Button variant="primary" onClick={() => run(() => api.openUrl(filesUrl))}>
            <Download size={15} />
            Скачать на Nexus
          </Button>
        )}
        <Button variant="ghost" onClick={() => run(() => api.openUrl(pageUrl))}>
          <ExternalLink size={15} />
          Nexus
        </Button>
        <DialogClose onClick={onClose} />
      </div>
      <div className="min-h-0 flex-1 space-y-5 overflow-y-auto px-6 py-5">
        {mod?.picture && <img src={mod.picture} alt="" decoding="async" className="max-h-[28rem] w-full rounded-lg bg-raised object-cover" />}
        {error && <p className="text-[13px] text-bad">{error}</p>}
        {!details && !error && <Skeleton shape="pill" className="h-3 w-2/3" />}
        {details && details.requirements.length > 0 && (
          <Requirements
            requirements={details.requirements}
            canBatch={way !== "page"}
            batchBusy={batchBusy}
            hasMain={!!main}
            onOpenMod={onOpenMod}
            onOpenUrl={openExternal}
            onEnable={enableDisabledMod}
            onBatch={(missing) => void downloadWithRequirements(missing)}
          />
        )}
        {details && (
          <Files
            game={game}
            modId={entry.modId}
            files={details.files}
            way={way}
            downloads={downloads}
            jobs={nexusJobs}
            webQueue={nexusWebQueue}
            onDownload={startFileDownload}
            onOpenBrowser={(fileId) => void run(() => api.openUrl(fileDownloadUrl(game, entry.modId, fileId)))}
            onInstall={(fileName) => void installArchive(fileName, null)}
            onChooseFomod={setFomodJob}
            onChooseRoot={setRootJob}
          />
        )}
        {details && rawDescription && (
          <div className="space-y-2.5">
            {(translating || translated || translateFailed) && (
              <div className="flex items-center justify-between gap-2 text-[12px] text-faint">
                <span className="flex items-center gap-1.5">
                  {translating ? <Loader2 size={13} className="animate-spin" /> : <Languages size={13} />}
                  {translating
                    ? "Переводим описание…"
                    : translated
                      ? showOriginal
                        ? "Показан оригинал"
                        : "Переведено автоматически"
                      : "Не удалось перевести описание"}
                </span>
                {translated && !translating && (
                  <Button size="sm" variant="ghost" onClick={() => setShowOriginal((v) => !v)}>
                    {showOriginal ? "Показать перевод" : "Показать оригинал"}
                  </Button>
                )}
                {translateFailed && !translating && (
                  <Button size="sm" variant="ghost" onClick={() => setTranslateAttempt((n) => n + 1)}>
                    Повторить перевод
                  </Button>
                )}
              </div>
            )}
            <BBCode
              text={translated && !showOriginal ? translated : rawDescription}
              onLink={openExternal}
            />
          </div>
        )}
      </div>
    </Dialog>
  );
}

function Requirements(props: {
  requirements: CatalogRequirement[];
  canBatch: boolean;
  batchBusy: boolean;
  hasMain: boolean;
  onOpenMod: (modId: number, name: string) => void;
  onOpenUrl: (url: string) => void;
  onEnable: (folder: string) => void;
  onBatch: (missing: CatalogRequirement[]) => void;
}) {
  const { requirements, canBatch, batchBusy, hasMain, onOpenMod, onOpenUrl, onEnable, onBatch } = props;
  const missing = requirements.filter((r) => r.state.kind === "missing" && r.modId !== null);
  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between gap-3">
        <div className="text-[12px] font-medium text-faint">Требования · {requirements.length}</div>
        {canBatch && missing.length > 0 && (
          <Button size="sm" variant="primary" disabled={batchBusy} onClick={() => onBatch(missing)}>
            {batchBusy ? <Loader2 size={14} className="animate-spin" /> : <Layers size={14} />}
            {hasMain ? `Скачать с зависимостями (${missing.length + 1})` : `Скачать зависимости (${missing.length})`}
          </Button>
        )}
      </div>
      <div className="space-y-1.5">
        {requirements.map((r) => (
          <div key={`${r.modId ?? r.url}-${r.name}`} className="panel flex items-center gap-3 px-3.5 py-2 text-[13px]">
            <div className="min-w-0 flex-1">
              {r.modId !== null ? (
                <button
                  onClick={() => onOpenMod(r.modId!, r.name)}
                  className="max-w-full truncate text-left font-medium text-fg underline-offset-2 hover:text-accent hover:underline"
                >
                  {r.name}
                </button>
              ) : (
                <div className="truncate font-medium">{r.name}</div>
              )}
              {r.notes && <div className="truncate text-[12px] text-muted">{r.notes}</div>}
            </div>
            {r.state.kind === "installed" && <Badge variant="success">Установлен</Badge>}
            {r.state.kind === "disabled" && (
              <div className="flex items-center gap-2">
                <Badge variant="warning">Выключен</Badge>
                <Button size="sm" variant="secondary" onClick={() => onEnable(r.state.kind === "disabled" ? r.state.folder : "")}>
                  Включить
                </Button>
              </div>
            )}
            {r.state.kind === "missing" && r.modId !== null && (
              <Button size="sm" variant="secondary" onClick={() => onOpenMod(r.modId!, r.name)}>
                Открыть
              </Button>
            )}
            {r.state.kind === "external" && r.url && (
              <Button size="sm" variant="ghost" onClick={() => onOpenUrl(r.url)}>
                <ExternalLink size={13} />
                Сайт
              </Button>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}

function FileActionButton(props: {
  game: string;
  modId: number;
  file: CatalogFile;
  primary?: boolean;
  way: "direct" | "popup" | "page";
  downloaded: DownloadItem | null;
  job: NexusJob | null;
  inWebQueue: boolean;
  onDownload: () => void;
  onInstall: (fileName: string) => void;
  onChooseFomod: (id: number) => void;
  onChooseRoot: (id: number) => void;
}) {
  const { file, primary, way, downloaded, job, inWebQueue, onDownload, onInstall, onChooseFomod, onChooseRoot } = props;
  const size = fileSize(file);
  if (job) {
    if (job.state.kind === "choosing") {
      return (
        <Button size={primary ? "md" : "sm"} variant="primary" onClick={() => onChooseFomod(job.id)}>
          Выбрать FOMOD
        </Button>
      );
    }
    if (job.state.kind === "choosingRoot") {
      return (
        <Button size={primary ? "md" : "sm"} variant="primary" onClick={() => onChooseRoot(job.id)}>
          Выбрать папку
        </Button>
      );
    }
    return (
      <Button size={primary ? "md" : "sm"} variant="ghost" disabled>
        <Loader2 size={14} className="animate-spin" />
        {jobLabel(job)}
      </Button>
    );
  }
  if (inWebQueue) {
    return (
      <Button size={primary ? "md" : "sm"} variant="ghost" disabled>
        <Loader2 size={14} className="animate-spin" />
        В окне браузера
      </Button>
    );
  }
  if (downloaded) {
    return (
      <Button
        size={primary ? "md" : "sm"}
        variant={downloaded.installed ? "ghost" : primary ? "primary" : "secondary"}
        onClick={() => onInstall(downloaded.fileName)}
        title={downloaded.installed ? "Архив уже установлен; нажмите, чтобы переустановить или поставить рядом" : "Архив уже скачан — установить сейчас"}
      >
        {downloaded.installed ? <Check size={14} className="text-ok" /> : <PackagePlus size={14} />}
        {downloaded.installed ? "Установлен" : "Установить"}
      </Button>
    );
  }
  const label = primary && size !== null ? `Скачать · ${formatBytes(size)}` : way === "page" ? "На сайте" : "Скачать";
  return (
    <Button size={primary ? "md" : "sm"} variant={primary ? "primary" : "secondary"} onClick={onDownload}>
      <Download size={14} />
      {label}
    </Button>
  );
}

function Files(props: {
  game: string;
  modId: number;
  files: CatalogFile[];
  way: "direct" | "popup" | "page";
  downloads: DownloadItem[] | null;
  jobs: NexusJob[];
  webQueue: WebDownloadItem[];
  onDownload: (file: CatalogFile) => void;
  onOpenBrowser: (fileId: number) => void;
  onInstall: (fileName: string) => void;
  onChooseFomod: (id: number) => void;
  onChooseRoot: (id: number) => void;
}) {
  const { game, modId, files, way, downloads, jobs, webQueue, onDownload, onOpenBrowser, onInstall, onChooseFomod, onChooseRoot } = props;
  if (files.length === 0) return <p className="text-[13px] text-muted">У мода нет файлов для скачивания.</p>;
  return (
    <div className="space-y-1.5">
      <div className="text-[12px] text-faint">
        {way === "popup"
          ? "«Скачать» открывает отдельное окно вашего браузера на нужном файле (1 клик «Slow Download»). Иконка справа открывает обычную вкладку."
          : way === "direct"
            ? "Файлы скачиваются напрямую в лаунчер."
            : "Войдите в Nexus Mods, чтобы скачивать файлы через лаунчер."}
      </div>
      {files.map((f) => {
        const size = fileSize(f);
        const downloaded = findDownloadedFile(downloads, modId, f.file_id);
        const job = findActiveJob(jobs, modId, f.file_id);
        const inWebQueue = webQueue.some((w) => w.modId === modId && w.fileId === f.file_id);
        return (
          <div key={f.file_id} className="panel flex items-center gap-2 px-3.5 py-2.5">
            <div className="min-w-0 flex-1">
              <div className="truncate text-[13px]">{f.name || f.file_name}</div>
              <div className="truncate font-mono text-[11px] text-faint tabular-nums">
                {[CATEGORIES[f.category_name ?? ""] ?? f.category_name, f.version, size === null ? null : formatBytes(size)]
                  .filter(Boolean)
                  .join(" · ")}
              </div>
            </div>
            <FileActionButton
              game={game}
              modId={modId}
              file={f}
              way={way}
              downloaded={downloaded}
              job={job}
              inWebQueue={inWebQueue}
              onDownload={() => onDownload(f)}
              onInstall={onInstall}
              onChooseFomod={onChooseFomod}
              onChooseRoot={onChooseRoot}
            />
            {way === "popup" && (
              <Button size="sm" variant="ghost" title="Открыть в обычной вкладке" onClick={() => onOpenBrowser(f.file_id)}>
                <ExternalLink size={13} />
              </Button>
            )}
          </div>
        );
      })}
    </div>
  );
}
