import { RefreshCw, Search, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { api, type CollectionSort, type LibraryBuild, type LibraryPage } from "../api";
import { BetaBadge } from "../components/BetaBadge";
import { Button } from "../components/Button";
import { Checkbox } from "../components/Checkbox";
import { Feed } from "../components/LibraryFeed";
import { PageTitle } from "../components/PageTitle";
import { SegmentedGroup, SegmentedItem } from "../components/SegmentedControl";
import { TesseraLibrary } from "../components/TesseraLibrary";
import { filterBuilds } from "../library";
import { useApp } from "../store";

type Source = "tessera" | "nexus" | "wabbajack";

const SOURCES: [Source, string][] = [
  ["tessera", "Tessera"],
  ["nexus", "Nexus Collections"],
  ["wabbajack", "Wabbajack"],
];

const SORTS: [CollectionSort, string][] = [
  ["downloads", "Популярные"],
  ["endorsements", "Одобренные"],
  ["updated", "Обновлённые"],
];

const HINTS: Record<Source, string> = {
  tessera: "Сборки Tessera лаунчер ставит и обновляет сам, ваши моды остаются нетронутыми. Проверенные сборки отобраны вручную, любую другую можно добавить по ссылке.",
  nexus: "Коллекции Nexus ставятся через Vortex или плагин коллекций для MO2. Открывается страница коллекции на Nexus.",
  wabbajack: "Списки Wabbajack ставятся приложением Wabbajack в отдельную папку MO2. Открывается описание списка.",
};

const SEARCH_DELAY_MS = 400;

export function Builds() {
  const game = useApp((s) => s.settings?.activeGame ?? "");
  const linked = useApp((s) => s.libraryLink !== null);
  const [source, setSource] = useState<Source>("tessera");
  const [input, setInput] = useState("");
  const [text, setText] = useState("");
  const [sort, setSort] = useState<CollectionSort>("downloads");
  const [adult, setAdult] = useState(false);

  useEffect(() => {
    if (text === input) return;
    const timer = setTimeout(() => setText(input), SEARCH_DELAY_MS);
    return () => clearTimeout(timer);
  }, [input, text]);

  useEffect(() => {
    if (linked) setSource("tessera");
  }, [linked]);

  const clear = () => {
    setInput("");
    setText("");
  };

  return (
    <div className="mx-auto max-w-[1800px] space-y-5">
      <PageTitle>
        <span className="flex items-center gap-2">
          Сборки
          <BetaBadge />
        </span>
      </PageTitle>

      <div className="flex flex-wrap items-center gap-3">
        <SegmentedGroup aria-label="Источник сборок" value={[source]} onValueChange={([next]) => next && setSource(next as Source)}>
          {SOURCES.map(([id, label]) => (
            <SegmentedItem key={id} value={id}>{label}</SegmentedItem>
          ))}
        </SegmentedGroup>
        <label className="relative w-72">
          <Search size={15} className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-faint" />
          <input
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => e.key === "Escape" && clear()}
            placeholder="Поиск по названию или автору"
            spellCheck={false}
            className="h-8 w-full rounded-control border border-input bg-surface pr-8 pl-9 text-[13px] outline-none placeholder:text-faint focus:border-accent/64 focus:ring-2 focus:ring-accent/16"
          />
          {input && (
            <button type="button" aria-label="Очистить поиск" onClick={clear}
              className="absolute top-1/2 right-2 -translate-y-1/2 rounded p-0.5 text-faint hover:bg-raised hover:text-fg">
              <X size={13} />
            </button>
          )}
        </label>
        {source === "nexus" && (
          <SegmentedGroup aria-label="Порядок коллекций" value={[sort]} onValueChange={([next]) => next && setSort(next as CollectionSort)}>
            {SORTS.map(([id, label]) => (
              <SegmentedItem key={id} value={id}>{label}</SegmentedItem>
            ))}
          </SegmentedGroup>
        )}
        {source !== "tessera" && <label className={`flex h-8 cursor-pointer items-center gap-2 rounded-control border border-input bg-surface px-3 text-[13px] transition-colors ${
          adult ? "text-fg" : "text-muted hover:text-fg"
        }`}>
          <Checkbox checked={adult} onChange={setAdult} />
          <span>Показывать 18+</span>
        </label>}
      </div>

      <p className="text-[13px] text-muted">{HINTS[source]}</p>

      {source === "tessera" && <TesseraLibrary key={game} text={text} />}
      {source === "nexus" && <Collections key={game} text={text} sort={sort} adult={adult} />}
      {source === "wabbajack" && <Wabbajack key={game} text={text} adult={adult} />}
    </div>
  );
}

function Collections({ text, sort, adult }: { text: string; sort: CollectionSort; adult: boolean }) {
  const [page, setPage] = useState<LibraryPage | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const request = useRef(0);

  const load = async (from: LibraryPage | null) => {
    const id = ++request.current;
    setLoading(true);
    setError(null);
    try {
      const next = await api.libraryCollections({ text, sort, adult, offset: from?.builds.length ?? 0 });
      if (id !== request.current) return;
      setPage(from ? { total: next.total, builds: [...from.builds, ...next.builds] } : next);
    } catch (e) {
      if (id === request.current) setError(String(e));
    } finally {
      if (id === request.current) setLoading(false);
    }
  };

  useEffect(() => {
    setPage(null);
    void load(null);
  }, [text, sort, adult]);

  return (
    <Feed
      builds={page?.builds ?? null}
      total={page?.total ?? null}
      loading={loading}
      error={error}
      onRetry={() => void load(page)}
      more={page && page.builds.length < page.total ? () => void load(page) : null}
    />
  );
}

function Wabbajack({ text, adult }: { text: string; adult: boolean }) {
  const [builds, setBuilds] = useState<LibraryBuild[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = async (refresh: boolean) => {
    setLoading(true);
    setError(null);
    try {
      setBuilds(await api.libraryWabbajack(refresh));
    } catch (e) {
      setError(String(e));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load(false);
  }, []);

  const shown = useMemo(() => (builds ? filterBuilds(builds, text, adult) : null), [builds, text, adult]);
  return (
    <>
      {builds && (
        <Button size="sm" disabled={loading} onClick={() => void load(true)}>
          <RefreshCw size={13} className={loading ? "animate-spin" : ""} />
          Обновить списки
        </Button>
      )}
      <Feed builds={shown} total={shown?.length ?? null} loading={loading} error={error} onRetry={() => void load(true)} more={null} />
    </>
  );
}

