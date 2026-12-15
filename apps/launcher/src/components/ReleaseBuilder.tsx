import { CircleCheck, Hammer, ListPlus, Rocket, Search } from "lucide-react";
import { useEffect, useState } from "react";
import { api, type BuildInfo, type BuiltRelease, type Pending, type VerifyReport } from "../api";
import { formatBytes, plural } from "../format";
import { activeInstance, useApp } from "../store";
import { Badge } from "./Badge";
import { Button } from "./Button";
import { Chip } from "./Chip";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "./Collapsible";
import { FileDetailsPanel, FileSummaryInline, ReleaseWarnings } from "./ReleaseFileRows";
import { segmentedGroupClassName } from "./SegmentedControl";
import { UpdateProgress } from "./UpdateProgress";
import {
  buildFileGroups,
  classifyRepacked,
  countRepacked,
  filterRepacked,
  sortRepacked,
  type RepackedFilter,
  type RepackedKind,
} from "./releaseReview";

function nextVersion(v: string | null): string {
  const m = v?.match(/^(.*?)(\d+)$/);
  return m ? `${m[1]}${Number(m[2]) + 1}` : "";
}

function draftNotes(pending: Pending, report: VerifyReport | null, mods: BuildInfo["mods"]): string[] {
  const title = (folder: string, id?: string) => {
    const row = mods.find((m) => m.kind === "mod" && (id ? m.id === id : m.name === folder));
    return row?.kind === "mod" ? (row.title ?? row.name) : folder;
  };
  const updated = (report?.damaged ?? []).flatMap((d) => (d.id && d.problem.kind !== "missingFolder" ? [title(d.folder, d.id)] : []));
  return [
    ...pending.added.map((f) => `Добавлен ${f}`),
    ...updated.map((t) => `Обновлён ${t}`),
    ...pending.removed.map((f) => `Удалён ${title(f)}`),
  ];
}

const REPACKED_BADGE: Record<RepackedKind, { text: string; variant: "warning" | "secondary" | "success" }> = {
  settings: { text: "только настройки", variant: "warning" },
  changed: { text: "изменён", variant: "secondary" },
  new: { text: "новый", variant: "success" },
};

export function ReleaseBuilder({
  canPublish,
  pending,
  firstRelease = false,
  publishedVersion = null,
  repo = null,
}: {
  canPublish: boolean;
  pending: Pending | null;
  firstRelease?: boolean;
  publishedVersion?: string | null;
  repo?: string | null;
}) {
  const { status, settings, games, build, verifyReport, authorRun, built, published, refreshBuilt, startAuthorJob } = useApp();
  const installed = status?.installedVersion ?? null;
  const defaultName = activeInstance(settings)?.name || repo?.split("/")[1] || games?.games.find((g) => g.id === settings?.activeGame)?.name || "";
  const [form, setForm] = useState({
    name: firstRelease ? defaultName : "",
    version: firstRelease ? "1.0.0" : nextVersion(publishedVersion ?? build?.latestVersion ?? installed),
    gameVersion: build?.gameVersion ?? status?.gamePatch ?? "",
    notes: "",
  });
  const [about, setAbout] = useState({
    description: build?.about?.description ?? "",
    author: build?.about?.author ?? "",
    cover: build?.about?.cover ?? "",
  });
  const [editing, setEditing] = useState(false);
  const [preflight, setPreflight] = useState<string[]>([]);

  useEffect(() => {
    void refreshBuilt();
  }, [refreshBuilt, repo]);
  useEffect(() => {
    const timer = setTimeout(() => {
      api.authorPreflight(form.gameVersion).then(setPreflight, () => setPreflight([]));
    }, 400);
    return () => clearTimeout(timer);
  }, [form.gameVersion, pending]);
  useEffect(() => {
    const patch = build?.gameVersion || status?.gamePatch || "";
    setForm((f) => ({
      ...f,
      name: f.name || (firstRelease ? defaultName : ""),
      gameVersion: f.gameVersion || patch,
    }));
  }, [build?.gameVersion, status?.gamePatch, firstRelease, defaultName]);
  useEffect(() => {
    const saved = build?.about;
    if (!saved) return;
    setAbout((a) => (a.description || a.author || a.cover ? a : { description: saved.description ?? "", author: saved.author ?? "", cover: saved.cover ?? "" }));
  }, [build?.about]);

  if (authorRun) {
    return (
      <div className="space-y-3">
        <div className="text-[13px] text-muted">
          {authorRun.job === "build"
            ? "Упаковка. Неизменённые моды не перечитываются; отмена сработает после текущего мода, а следующая сборка продолжит с того же места."
            : authorRun.job === "promote"
              ? "Выпуск в релиз. Части не загружаются: копируется манифест беты."
              : "Публикация в бету. Загруженные части не загружаются повторно: после обрыва просто опубликуйте ещё раз."}
        </div>
        <UpdateProgress progress={authorRun.progress} onCancel={api.authorCancel} />
        {authorRun.log.length > 0 && (
          <ul className="space-y-0.5 font-mono text-xs text-muted">
            {authorRun.log.map((l, i) => (
              <li key={i} className="truncate" title={l}>
                {l}
              </li>
            ))}
          </ul>
        )}
      </div>
    );
  }

  if (built && !editing) {
    return (
      <BuiltReleaseReview
        built={built}
        canPublish={canPublish}
        onPublish={() => startAuthorJob("publish", api.authorPublish)}
        onRebuild={() => setEditing(true)}
      />
    );
  }

  const notes = form.notes.split("\n").map((n) => n.trim()).filter(Boolean);
  const draft = pending ? draftNotes(pending, verifyReport, build?.mods ?? []).filter((n) => !notes.includes(n)) : [];
  const submit = () => {
    setEditing(false);
    void startAuthorJob("build", () =>
      api.authorBuild(form.version, form.gameVersion, notes, firstRelease ? form.name.trim() : null, about),
    );
  };

  return (
    <div className="space-y-4">
      {published && (
        <div className="flex items-start gap-2 text-[13px]">
          <CircleCheck size={15} className="mt-0.5 shrink-0 text-ok" />
          <span>
            Версия {published} опубликована в бету. Её видят игроки с включённой бетой; всем остальным её отдаёт кнопка
            «Выпустить в релиз» ниже. GitHub может несколько минут отдавать старый манифест.
          </span>
        </div>
      )}
      {firstRelease && (
        <Labeled label="Название сборки">
          <TextInput value={form.name} onChange={(name) => setForm({ ...form, name })} />
        </Labeled>
      )}
      <div className="grid grid-cols-2 gap-3">
        <Labeled label="Версия сборки">
          <TextInput value={form.version} onChange={(version) => setForm({ ...form, version })} />
        </Labeled>
        <Labeled label="Патч игры">
          <TextInput value={form.gameVersion} onChange={(gameVersion) => setForm({ ...form, gameVersion })} />
        </Labeled>
      </div>
      <details className="group rounded-lg border border-line px-3 py-2">
        <summary className="cursor-pointer text-[13px] text-muted select-none hover:text-fg">Карточка в библиотеке сборок</summary>
        <div className="space-y-3 pt-3">
          <Labeled label="Описание">
            <TextInput value={about.description} onChange={(description) => setAbout({ ...about, description })} />
          </Labeled>
          <div className="grid grid-cols-2 gap-3">
            <Labeled label="Автор">
              <TextInput value={about.author} onChange={(author) => setAbout({ ...about, author })} />
            </Labeled>
            <Labeled label="Обложка — ссылка https на картинку 16:9">
              <TextInput value={about.cover} onChange={(cover) => setAbout({ ...about, cover })} />
            </Labeled>
          </div>
        </div>
      </details>
      <Labeled label="Что изменилось — по строке на пункт, игроки увидят это в лаунчере">
        <textarea
          value={form.notes}
          rows={4}
          onChange={(e) => setForm({ ...form, notes: e.target.value })}
          className="w-full rounded-control border border-input bg-input/32 px-3 py-2.5 text-[13px] outline-none focus:border-accent/64 focus:ring-2 focus:ring-accent/16"
        />
      </Labeled>
      {draft.length > 0 && (
        <Button variant="ghost" className="-mt-2" onClick={() => setForm({ ...form, notes: [...notes, ...draft].join("\n") })}>
          <ListPlus size={15} />
          Добавить из изменений: {draft.length}
        </Button>
      )}
      <ReleaseWarnings items={preflight} />
      <div className="flex items-center gap-3">
        <Button variant="primary" onClick={submit} disabled={!form.version.trim() || !form.gameVersion.trim() || (firstRelease && !form.name.trim())}>
          <Hammer size={15} />
          Собрать {form.version}
        </Button>
        {editing && (
          <Button variant="ghost" onClick={() => setEditing(false)}>
            Отмена
          </Button>
        )}
      </div>
      <p className="text-[13px] text-faint">
        {firstRelease
          ? "Закройте игру и MO2. Первый выпуск упакует активный профиль MO2 и все моды выше разделителя LYNO USER MODS (если он есть)."
          : "Закройте игру и MO2. Сборка упаковывает только новые и изменённые моды; моды под LYNO USER MODS в неё не попадают."}
      </p>
    </div>
  );
}

function BuiltReleaseReview({
  built,
  canPublish,
  onPublish,
  onRebuild,
}: {
  built: BuiltRelease;
  canPublish: boolean;
  onPublish: () => void;
  onRebuild: () => void;
}) {
  const [filter, setFilter] = useState<RepackedFilter>("all");
  const [query, setQuery] = useState("");
  const sorted = sortRepacked(built.repacked);
  const counts = countRepacked(sorted);
  const categoryCount = Number(counts.settings > 0) + Number(counts.changed > 0) + Number(counts.new > 0);
  const activeFilter: RepackedFilter = filter !== "all" && counts[filter] === 0 ? "all" : filter;
  const visible = filterRepacked(sorted, activeFilter, query);

  return (
    <div className="space-y-4">
      <div className="space-y-3 rounded-xl border border-line bg-surface/60 p-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <div className="flex items-center gap-2">
              <span className="text-[15px] font-medium">Версия {built.version} собрана</span>
              <Badge variant="success" size="sm">готово</Badge>
            </div>
            <div className="mt-1 font-mono text-xs text-muted tabular-nums">
              {built.restored
                ? `собрана в прошлый раз · ${built.mods} ${plural(built.mods, "мод", "мода", "модов")}`
                : `${built.mods} ${plural(built.mods, "мод", "мода", "модов")} · патч игры ${built.gameVersion} · к загрузке ${formatBytes(built.uploadSize)}`}
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="primary" disabled={!canPublish} onClick={onPublish}>
              <Rocket size={15} />
              Опубликовать {built.version} в бету
            </Button>
            <Button onClick={onRebuild}>Собрать заново</Button>
          </div>
        </div>
        {!canPublish && <div className="text-[13px] text-warn">Сначала сохраните токен GitHub в разделе «Доступ» ниже.</div>}
        <p className="text-[12.5px] text-faint">
          Сначала загрузятся новые части и лаунчер проверит их скачивание. Затем версию увидят игроки с бетой; остальным
          её откроет «Выпустить в релиз».
        </p>
      </div>

      <ReleaseWarnings items={built.warnings} />

      {built.notes.length > 0 && (
        <div className="rounded-xl border border-line/60 bg-bg/60 px-3.5 py-2.5">
          <Collapsible defaultOpen={built.notes.length <= 5}>
            <CollapsibleTrigger className="text-[13px] text-muted hover:text-fg">
              <span className="font-medium text-fg">Описание для игроков</span>
              <Badge variant="secondary" size="sm" className="ml-auto font-mono tabular-nums">
                {built.notes.length}
              </Badge>
            </CollapsibleTrigger>
            <CollapsiblePanel>
              <ul className="mt-2 max-h-48 list-inside list-disc space-y-1 overflow-y-auto border-t border-line/50 pt-2 pl-5 text-[13px] text-muted">
                {built.notes.map((n, i) => (
                  <li key={`${n}-${i}`}>{n}</li>
                ))}
              </ul>
            </CollapsiblePanel>
          </Collapsible>
        </div>
      )}

      {counts.total > 0 && (
        <div className="space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            {categoryCount > 1 ? (
              <div role="group" aria-label="Фильтр изменений выпуска" className={segmentedGroupClassName}>
                <Chip active={activeFilter === "all"} onClick={() => setFilter("all")} count={counts.total}>
                  Все
                </Chip>
                {counts.settings > 0 && (
                  <Chip active={activeFilter === "settings"} onClick={() => setFilter("settings")} count={counts.settings}>
                    Только настройки
                  </Chip>
                )}
                {counts.changed > 0 && (
                  <Chip active={activeFilter === "changed"} onClick={() => setFilter("changed")} count={counts.changed}>
                    Изменены
                  </Chip>
                )}
                {counts.new > 0 && (
                  <Chip active={activeFilter === "new"} onClick={() => setFilter("new")} count={counts.new}>
                    Новые
                  </Chip>
                )}
              </div>
            ) : (
              <span className="text-xs font-medium text-muted">
                Войдёт в выпуск: {counts.total} {plural(counts.total, "пакет", "пакета", "пакетов")}
              </span>
            )}
            {counts.total > 6 && (
              <label className="relative min-w-44 flex-1 sm:max-w-56">
                <Search size={14} className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-faint" />
                <input
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Поиск мода или файла"
                  spellCheck={false}
                  className="h-7 w-full rounded-control border border-input bg-input/32 pr-2.5 pl-8 text-xs outline-none placeholder:text-faint focus:border-accent/64 focus:ring-2 focus:ring-accent/16"
                />
              </label>
            )}
          </div>

          <ul className="max-h-[420px] divide-y divide-line/60 overflow-y-auto rounded-xl border border-line/60 bg-bg/60">
            {visible.length === 0 ? (
              <li className="px-4 py-3 text-[13px] text-muted">Ничего не найдено</li>
            ) : (
              visible.map((r) => {
                const kind = classifyRepacked(r);
                const badge = REPACKED_BADGE[kind];
                const label = r.name === "base" ? "Mod Organizer 2 и профиль" : r.name;
                const groups = r.files ? buildFileGroups(r.files) : [];
                if (groups.length === 0) {
                  return (
                    <li key={r.name} className="flex items-center gap-2.5 px-3.5 py-2 pl-9 text-[13px]">
                      <span className="min-w-0 flex-1 truncate" title={label}>
                        {label}
                      </span>
                      <Badge variant={badge.variant} size="sm">
                        {badge.text}
                      </Badge>
                      <span className="w-20 shrink-0 text-right font-mono text-xs text-muted tabular-nums">
                        {formatBytes(r.size)}
                      </span>
                    </li>
                  );
                }
                return (
                  <li key={r.name}>
                    <Collapsible>
                      <CollapsibleTrigger className="gap-2.5 rounded-none px-3.5 py-2 text-[13px] hover:bg-raised/50">
                        <span className="min-w-0 flex-1 truncate" title={label}>
                          {label}
                        </span>
                        <FileSummaryInline groups={groups} />
                        <Badge variant={badge.variant} size="sm">
                          {badge.text}
                        </Badge>
                        <span className="w-20 shrink-0 text-right font-mono text-xs text-muted tabular-nums">
                          {formatBytes(r.size)}
                        </span>
                      </CollapsibleTrigger>
                      <CollapsiblePanel>
                        <FileDetailsPanel groups={groups} />
                      </CollapsiblePanel>
                    </Collapsible>
                  </li>
                );
              })
            )}
          </ul>
        </div>
      )}

      {!built.restored && counts.total === 0 && (
        <div className="text-[13px] text-muted">Все моды взяты из прошлых версий: изменится только список модов и описание.</div>
      )}
      {counts.settings > 0 && (
        <p className="text-[12.5px] text-faint">
          «Только настройки» обычно значит, что игра переписала конфиг мода. Если не хотите отдавать его игрокам, верните
          опубликованную версию в меню мода на странице модов и соберите заново.
        </p>
      )}
    </div>
  );
}

function Labeled({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="block">
      <span className="mb-1.5 block text-[13px] text-muted">{label}</span>
      {children}
    </label>
  );
}

function TextInput({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  return (
    <input
      value={value}
      spellCheck={false}
      onChange={(e) => onChange(e.target.value)}
      className="h-9 w-full rounded-control border border-input bg-input/32 px-3 font-mono text-[13px] outline-none focus:border-accent/64 focus:ring-2 focus:ring-accent/16"
    />
  );
}
