import {
  Check,
  ExternalLink,
  Layers,
  Link2,
  Loader2,
  Package,
  Search,
  ShieldAlert,
  ShieldCheck,
  TriangleAlert,
  X,
} from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { useMemo, useState } from "react";
import { api, type TesseraBuild } from "../../api";
import { formatBytes } from "../../format";
import { filterBuilds, gameVersionLabel } from "../../library";
import { Badge } from "../Badge";
import { Button } from "../Button";
import { Skeleton } from "../Skeleton";

interface BuildShowcaseProps {
  gameName: string;
  builds: TesseraBuild[];
  loading: boolean;
  error: string | null;
  registryUnavailable: boolean;
  selected: TesseraBuild | null;
  onSelect: (build: TesseraBuild) => void;
  onRetry: () => void;
  onPreviewLink: (input: string) => Promise<void>;
}

export function BuildShowcase({
  gameName,
  builds,
  loading,
  error,
  registryUnavailable,
  selected,
  onSelect,
  onRetry,
  onPreviewLink,
}: BuildShowcaseProps) {
  const [query, setQuery] = useState("");
  const [linkOpen, setLinkOpen] = useState(false);
  const [linkInput, setLinkInput] = useState("");
  const [linkBusy, setLinkBusy] = useState(false);
  const [linkError, setLinkError] = useState<string | null>(null);

  const shown = useMemo(() => filterBuilds(builds, query, false), [builds, query]);
  const showSearch = builds.length > 1 || query.length > 0;
  const showLinkForm = linkOpen || (!loading && !error && builds.length === 0);

  const submitLink = async () => {
    const value = linkInput.trim();
    if (!value) return;
    setLinkBusy(true);
    setLinkError(null);
    try {
      await onPreviewLink(value);
      setLinkInput("");
      setLinkOpen(false);
    } catch (e) {
      setLinkError(e instanceof Error ? e.message : String(e));
    } finally {
      setLinkBusy(false);
    }
  };

  return (
    <div className="mx-auto flex min-h-full w-full max-w-5xl flex-col items-center justify-center px-8 py-6 text-center">
      <h1 className="text-[27px] leading-tight font-semibold tracking-tight">Выберите сборку.</h1>
      <p className="mt-2 max-w-[540px] text-[14px] leading-relaxed text-muted">
        Проверенные сборки для {gameName} ставятся и обновляются сами. Можно добавить любую другую по ссылке.
      </p>

      <div className="mt-5 flex w-full max-w-2xl flex-wrap items-center justify-center gap-2">
        {showSearch && (
          <label className="relative min-w-56 flex-1 max-w-72">
            <Search size={14} className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-faint" />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => e.key === "Escape" && setQuery("")}
              placeholder="Поиск по названию или автору"
              spellCheck={false}
              className="h-9 w-full rounded-xl bg-white/[0.04] pr-8 pl-9 text-[13px] text-fg ring-1 ring-line backdrop-blur-md outline-none placeholder:text-faint focus:ring-accent/64"
            />
            {query && (
              <button
                type="button"
                aria-label="Очистить поиск"
                onClick={() => setQuery("")}
                className="absolute top-1/2 right-2 -translate-y-1/2 rounded p-0.5 text-faint hover:text-fg"
              >
                <X size={13} />
              </button>
            )}
          </label>
        )}
        <button
          type="button"
          onClick={() => {
            setLinkOpen((v) => !v);
            setLinkError(null);
          }}
          className={`inline-flex h-9 items-center gap-2 rounded-xl px-3.5 text-[13px] ring-1 backdrop-blur-md transition-colors ${
            showLinkForm ? "bg-accent/10 text-accent ring-accent/50" : "bg-white/[0.04] text-muted ring-line hover:bg-white/[0.07] hover:text-fg"
          }`}
        >
          <Link2 size={14} />
          Добавить по ссылке
        </button>
      </div>

      <AnimatePresence initial={false}>
        {showLinkForm && (
          <motion.form
            key="link-form"
            initial={{ opacity: 0, height: 0 }}
            animate={{ opacity: 1, height: "auto" }}
            exit={{ opacity: 0, height: 0 }}
            className="w-full max-w-xl overflow-hidden"
            onSubmit={(e) => {
              e.preventDefault();
              void submitLink();
            }}
          >
            <div className="mt-3 flex gap-2">
              <label className="relative min-w-0 flex-1">
                <Link2 size={14} className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-faint" />
                <input
                  value={linkInput}
                  onChange={(e) => {
                    setLinkInput(e.target.value);
                    setLinkError(null);
                  }}
                  placeholder="Ссылка на manifest.json, репозиторий GitHub или tessera://"
                  spellCheck={false}
                  className="h-9 w-full rounded-xl bg-white/[0.04] pr-3 pl-9 font-mono text-[12px] text-fg ring-1 ring-line backdrop-blur-md outline-none placeholder:font-sans placeholder:text-faint focus:ring-accent/64"
                />
              </label>
              <Button type="submit" size="lg" disabled={linkBusy || !linkInput.trim()}>
                {linkBusy && <Loader2 size={14} className="animate-spin" />}
                Найти
              </Button>
            </div>
            {linkError && <p className="mt-2 text-left text-[12px] text-bad">{linkError}</p>}
          </motion.form>
        )}
      </AnimatePresence>

      {registryUnavailable && (
        <div className="mt-4 flex max-w-xl items-center gap-2 rounded-xl bg-warn/10 px-3.5 py-2 text-[12px] text-warn ring-1 ring-warn/25 backdrop-blur-md">
          <TriangleAlert size={14} className="shrink-0" />
          Список проверенных сборок сейчас недоступен: показаны только добавленные вами.
        </div>
      )}

      {error && (
        <div className="mt-5 flex w-full max-w-xl items-center gap-3 rounded-xl bg-white/[0.04] px-4 py-3 text-left text-[13px] ring-1 ring-bad/30 backdrop-blur-md">
          <TriangleAlert size={16} className="shrink-0 text-bad" />
          <span className="flex-1 text-muted">{error}</span>
          <Button size="sm" onClick={onRetry}>
            Повторить
          </Button>
        </div>
      )}

      {loading && builds.length === 0 && (
        <div className="mt-6 flex w-full max-w-[660px] flex-col overflow-hidden rounded-2xl bg-white/[0.035] ring-1 ring-line backdrop-blur-md sm:flex-row">
          <Skeleton className="aspect-video w-full rounded-none sm:aspect-auto sm:w-[270px]" />
          <div className="flex flex-1 flex-col gap-3 p-5">
            <Skeleton shape="pill" className="h-4 w-44" />
            <Skeleton shape="pill" className="h-3 w-24" />
            <Skeleton shape="pill" className="h-3 w-full" />
            <Skeleton shape="pill" className="h-3 w-4/5" />
          </div>
        </div>
      )}

      {!loading && !error && shown.length === 0 && (
        <p className="mt-6 max-w-md text-[13px] text-muted">
          {builds.length === 0
            ? `Для ${gameName} пока нет проверенных сборок в общем списке — вставьте ссылку на manifest.json или репозиторий GitHub выше.`
            : "По этому запросу ничего не нашлось."}
        </p>
      )}

      {shown.length === 1 && (
        <div className="mt-6 w-full max-w-[660px]">
          <BuildCard build={shown[0]} active={selected?.manifest === shown[0].manifest} featured onSelect={() => onSelect(shown[0])} />
        </div>
      )}

      {shown.length >= 2 && (
        <div
          className={`mt-6 grid w-full gap-4 ${
            shown.length === 2 ? "max-w-[700px] grid-cols-1 sm:grid-cols-2" : "max-w-[960px] grid-cols-1 sm:grid-cols-2 lg:grid-cols-3"
          }`}
        >
          {shown.map((b) => (
            <BuildCard key={b.id} build={b} active={selected?.manifest === b.manifest} onSelect={() => onSelect(b)} />
          ))}
        </div>
      )}

      {selected && !selected.verified && (
        <div className="mt-4 flex w-full max-w-[660px] items-start gap-2.5 rounded-xl bg-warn/10 px-4 py-3 text-left text-[12px] leading-relaxed text-warn ring-1 ring-warn/25 backdrop-blur-md">
          <ShieldAlert size={15} className="mt-0.5 shrink-0" />
          <span>
            Эту сборку не проверяли. Она ставит Mod Organizer 2 и моды от своего автора, среди них бывают программы (DLL, скрипты). Ставьте только сборки тех, кому доверяете.
          </span>
        </div>
      )}
    </div>
  );
}

function BuildCard({
  build,
  active,
  featured,
  onSelect,
}: {
  build: TesseraBuild;
  active: boolean;
  featured?: boolean;
  onSelect: () => void;
}) {
  const gameVersion = gameVersionLabel(build.gameVersion);
  return (
    <div
      role="button"
      tabIndex={0}
      aria-pressed={active}
      onClick={onSelect}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onSelect();
        }
      }}
      className={`group relative flex cursor-pointer overflow-hidden rounded-2xl text-left ring-1 backdrop-blur-md transition-[background-color,box-shadow] outline-none focus-visible:ring-2 focus-visible:ring-accent ${
        featured ? "flex-col sm:flex-row" : "flex-col"
      } ${
        active
          ? "bg-accent/[0.07] ring-accent shadow-[0_0_32px_-8px_rgb(243_230_0/0.35)]"
          : "bg-white/[0.035] ring-line hover:bg-white/[0.06] hover:ring-white/20"
      }`}
    >
      <div className={`relative shrink-0 overflow-hidden bg-raised ${featured ? "aspect-video w-full sm:aspect-auto sm:w-[270px]" : "aspect-video w-full"}`}>
        {build.image ? (
          <img src={build.image} alt="" draggable={false} className="h-full w-full object-cover transition-transform duration-500 group-hover:scale-[1.03]" />
        ) : (
          <div className="grid h-full w-full place-items-center text-faint">
            <Layers size={28} />
          </div>
        )}
        <div className="pointer-events-none absolute inset-0 bg-[linear-gradient(to_bottom,transparent_50%,rgb(0_0_0/0.55))]" />
        <div className="absolute top-2.5 right-2.5 flex flex-wrap justify-end gap-1">
          {build.installed && <Badge variant="success">Установлена</Badge>}
          {!build.verified && <Badge variant="warning">Не проверена</Badge>}
          {gameVersion && <Badge variant="secondary">Игра {gameVersion}</Badge>}
        </div>
        {active && (
          <motion.span
            layoutId="build-check"
            className="absolute top-2.5 left-2.5 flex size-5 items-center justify-center rounded-full bg-accent text-accent-fg shadow-md"
          >
            <Check size={12} strokeWidth={3} />
          </motion.span>
        )}
      </div>
      <div className="flex min-w-0 flex-1 flex-col p-4 sm:p-5">
        <div className="flex items-center gap-1.5">
          <span className="truncate text-[15px] font-semibold text-fg">{build.name}</span>
          {build.verified && <ShieldCheck size={15} className="shrink-0 text-ok" />}
        </div>
        <div className="mt-0.5 truncate text-[12px] text-faint">{build.author}</div>
        {build.summary && <p className="mt-2 line-clamp-3 text-[13px] leading-relaxed text-muted">{build.summary}</p>}
        <div className="mt-auto flex flex-wrap items-center gap-x-3 gap-y-1 pt-3 font-mono text-[11px] text-faint tabular-nums">
          {build.version && <span>v{build.version}</span>}
          {build.mods !== null && (
            <span className="inline-flex items-center gap-1" title="Модов">
              <Package size={11} />
              {build.mods}
            </span>
          )}
          {build.size !== null && <span title="Размер загрузки">{formatBytes(build.size)}</span>}
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              void api.openUrl(build.url);
            }}
            className="ml-auto inline-flex items-center gap-1 font-sans text-[12px] text-muted transition-colors hover:text-fg"
          >
            <ExternalLink size={12} />
            Страница
          </button>
        </div>
      </div>
    </div>
  );
}
