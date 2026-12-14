import { CircleCheck, Hammer, ListPlus, Rocket, TriangleAlert } from "lucide-react";
import { useEffect, useState } from "react";
import { api, type BuildInfo, type BuiltRelease, type Files, type Pending, type VerifyReport } from "../api";
import { formatBytes, plural } from "../format";
import { activeInstance, useApp } from "../store";
import { Button } from "./Button";
import { list } from "./Integrity";
import { UpdateProgress } from "./UpdateProgress";

/** "1.3.2" → "1.3.3"; empty when the last part isn't a number. */
function nextVersion(v: string | null): string {
  const m = v?.match(/^(.*?)(\d+)$/);
  return m ? `${m[1]}${Number(m[2]) + 1}` : "";
}

/**
 * Players read the notes: mods by title, only what they notice. Edited files are known once
 * "Файлы модов" has been checked.
 */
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

/** Build form → packing progress → review → publish progress. */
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
  const [editing, setEditing] = useState(false);
  const [preflight, setPreflight] = useState<string[]>([]);

  useEffect(() => {
    void refreshBuilt();
  }, [refreshBuilt, repo]);
  // Re-checked as the game version is typed (it is compared with the game's exe) and with the mod list.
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
      <div className="space-y-4">
        <div>
          <div className="text-sm">Версия {built.version} собрана</div>
          <div className="mt-0.5 font-mono text-xs text-muted tabular-nums">
            {built.restored
              ? `собрана в прошлый раз · ${built.mods} ${plural(built.mods, "мод", "мода", "модов")}`
              : `${built.mods} ${plural(built.mods, "мод", "мода", "модов")} · патч игры ${built.gameVersion} · к загрузке ${formatBytes(built.uploadSize)}`}
          </div>
        </div>

        {built.repacked.length > 0 && (
          <ul className="divide-y divide-line/60 overflow-hidden rounded-xl bg-bg/60">
            {built.repacked.map((r) => {
              const settingsOnly =
                r.files && r.files.changed.count + r.files.added.count + r.files.missing.count === 0;
              return (
                <li key={r.name} className="px-4 py-2 text-[13px]">
                  <div className="flex items-baseline gap-3">
                    <span className="min-w-0 flex-1 truncate">{r.name === "base" ? "Mod Organizer 2 и профиль" : r.name}</span>
                    <span className={settingsOnly ? "text-warn" : r.changed ? "text-muted" : "text-accent"}>
                      {settingsOnly ? "только настройки" : r.changed ? "изменён" : "новый"}
                    </span>
                    <span className="w-20 text-right font-mono text-xs text-muted tabular-nums">{formatBytes(r.size)}</span>
                  </div>
                  {r.files &&
                    fileLines(r.files).map((line) => (
                      <span key={line} className="block break-words text-muted">
                        {line}
                      </span>
                    ))}
                </li>
              );
            })}
          </ul>
        )}
        {!built.restored && built.repacked.length === 0 && (
          <div className="text-[13px] text-muted">Все моды взяты из прошлых версий: изменится только список модов и описание.</div>
        )}
        {built.repacked.some((r) => r.changed) && (
          <p className="text-[13px] text-faint">
            «Только настройки» обычно значит, что игра переписала конфиг мода. Если не хотите отдавать его игрокам, верните
            опубликованную версию в меню мода на странице модов и соберите заново. Где файлов не видно, их покажет «Файлы
            модов» выше.
          </p>
        )}

        <Warnings items={built.warnings} />

        {built.notes.length > 0 && (
          <ul className="list-inside list-disc text-[13px] text-muted">
            {built.notes.map((n) => (
              <li key={n}>{n}</li>
            ))}
          </ul>
        )}

        <div className="flex flex-wrap items-center gap-3">
          <Button variant="primary" disabled={!canPublish} onClick={() => startAuthorJob("publish", api.authorPublish)}>
            <Rocket size={15} />
            Опубликовать {built.version} в бету
          </Button>
          <Button onClick={() => setEditing(true)}>Собрать заново</Button>
          {!canPublish && <span className="text-[13px] text-muted">Сначала сохраните токен GitHub ниже</span>}
        </div>
        <p className="text-[13px] text-faint">
          Сначала загрузятся новые части и лаунчер проверит, что скачивается каждая часть сборки. Только после этого
          версию увидят игроки с бетой; остальным её откроет «Выпустить в релиз».
        </p>
      </div>
    );
  }

  const notes = form.notes.split("\n").map((n) => n.trim()).filter(Boolean);
  const draft = pending ? draftNotes(pending, verifyReport, build?.mods ?? []).filter((n) => !notes.includes(n)) : [];
  const submit = () => {
    setEditing(false);
    void startAuthorJob("build", () =>
      api.authorBuild(form.version, form.gameVersion, notes, firstRelease ? form.name.trim() : null),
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
      <Warnings items={preflight} />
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

function fileLines(f: NonNullable<BuiltRelease["repacked"][number]["files"]>): string[] {
  const count = (files: Files, verb: string) =>
    files.count > 0 ? [`${verb} ${files.count} ${plural(files.count, "файл", "файла", "файлов")}: ${list(files)}`] : [];
  return [
    ...count(f.changed, "Изменено"),
    ...count(f.added, "Добавлено"),
    ...count(f.missing, "Удалено"),
    ...(f.settings.count > 0 ? [`Настройки уйдут игрокам: ${list(f.settings)}`] : []),
  ];
}

function Warnings({ items }: { items: string[] }) {
  if (items.length === 0) return null;
  return (
    <ul className="space-y-1">
      {items.map((w) => (
        <li key={w} className="flex gap-2 text-[13px] break-words text-warn">
          <TriangleAlert size={14} className="mt-0.5 shrink-0" />
          {w}
        </li>
      ))}
    </ul>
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
