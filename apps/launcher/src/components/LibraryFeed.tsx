import { Download, Package, ThumbsUp, TriangleAlert } from "lucide-react";
import type { ReactNode } from "react";
import { api, type LibraryBuild } from "../api";
import { compactCount } from "../catalog";
import { formatBytes, plural } from "../format";
import { gameVersionLabel } from "../library";
import { Badge } from "./Badge";
import { Button } from "./Button";
import { TileSkeleton } from "./TileSkeleton";

const dayFormat = new Intl.DateTimeFormat("ru-RU");

export function Feed(props: {
  builds: LibraryBuild[] | null;
  total: number | null;
  loading: boolean;
  error: string | null;
  onRetry: () => void;
  more: (() => void) | null;
  onOpen?: (build: LibraryBuild) => void;
  badges?: (build: LibraryBuild) => ReactNode;
}) {
  const { builds, total, loading, error, onRetry, more, onOpen, badges } = props;
  return (
    <>
      {error && (
        <div className="panel flex items-center gap-3 px-4 py-3 text-[13px]">
          <TriangleAlert size={16} className="shrink-0 text-bad" />
          <span className="flex-1">{error}</span>
          <Button size="sm" onClick={onRetry}>Повторить</Button>
        </div>
      )}
      {total !== null && !loading && (
        <div className="font-mono text-xs text-muted tabular-nums">
          {total === 0 ? "Ничего не нашлось." : `${total} ${plural(total, "сборка", "сборки", "сборок")}`}
        </div>
      )}
      <div className="grid grid-cols-[repeat(auto-fill,minmax(19rem,1fr))] gap-4">
        {builds?.map((b) => <BuildTile key={b.id} build={b} onOpen={onOpen} badges={badges?.(b)} />)}
        {loading && Array.from({ length: builds?.length ? 4 : 12 }, (_, i) => <TileSkeleton key={`s${i}`} />)}
      </div>
      {more && !loading && !error && (
        <div className="flex justify-center">
          <Button onClick={more}>Показать ещё</Button>
        </div>
      )}
    </>
  );
}

export function BuildTile({ build, onOpen, badges }: { build: LibraryBuild; onOpen?: (build: LibraryBuild) => void; badges?: ReactNode }) {
  const gameVersion = gameVersionLabel(build.gameVersion);
  return (
    <button onClick={() => (onOpen ? onOpen(build) : void api.openUrl(build.url))} title={onOpen ? build.name : build.url}
      className="panel flex flex-col overflow-hidden text-left transition-colors hover:border-accent/40">
      <div className="relative">
        {build.image
          ? <img src={build.image} alt="" loading="lazy" decoding="async" className="aspect-video w-full bg-raised object-cover" />
          : <div className="aspect-video w-full bg-raised" />}
        <div className="absolute top-2 right-2 flex gap-1">
          {badges}
          {build.adult && <Badge variant="warning">18+</Badge>}
          {gameVersion && <Badge variant="secondary">Игра {gameVersion}</Badge>}
        </div>
      </div>
      <div className="flex flex-1 flex-col gap-1.5 px-4 py-3.5">
        <div className="line-clamp-2 text-[14px] leading-snug font-medium">{build.name}</div>
        <div className="truncate text-[12px] text-faint">{[build.author, ...build.tags.slice(0, 2)].filter(Boolean).join(" · ")}</div>
        <div className="line-clamp-3 text-[13px] leading-relaxed text-muted">{build.summary}</div>
        <div className="mt-auto flex items-center gap-3 pt-1 font-mono text-[11px] text-faint tabular-nums">
          {build.mods !== null && (
            <span className="flex items-center gap-1" title="Модов">
              <Package size={11} />
              {build.mods}
            </span>
          )}
          {build.size !== null && <span title="Размер загрузки">{formatBytes(build.size)}</span>}
          {build.endorsements !== null && (
            <span className="flex items-center gap-1" title="Одобрения">
              <ThumbsUp size={11} />
              {compactCount(build.endorsements)}
            </span>
          )}
          {build.downloads !== null && (
            <span className="flex items-center gap-1" title="Загрузки">
              <Download size={11} />
              {compactCount(build.downloads)}
            </span>
          )}
          <span className="ml-auto" title={build.version ? `Версия ${build.version}` : undefined}>
            {build.updatedAt ? dayFormat.format(new Date(build.updatedAt)) : ""}
          </span>
        </div>
      </div>
    </button>
  );
}
