import { Check, FileSearch, History, ListTree, PackageCheck, RotateCw } from "lucide-react";
import { useEffect, useState } from "react";
import { api, type Channels, type Damaged, type Pending, type VerifyReport, type Versions } from "../api";
import { Badge } from "../components/Badge";
import { Button } from "../components/Button";
import { ChannelPromote } from "../components/ChannelPromote";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../components/Collapsible";
import { Credentials } from "../components/Credentials";
import { PageTitle } from "../components/PageTitle";
import { ReleaseBuilder } from "../components/ReleaseBuilder";
import { FileDetailsPanel, FileSummaryInline } from "../components/ReleaseFileRows";
import { releaseSections } from "../components/releaseSections";
import { buildDamagedFileGroups, buildModListGroups, buildSettingsFileGroups } from "../components/releaseReview";
import { Section } from "../components/Section";
import { UpdateProgress } from "../components/UpdateProgress";
import { WizardEditor } from "../components/wizard/WizardEditor";
import { useApp } from "../store";

export function Release() {
  const { settings, games, status, build, progress, verifyProgress, verifyReport, authorRun, verify, run, refreshStatus, refreshBuild, startRevert } = useApp();
  const [pending, setPending] = useState<Pending | null>(null);
  const [canPublish, setCanPublish] = useState(false);
  const [channels, setChannels] = useState<Channels | null>(null);
  const [channelsError, setChannelsError] = useState<string | null>(null);
  const [versions, setVersions] = useState<Versions | null>(null);
  const [revertTo, setRevertTo] = useState("");
  const [confirmRevert, setConfirmRevert] = useState(false);
  const installed = status?.installedVersion ?? null;
  const repo = games?.games.find((g) => g.id === settings?.activeGame)?.repo ?? null;

  const refresh = () => run(async () => setPending(await api.authorChanges()));
  const adopt = () =>
    run(async () => {
      await api.authorAdopt();
      useApp.setState({ verifyReport: null });
      await Promise.all([refreshStatus(), refreshBuild()]);
    });
  const revertedFrom = versions?.revertedFrom ?? null;
  const remoteVersion = channels?.beta ?? channels?.release ?? (build?.online ? build.latestVersion : null);
  const published = remoteVersion && remoteVersion !== installed && !revertedFrom ? remoteVersion : null;
  const firstRelease = !installed && !remoteVersion;
  useEffect(() => {
    if (installed) void refresh();
  }, [installed]);
  useEffect(() => {
    if (!canPublish) {
      setChannels(null);
      setChannelsError(null);
      return;
    }
    if (authorRun) return;
    let cancelled = false;
    void api.authorChannels().then(
      (c) => {
        if (cancelled) return;
        setChannels(c);
        setChannelsError(null);
      },
      (e) => {
        if (cancelled) return;
        setChannelsError(String(e));
      },
    );
    return () => {
      cancelled = true;
    };
  }, [canPublish, authorRun, repo]);
  useEffect(() => {
    setConfirmRevert(false);
    if (installed && canPublish) void run(async () => setVersions(await api.authorVersions()));
  }, [installed, canPublish, repo]);
  const edited = verifyReport?.damaged.filter((d) => d.id !== null).map((d) => d.folder) ?? [];
  const revertBuild = versions?.builds.find((b) => b.commit === revertTo) ?? versions?.builds[0] ?? null;

  const titleOf = (id: string | null, folder: string) => {
    if (id === null) return "Mod Organizer 2 и профиль";
    const row = build?.mods.find((m) => m.kind === "mod" && m.id === id);
    return row?.kind === "mod" ? (row.title ?? row.name) : folder;
  };

  if (!status?.mo2Installed) {
    return (
      <div className="mx-auto max-w-3xl space-y-6">
        <PageTitle>Выпуск</PageTitle>
        <p className="text-[13px] text-muted">
          Сначала установите или подключите Mod Organizer 2 в настройках.
        </p>
      </div>
    );
  }

  const baseSub = installed ? `изменения с версии ${installed}` : "первый выпуск";
  const sub = repo ? `${baseSub} · ${repo}` : baseSub;

  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <PageTitle sub={sub}>Выпуск</PageTitle>

      {published && (
        <div className="panel flex items-center gap-4 px-5 py-4">
          <div className="flex-1 text-[13px]">
            {installed
              ? `Опубликована версия ${published}, а установленной считается ${installed}.`
              : `В репозитории уже опубликована версия ${published}, а эта папка ещё не привязана к ней.`}
            <div className="mt-1 text-muted">
              {installed
                ? "Если вы выпустили её из этой папки, примите её: лаунчер ничего не скачает, а изменения будут считаться от новой версии. Если её выпустили из другой папки, не принимайте: выключите режим автора и обновитесь."
                : `Если вы уже выпускали эту сборку из этой папки, примите её: лаунчер привяжет текущие моды к версии ${published} без скачивания, и дальше будут собираться только изменения.`}
            </div>
          </div>
          <Button variant="primary" onClick={adopt}>
            <PackageCheck size={15} />
            Принять {published}
          </Button>
        </div>
      )}

      {installed && revertedFrom && (
        <div className="panel px-5 py-4 text-[13px]">
          Папка возвращена к версии {installed}, игроки пока остаются на {revertedFrom}.
          <div className="mt-1 text-muted">
            Проверьте игру и выпустите новую версию ниже: она вернёт игроков к {installed}. Моды из неё возьмутся из старых
            релизов, загружать почти нечего. Передумали — верните папку к {revertedFrom} в разделе «Версии сборки».
          </div>
        </div>
      )}

      {installed && (
        <Section
          id="modlist"
          title={releaseSections.modlist}
          action={
            <Button variant="ghost" className="-mr-2" onClick={refresh}>
              <RotateCw size={14} />
              Обновить
            </Button>
          }
        >
          <div className="px-5 pb-4">
            {!pending ? (
              <span className="text-[13px] text-muted">Загрузка…</span>
            ) : (
              <ModListChanges pending={pending} installed={installed} />
            )}
          </div>
        </Section>
      )}

      {installed && (
        <Section id="files" title={releaseSections.files}>
          <div className="space-y-3 px-5 pb-4">
            <p className="text-[13px] text-muted">
              Лаунчер перечитает все моды сборки и покажет, какие файлы вы изменили. Это займёт столько же времени, сколько
              чтение всей сборки с диска. Новые моды здесь не проверяются: они и так войдут в выпуск целиком. Отменить правки
              мода можно в его меню на странице модов: «Вернуть опубликованную версию».
            </p>
            {verifyProgress ? (
              <UpdateProgress progress={verifyProgress} onCancel={api.cancelVerify} />
            ) : (
              <Button onClick={verify}>
                <FileSearch size={15} />
                Проверить файлы
              </Button>
            )}
            {verifyReport && <VerifiedFilesReport report={verifyReport} titleOf={titleOf} />}
          </div>
        </Section>
      )}

      <Section id="wizard" title={releaseSections.wizard}>
        <WizardEditor />
      </Section>

      <Section id="version" title={releaseSections.version}>
        <div className="px-5 pb-5">
          <ReleaseBuilder
            key={`${installed ?? "first"}:${remoteVersion ?? ""}`}
            canPublish={canPublish}
            pending={pending}
            firstRelease={firstRelease}
            publishedVersion={remoteVersion}
            repo={repo}
          />
        </div>
      </Section>

      <Section id="channels" title={releaseSections.channels}>
        <ChannelPromote canPublish={canPublish} channels={channels} error={channelsError} />
      </Section>

      {installed && (
        <Section id="history" title={releaseSections.history}>
          <div className="space-y-3 px-5 pb-5">
            <p className="text-[13px] text-muted">
              Если выпуск оказался плохим, верните папку к прошлой версии: лаунчер поставит её как обновление. Установленная
              версия {installed} отменяет ваши изменения с неё. Моды сборки встанут как в выбранной версии: её файлы, порядок,
              включённые и выключенные, удалённые вернутся. Моды, которых в ней нет, уйдут под LYNO USER MODS. Игроки ничего
              не заметят, пока вы не выпустите новую версию.
            </p>
            {!canPublish ? (
              <span className="text-[13px] text-muted">Нужен токен GitHub: история выпусков читается через него.</span>
            ) : progress ? (
              <UpdateProgress progress={progress} onCancel={api.cancelUpdate} />
            ) : !versions ? (
              <span className="text-[13px] text-muted">Загрузка…</span>
            ) : !revertBuild ? (
              <span className="text-[13px] text-muted">Опубликованных версий нет</span>
            ) : (
              <div className="flex flex-wrap items-center gap-3">
                <select
                  value={revertBuild.commit}
                  onChange={(e) => {
                    setRevertTo(e.target.value);
                    setConfirmRevert(false);
                  }}
                  className="h-9 rounded-control border border-input bg-input/32 px-3 font-mono text-[13px] outline-none focus:border-accent/64 focus:ring-2 focus:ring-accent/16"
                >
                  {versions.builds.map((b) => (
                    <option key={b.commit} value={b.commit}>
                      {b.version}
                      {b.version === installed ? " (установлена)" : ""}
                      {b.version === revertedFrom ? " (опубликована)" : ""}
                      {b.beta ? " (бета)" : ""}
                    </option>
                  ))}
                </select>
                {confirmRevert ? (
                  <>
                    <div className="basis-full text-[13px] text-warn">
                      {edited.length > 0
                        ? `Изменённые моды получат файлы ${revertBuild.version}, правки в них пропадут: ${edited.join(", ")}.`
                        : `Правки в файлах лаунчер видит только после «Проверки файлов» выше. Без неё они останутся в модах, которые в ${revertBuild.version} те же, а в остальных пропадут.`}
                    </div>
                    <Button variant="primary" onClick={() => void startRevert(revertBuild.commit, revertBuild.beta)}>
                      <History size={15} />
                      Да, вернуть к {revertBuild.version}
                    </Button>
                    <Button variant="ghost" onClick={() => setConfirmRevert(false)}>
                      Отмена
                    </Button>
                  </>
                ) : (
                  <Button onClick={() => setConfirmRevert(true)}>
                    <History size={15} />
                    Вернуть папку к {revertBuild.version}
                  </Button>
                )}
              </div>
            )}
          </div>
        </Section>
      )}

      <Section id="access" title={releaseSections.access}>
        <Credentials onChange={(s) => setCanPublish(s.github)} />
      </Section>
    </div>
  );
}

export function ModListChanges({ pending, installed }: { pending: Pending; installed: string }) {
  const groups = buildModListGroups(pending);
  const hasChanges = groups.length > 0 || pending.reordered;

  return (
    <div className="space-y-2.5">
      {!hasChanges ? (
        <span className="flex items-center gap-2 text-[13px] text-muted">
          <ListTree size={15} />
          Список модов совпадает с версией {installed}
        </span>
      ) : (
        <ul className="divide-y divide-line/60 overflow-hidden rounded-xl border border-line/60 bg-bg/60">
          {groups.map((group) => (
            <li key={group.id}>
              <Collapsible>
                <CollapsibleTrigger className="gap-2.5 rounded-none px-3.5 py-2.5 text-[13px] hover:bg-raised/50">
                  <span className="min-w-0 flex-1 truncate">{group.label}</span>
                  {group.hint && <span className="hidden text-xs text-faint sm:inline">{group.hint}</span>}
                  <Badge variant={group.variant} size="sm" className="font-mono tabular-nums">
                    {group.items.length}
                  </Badge>
                </CollapsibleTrigger>
                <CollapsiblePanel>
                  <ul className="max-h-60 space-y-1 overflow-y-auto border-t border-line/50 bg-surface/40 px-4 py-2.5 pl-9 text-[12.5px] text-muted">
                    {group.items.map((item, idx) => (
                      <li key={`${item}-${idx}`}>{item}</li>
                    ))}
                  </ul>
                </CollapsiblePanel>
              </Collapsible>
            </li>
          ))}
          {pending.reordered && (
            <li className="flex items-center gap-2.5 px-3.5 py-2.5 pl-9 text-[13px] text-muted">
              <span className="flex-1">Порядок модов или разделителей изменён</span>
              <Badge variant="secondary" size="sm">
                порядок
              </Badge>
            </li>
          )}
        </ul>
      )}
      {pending.personal.length > 0 && (
        <div className="overflow-hidden rounded-xl border border-line/60 bg-bg/40">
          <Collapsible>
            <CollapsibleTrigger className="gap-2.5 rounded-none px-3.5 py-2 text-[12.5px] text-muted hover:bg-raised/40 hover:text-fg">
              <span className="min-w-0 flex-1 truncate">Под LYNO USER MODS (не войдут в выпуск)</span>
              <Badge variant="secondary" size="sm" className="font-mono tabular-nums">
                {pending.personal.length}
              </Badge>
            </CollapsibleTrigger>
            <CollapsiblePanel>
              <div className="space-y-2 border-t border-line/50 bg-surface/40 px-4 py-2.5 pl-9">
                <p className="text-xs text-faint">
                  Чтобы мод ушёл игрокам, перетащите его в MO2 выше разделителя LYNO USER MODS.
                </p>
                <ul className="max-h-48 space-y-1 overflow-y-auto text-[12.5px] text-muted">
                  {pending.personal.map((item, idx) => (
                    <li key={`${item}-${idx}`}>{item}</li>
                  ))}
                </ul>
              </div>
            </CollapsiblePanel>
          </Collapsible>
        </div>
      )}
    </div>
  );
}

function problemNote(d: Damaged): string | undefined {
  if (d.problem.kind === "missingFolder") return "Папка мода удалена, а мод остался в списке.";
  if (d.problem.kind === "changed") {
    return "Файлы изменены. Мод поставлен старой версией лаунчера, подробностей по файлам нет.";
  }
  return undefined;
}

export function VerifiedFilesReport({
  report,
  titleOf,
}: {
  report: VerifyReport;
  titleOf: (id: string | null, folder: string) => string;
}) {
  const settingsOnly = report.customized.filter((c) => !report.damaged.some((d) => d.id === c.id));
  if (report.damaged.length === 0 && settingsOnly.length === 0) {
    return (
      <div className="flex items-center gap-2 text-[13px] text-muted">
        <Check size={15} className="text-ok" />
        Файлы модов не менялись
      </div>
    );
  }

  return (
    <div className="space-y-2.5">
      <div className="flex flex-wrap items-center gap-2 text-xs text-muted">
        {report.damaged.length > 0 && (
          <Badge variant="secondary" size="sm" className="font-mono tabular-nums">
            Изменены файлы: {report.damaged.length}
          </Badge>
        )}
        {settingsOnly.length > 0 && (
          <Badge variant="warning" size="sm" className="font-mono tabular-nums">
            Только настройки: {settingsOnly.length}
          </Badge>
        )}
      </div>
      <ul className="max-h-[380px] divide-y divide-line/60 overflow-y-auto rounded-xl border border-line/60 bg-bg/60">
        {report.damaged.map((d) => {
          const title = titleOf(d.id, d.folder);
          const settings = report.customized.find((c) => c.id === d.id)?.files ?? null;
          const groups = buildDamagedFileGroups(d, settings);
          const note = problemNote(d);
          const badge =
            d.problem.kind === "missingFolder"
              ? { text: "папка удалена", variant: "error" as const }
              : { text: "изменён", variant: "secondary" as const };
          if (groups.length === 0 && !note) {
            return (
              <li key={d.id ?? ""} className="flex items-center gap-2.5 px-3.5 py-2 pl-9 text-[13px]">
                <span className="min-w-0 flex-1 truncate" title={title}>
                  {title}
                </span>
                <Badge variant={badge.variant} size="sm">
                  {badge.text}
                </Badge>
              </li>
            );
          }
          return (
            <li key={d.id ?? ""}>
              <Collapsible>
                <CollapsibleTrigger className="gap-2.5 rounded-none px-3.5 py-2 text-[13px] hover:bg-raised/50">
                  <span className="min-w-0 flex-1 truncate" title={title}>
                    {title}
                  </span>
                  <FileSummaryInline groups={groups} />
                  <Badge variant={badge.variant} size="sm">
                    {badge.text}
                  </Badge>
                </CollapsibleTrigger>
                <CollapsiblePanel>
                  <FileDetailsPanel groups={groups} note={note} />
                </CollapsiblePanel>
              </Collapsible>
            </li>
          );
        })}
        {settingsOnly.map((c) => {
          const title = titleOf(c.id, c.folder);
          const groups = buildSettingsFileGroups(c.files);
          return (
            <li key={`settings-${c.id}`}>
              <Collapsible>
                <CollapsibleTrigger className="gap-2.5 rounded-none px-3.5 py-2 text-[13px] hover:bg-raised/50">
                  <span className="min-w-0 flex-1 truncate" title={title}>
                    {title}
                  </span>
                  <FileSummaryInline groups={groups} />
                  <Badge variant="warning" size="sm">
                    только настройки
                  </Badge>
                </CollapsibleTrigger>
                <CollapsiblePanel>
                  <FileDetailsPanel groups={groups} />
                </CollapsiblePanel>
              </Collapsible>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
