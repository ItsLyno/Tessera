import { AppWindow, Archive, Check, ChevronDown, FileArchive, FolderOpen, Gamepad2, Globe, History, Image, Layers, Library, Loader2, Puzzle, RotateCw, Search, Sparkles, Wrench, type LucideIcon } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { SegmentedItem, segmentedGroupClassName } from "../components/SegmentedControl";
import {
  api,
  autoInstallMode,
  gameDir,
  setAutoInstallMode,
  setGameDir,
  type AutoInstallMode,
  type ChangelogEntry,
  type Folder,
  type PublishedBuild,
  type Settings as SettingsT,
} from "../api";
import { Button } from "../components/Button";
import { Backups } from "../components/Backups";
import { Changelog, noteLines, upcoming } from "../components/Changelog";
import { Checkbox } from "../components/Checkbox";
import { InstanceSetup } from "../components/InstanceSetup";
import { Integrity } from "../components/Integrity";
import { NexusAccount } from "../components/NexusAccount";
import { Dialog, DialogClose } from "../components/Dialog";
import { useBackground, type Background } from "../background";
import { WindowGlassOption } from "../components/WindowGlassOption";
import { useWindowGlass } from "../windowGlass";
import { downloadLabel, plural } from "../format";
import { activeInstance, isRepairOnly, useApp, type SettingsTab } from "../store";
import { GamePlugins } from "../components/GamePlugins";
import { Mo2Instances } from "../components/Mo2Instances";
import { Slider } from "../components/Slider";
import { requireAction } from "../requires";

export function Settings() {
  const { settings, games, saveSettings, run, setPage, openOnboarding, settingsTab: tab, closeSettings } = useApp();
  const [draft, setDraft] = useState<SettingsT | null>(settings);
  const [saved, setSaved] = useState(false);
  const [detectNote, setDetectNote] = useState<string | null>(null);
  const [report, setReport] = useState<{ busy: boolean; path: string | null }>({ busy: false, path: null });

  useEffect(() => {
    if (settings && (!draft || draft.activeGame !== settings.activeGame)) setDraft(settings);
  }, [settings, draft]);
  const game = games?.games.find((g) => g.id === settings?.activeGame);
  if (!draft) return null;

  const editable = (s: SettingsT | null) =>
    s && { ...s, activeGame: null, instanceDir: null, instances: null, updateCheckHours: null, beta: null, autoInstall: null, backup: null };
  const dirty = JSON.stringify(editable(draft)) !== JSON.stringify(editable(settings));
  const isBuild = !!activeInstance(settings)?.modpack;
  const currentAutoInstall = settings ? autoInstallMode(settings) : "off";
  const changeAutoInstall = (mode: AutoInstallMode) =>
    run(async () => {
      if (!settings) return;
      const patch = setAutoInstallMode(settings, mode);
      if (await saveSettings({ ...settings, ...patch })) setDraft((prev) => (prev ? { ...prev, ...patch } : prev));
    });
  // Applied at once, not through the Save button; the draft follows so a later save doesn't undo it.
  const disableAuthorMode = () =>
    run(async () => {
      if (settings && (await saveSettings({ ...settings, authorMode: false }))) setDraft({ ...draft, authorMode: false });
    });
  const authorEnabled = () => {
    const latest = useApp.getState().settings;
    setDraft(latest ? { ...latest } : { ...draft, authorMode: true });
    setPage("release");
  };
  const update = (patch: Partial<SettingsT>) => {
    setDraft({ ...draft, ...patch });
    setSaved(false);
  };

  const detect = () =>
    run(async () => {
      const found = await api.detectGames();
      if (found.length > 0) {
        update(setGameDir(draft, found[0].path));
        setDetectNote(`Найдено: ${found.map((g) => g.store).join(", ")}`);
      } else {
        setDetectNote("Игра не найдена в Steam, GOG и Epic. Укажите папку вручную.");
      }
    });

  const exportReport = () =>
    run(async () => {
      setReport({ busy: true, path: null });
      try {
        setReport({ busy: false, path: await api.exportReport() });
      } catch (e) {
        setReport({ busy: false, path: null });
        throw e;
      }
    });

  const [, label] = SETTINGS_TABS.find(([id]) => id === tab)!;
  const title = tab === "game" ? (game?.name ?? label) : tab === "backups" && game ? `${label} · ${game.name}` : label;
  return (
    <Dialog onClose={closeSettings} label="Настройки" className="h-[min(780px,100%)] max-w-5xl flex-row">
      <SettingsNav />
      <div className="flex min-w-0 flex-1 flex-col">
        <div className="flex h-13 shrink-0 items-center gap-3 border-b border-line pr-2.5 pl-6">
          <h2 className="min-w-0 flex-1 truncate text-sm font-medium">{title}</h2>
          <DialogClose onClick={closeSettings} />
        </div>
        <div className="min-h-0 flex-1 space-y-6 overflow-y-auto px-6 py-5">
      {tab === "game" && (
        <>
      <div className="panel divide-y divide-line/60">
        <Field label={`Папка ${game?.name ?? "игры"}`} hint={game ? `Папка, в которой лежит ${game.exe.replaceAll("/", "\\")}.` : ""}>
          <div className="flex gap-2">
            <Input value={gameDir(draft) ?? ""} onChange={(v) => update(setGameDir(draft, v || null))} />
            <Button
              onClick={async () => {
                const picked = await api.pickFolder(gameDir(draft) ?? undefined);
                if (picked) update(setGameDir(draft, picked));
              }}
            >
              <FolderOpen size={15} />
              Обзор…
            </Button>
            <Button onClick={detect}>
              <Search size={15} />
              Найти
            </Button>
          </div>
          {detectNote && <div className="mt-2 text-[13px] text-muted">{detectNote}</div>}
        </Field>
        {settings?.authorMode && (
          <>
            <Field
              label="Режим автора"
              hint="Вы выпускаете сборку из этой папки: правки модов считаются следующим выпуском, обновление и починка выключены. Выключите, чтобы снова получать опубликованные версии как игрок."
            >
              <Button onClick={disableAuthorMode}>Выключить режим автора</Button>
            </Field>
            <Field label="Репозиторий сборки" hint="Куда публикуются выпуски: владелец/репозиторий на GitHub или ссылка.">
              <Input
                value={draft.authorRepos[draft.activeGame] ?? game?.repo ?? ""}
                onChange={(v) => {
                  const { [draft.activeGame]: _, ...rest } = draft.authorRepos;
                  update({ authorRepos: v.trim() ? { ...rest, [draft.activeGame]: v.trim() } : rest });
                }}
              />
            </Field>
            <Field
              label="Папка для упаковки"
              hint="Сюда складываются части новой версии перед загрузкой. Пусто — папка release-out рядом с папкой сборки. Не указывайте папку внутри сборки; быстрее всего на другом диске."
            >
              <Input value={draft.authorOutDir ?? ""} onChange={(v) => update({ authorOutDir: v || null })} />
            </Field>
          </>
        )}
      </div>
      <div className="flex items-center gap-3">
        <Button
          variant="primary"
          disabled={!dirty}
          onClick={async () => {
            if (settings && (await saveSettings({ ...draft, updateCheckHours: settings.updateCheckHours, beta: settings.beta, autoInstall: settings.autoInstall, backup: settings.backup }))) {
              const latest = useApp.getState().settings;
              if (latest) setDraft(latest);
              setSaved(true);
            }
          }}
        >
          Сохранить
        </Button>
        {saved && !dirty && (
          <span className="flex items-center gap-1.5 text-[13px] text-muted">
            <Check size={15} className="text-ok" />
            Сохранено
          </span>
        )}
      </div>
      <div className="panel">
        <Field
          label="Загрузки с Nexus"
          hint={`Настройка действует только для ${game?.name ?? "этой игры"}. FOMOD-установщики и моды сборки по-прежнему спрашивают подтверждение.`}
        >
          <div className="space-y-3">
            <label className="flex cursor-pointer items-start gap-2.5 text-[13px]">
              <Checkbox
                checked={currentAutoInstall !== "off"}
                onChange={(on) => changeAutoInstall(on ? "newOnly" : "off")}
                className="mt-0.5"
              />
              <span>
                <span className="block text-fg">Устанавливать моды автоматически после скачивания</span>
                <span className="block text-[12px] text-muted">
                  Новые архивы сразу распаковываются и включаются без перетаскивания из «Загрузок».
                </span>
              </span>
            </label>
            {currentAutoInstall !== "off" && (
              <label className="ml-6 flex cursor-pointer items-start gap-2.5 text-[13px]">
                <Checkbox
                  checked={currentAutoInstall === "replaceUpdates"}
                  onChange={(on) => changeAutoInstall(on ? "replaceUpdates" : "newOnly")}
                  className="mt-0.5"
                />
                <span>
                  <span className="block text-fg">Автоматически заменять при обновлении мода</span>
                  <span className="block text-[12px] text-muted">
                    Новая версия уже установленного вашего мода заменит старую с сохранением места в списке и состояния.
                  </span>
                </span>
              </label>
            )}
          </div>
        </Field>
      </div>
      <section className="space-y-3 pt-2">
        <div>
          <h2 className="text-base font-semibold">Mod Organizer 2</h2>
          <p className="mt-0.5 text-[13px] text-muted">
            Каждая установка — отдельная папка MO2 со своими модами и профилями. Профили можно менять, пока Mod Organizer 2 закрыт.
          </p>
        </div>
        <Mo2Instances />
        <div className="panel">
          <InstanceSetup modpack={settings?.instances.some((i) => i.modpack && i.game === game?.id) ? null : game?.modpack} />
        </div>
      </section>
        </>
      )}
      {tab === "backups" && <Backups />}
      {tab === "games" && <GamePlugins />}
      {tab === "background" && (
        <>
      <BackgroundSettings />
        </>
      )}
      {tab === "updates" && (
        <>
      <Updates />
        </>
      )}
      {tab === "nexus" && (
        <>
      <NexusAccount />
        </>
      )}
      {tab === "tools" && (
        <>
      <div className="panel">
        <Field
          label="Открыть в проводнике"
          hint="Сохранения лежат в обычной папке игры и общие с игрой без модов. Логи лаунчера пригодятся, если что-то пошло не так при установке."
        >
          <div className="flex flex-wrap gap-2">
            {folders.map(([folder, label]) => (
              <Button key={folder} onClick={() => run(() => api.openFolder(folder))}>
                <FolderOpen size={15} />
                {label}
              </Button>
            ))}
          </div>
        </Field>
      </div>
      <h2 className="pt-4 text-base font-semibold">Диагностика</h2>
      <div className="panel divide-y divide-line/60">
        {!isBuild ? null : settings?.authorMode ? (
          <Field
            label="Проверка целостности"
            hint="В режиме автора починка выключена: изменённые файлы — это ваши правки. Посмотреть их можно на вкладке «Выпуск»."
          >
            <Button onClick={() => setPage("release")}>Открыть «Выпуск»</Button>
          </Field>
        ) : (
          <Field
            label="Файлы и настройки модов"
            hint="Лаунчер проверит файлы сборки и покажет ваши изменения настроек, включая переопределения в Overwrite. Можно починить повреждённые моды или вернуть настройки автора для выбранного мода. Проверка читает всю сборку с диска."
          >
            <Integrity />
          </Field>
        )}
        <Field
          label="Отчёт для автора сборки"
          hint="Если игра вылетает или сборка не обновляется, соберите отчёт и отправьте файл автору. В архив попадут логи лаунчера, MO2 и модов, список модов и состояние установки. Сохранений и настроек графики в нём нет."
        >
          <div className="flex items-center gap-3">
            <Button onClick={exportReport} disabled={report.busy}>
              {report.busy ? <Loader2 size={15} className="animate-spin" /> : <FileArchive size={15} />}
              Собрать отчёт
            </Button>
            {report.path && (
              <span className="min-w-0 truncate font-mono text-[13px] text-muted" title={report.path}>
                {report.path}
              </span>
            )}
          </div>
        </Field>
        <Field
          label="Мастер первоначальной настройки"
          hint="Повторно откроет пошаговый онбординг: проверка игры, выбор режима работы, папки установки и подключение Nexus Mods."
        >
          <Button onClick={openOnboarding}>
            <Sparkles size={15} />
            Пройти мастер заново
          </Button>
        </Field>
      </div>
      {!settings?.authorMode && <AuthorUnlock repo={game?.repo ?? ""} onEnabled={authorEnabled} />}
        </>
      )}
        </div>
      </div>
    </Dialog>
  );
}

function SettingsNav() {
  const { settingsTab: tab, games, settings } = useApp();
  const gameName = games?.games.find((g) => g.id === settings?.activeGame)?.name;
  return (
    <nav className="flex w-56 shrink-0 flex-col gap-0.5 border-r border-line p-2">
      <div className="flex h-9 items-center px-2 text-[13px] font-semibold">Настройки</div>
      {SETTINGS_TABS.map(([id, label, Icon]) => (
        <button
          key={id}
          onClick={() => useApp.setState({ settingsTab: id })}
          aria-current={tab === id}
          className={`flex h-8 w-full items-center gap-2.5 rounded-md px-2 text-left text-[13px] transition-colors ${
            tab === id ? "bg-raised text-fg" : "text-muted hover:bg-raised hover:text-fg"
          }`}
        >
          <Icon size={16} className={tab === id ? "text-fg" : "text-faint"} />
          <span className="truncate">{id === "game" ? (gameName ?? label) : label}</span>
        </button>
      ))}
    </nav>
  );
}


export const SETTINGS_TABS: [SettingsTab, string, LucideIcon][] = [
  ["game", "Игра", Gamepad2],
  ["backups", "Бекапы", Archive],
  ["games", "Игры", Library],
  ["background", "Фон", Image],
  ["updates", "Обновления", RotateCw],
  ["nexus", "Nexus Mods", Globe],
  ["tools", "Папки и диагностика", Wrench],
];

// Applied at once and kept on this machine: a look has nothing to review before saving.
function BackgroundSettings() {
  const bg = useBackground();
  const glassActive = useWindowGlass((s) => s.active);
  const set = (patch: Partial<Background>) => useBackground.setState(patch);
  const pick = async () => {
    const path = await api.pickBackground();
    if (path) set({ source: "custom", path });
  };
  const choices: [Background["source"], string][] = [
    ["default", "Стандартный"],
    ["waves", "Волны"],
    ["custom", "Свой файл"],
    ["none", "Без фона"],
  ];
  return (
    <div className="panel divide-y divide-line/60">
      <Field
        label="Фон"
        hint="Точечный дизеринг цветом акцента. Волны медленно движутся, картинка переводится в точки по яркости: GIF, PNG, JPG или WebP, у анимированного берётся первый кадр. Файл не копируется. Клик по пустому месту пускает рябь."
      >
        <div className="flex flex-wrap items-center gap-2">
          <div role="group" aria-label="Источники фона" className={segmentedGroupClassName}>
            {choices.map(([id, label]) => (
              <SegmentedItem
                key={id}
                pressed={bg.source === id}
                onClick={() => (id === "custom" && !bg.path ? pick() : set({ source: id }))}
              >
                {label}
              </SegmentedItem>
            ))}
          </div>
          {bg.source === "custom" && <Button onClick={pick}>Выбрать файл…</Button>}
        </div>
        {bg.source === "custom" && bg.path && <div className="mt-2 truncate font-mono text-[13px] text-muted">{bg.path}</div>}
      </Field>
      {bg.source !== "none" && (
        <Field label="Яркость точек" hint="Насколько заметен фон за списком и панелями.">
          <div className="flex items-center gap-4 text-[13px]">
            <Slider label="Яркость точек" value={bg.intensity} max={100} onChange={(v) => set({ intensity: v })} className="w-64" />
            <span className="w-12 text-right font-mono text-xs text-muted tabular-nums">{bg.intensity}%</span>
          </div>
        </Field>
      )}
      <Field
        label="Окно"
        hint="Матовое стекло Windows 11 за левой панелью: сквозь неё размыто видно то, что под окном. Список модов остаётся непрозрачным, а когда окно не в фокусе, Windows делает стекло сплошным."
      >
        <WindowGlassOption wanted={bg.glass} active={glassActive} onChange={(glass) => set({ glass })} />
      </Field>
    </div>
  );
}

/** Versions of everything the launcher updates, and how often it looks for new ones by itself. */
function Updates() {
  const { settings, games, status, build, progress, launcherUpdate, updatesChecking, lastCheck, saveSettings, checkUpdates, startUpdate, setPage, run, requires, refreshRequires, startRequiresInstall } =
    useApp();
  const [version, setVersion] = useState<string | null>(null);
  const [installing, setInstalling] = useState(false);
  useEffect(() => {
    api.launcherVersion().then(setVersion, () => {});
  }, []);
  useEffect(() => {
    if (!requires) void refreshRequires();
  }, [requires, refreshRequires]);
  if (!settings) return null;
  const isBuild = !!activeInstance(settings)?.modpack;
  const busy = !!progress || !!status?.updating;
  // Applied at once, like the author mode switch: a timer setting has nothing to review before saving.
  const setHours = (hours: number) => void saveSettings({ ...settings, updateCheckHours: hours });
  // The channel changes what the next check finds, so check at once.
  const setBeta = async (beta: boolean) => {
    if (await saveSettings({ ...settings, beta })) void checkUpdates();
  };
  const checked = lastCheck
    ? new Date(lastCheck).toLocaleString("ru-RU", { day: "numeric", month: "long", hour: "2-digit", minute: "2-digit" })
    : "ещё не было";
  // The installer closes the launcher and starts the new version, so there is no "done" state.
  const installLauncher = () =>
    run(async () => {
      setInstalling(true);
      try {
        await api.installLauncherUpdate();
      } finally {
        setInstalling(false);
      }
    });
  const updateBuild = () => {
    setPage("mods");
    void startUpdate();
  };

  const activeGame = games?.games.find((g) => g.id === settings.activeGame);
  const installed = status?.installedVersion ?? null;
  const buildRow: Omit<VersionRowProps, "icon" | "title" | "hint"> = !build
    ? { current: installed, state: { tone: "muted", text: "Загрузка…" } }
    : settings.authorMode
      ? { current: installed, state: { tone: "muted", text: "Режим автора: не обновляется" } }
      : !build.online
        ? { current: installed, state: { tone: "muted", text: "Нет связи с GitHub" } }
        : build.upToDate
          ? { current: installed, state: { tone: "ok", text: "Последняя версия" } }
          : {
              current: installed,
              next: isRepairOnly(build) ? undefined : build.latestVersion,
              state: { tone: "accent", text: isRepairOnly(build) ? "Нужно восстановить файлы" : installed ? "Доступна" : "Не установлена" },
              detail: `${build.changes} ${plural(build.changes, "изменение", "изменения", "изменений")} · ${downloadLabel(build)}`,
              changes: upcoming(build.changelog, installed),
              action: (
                <Button variant="primary" disabled={busy} onClick={updateBuild}>
                  {installed ? "Обновить" : "Установить"}
                </Button>
              ),
            };

  return (
    <div className="panel">
      <div className="flex items-center gap-4 px-5 pt-5 pb-3">
        <div className="min-w-0 flex-1">
          <div className="text-sm font-medium">Версии</div>
          <div className="mt-0.5 text-[13px] text-muted">Последняя проверка: {checked}</div>
        </div>
        <Button onClick={() => void checkUpdates()} disabled={updatesChecking}>
          <RotateCw size={15} className={updatesChecking ? "animate-spin" : ""} />
          {updatesChecking ? "Проверка…" : "Проверить сейчас"}
        </Button>
      </div>
      <ul className="mx-5 divide-y divide-line/60 border-y border-line/60">
        <VersionRow
          icon={<AppWindow size={17} />}
          title="Лаунчер"
          hint="бета-версия"
          current={version}
          next={launcherUpdate?.version}
          state={launcherUpdate ? { tone: "accent", text: "Доступна" } : { tone: "ok", text: "Последняя версия" }}
          changes={launcherUpdate?.notes ? [{ version: launcherUpdate.version, notes: noteLines(launcherUpdate.notes) }] : undefined}
          action={
            launcherUpdate && (
              <Button variant="primary" onClick={installLauncher} disabled={installing || busy}>
                {installing && <Loader2 size={14} className="animate-spin" />}
                {installing ? "Загрузка…" : "Обновить"}
              </Button>
            )
          }
        />
        {requires?.map((r) => {
          const action = requireAction(r);
          return (
            <VersionRow
              key={r.name}
              icon={<Puzzle size={17} />}
              title={r.name}
              hint={`обязательный · ${r.github}`}
              current={r.installed}
              next={action === "update" ? (r.latest ?? undefined) : undefined}
              state={
                r.manual
                  ? { tone: "muted", text: "Установлен вручную" }
                  : action === "install"
                  ? { tone: "accent", text: "Не установлен" }
                  : action === "update"
                    ? { tone: "accent", text: "Доступна" }
                    : r.latest
                      ? { tone: "ok", text: "Последняя версия" }
                      : { tone: "muted", text: "Нет связи с GitHub" }
              }
              action={
                action && (
                  <Button variant="primary" disabled={busy} onClick={() => void startRequiresInstall()}>
                    {action === "install" ? "Установить" : "Обновить"}
                  </Button>
                )
              }
            />
          );
        })}
        {isBuild && (
          <VersionRow icon={<Layers size={17} />} title="Сборка модов" hint={build ? `для патча игры ${build.gameVersion}${status?.gamePatch ? ` · у вас ${status.gamePatch}` : ""}` : (activeGame?.modpack ?? activeGame?.name ?? "")} {...buildRow} />
        )}
      </ul>
      <div className="px-5 py-5">
        <div className="text-sm font-medium">Проверять автоматически</div>
        <div className="mt-0.5 text-[13px] text-muted">
          Лаунчер и сборка: пока лаунчер открыт, а если он был закрыт дольше — сразу при запуске. Найденное появится над списком модов. Версии модов с Nexus проверяются кнопкой на странице «Моды».
        </div>
        <div role="group" aria-label="Частота проверки обновлений" className={`mt-3 flex-wrap ${segmentedGroupClassName}`}>
          {CHECK_HOURS.map(([hours, label]) => (
            <SegmentedItem
              key={hours}
              onClick={() => setHours(hours)}
              pressed={settings.updateCheckHours === hours}
            >
              {label}
            </SegmentedItem>
          ))}
        </div>
      </div>
      {isBuild && !settings.authorMode && (
        <div className="border-t border-line/60 px-5 py-5">
          <div className="text-sm font-medium">Бета-версии сборки</div>
          <div className="mt-0.5 text-[13px] text-muted">
            Новые версии сборки приходят сюда раньше, чем ко всем остальным, и могут быть сырыми. Выключите бету, и лаунчер
            предложит версию из релиза.
          </div>
          <div role="group" aria-label="Канал обновлений" className={`mt-3 flex-wrap ${segmentedGroupClassName}`}>
            {([false, true] as const).map((on) => (
              <SegmentedItem
                key={String(on)}
                onClick={() => void setBeta(on)}
                pressed={settings.beta === on}
              >
                {on ? "Бета" : "Релиз"}
              </SegmentedItem>
            ))}
          </div>
        </div>
      )}
      {isBuild && !settings.authorMode && build?.online && <OtherVersions busy={busy} installed={installed} />}
    </div>
  );
}

/** Switching to an earlier release: it installs like an update (mods get that build's files), the way back is the usual «Обновить». */
function OtherVersions({ busy, installed }: { busy: boolean; installed: string | null }) {
  const { startSwitch, setPage } = useApp();
  const [builds, setBuilds] = useState<PublishedBuild[] | null>(null);
  const [pick, setPick] = useState("");
  const [confirm, setConfirm] = useState(false);
  useEffect(() => {
    api.buildVersions().then(setBuilds, () => setBuilds([]));
  }, [installed]);
  const target = builds?.find((b) => b.commit === pick) ?? builds?.[0] ?? null;
  const go = () => {
    if (!target) return;
    setConfirm(false);
    setPage("mods");
    void startSwitch(target.commit);
  };
  return (
    <div className="border-t border-line/60 px-5 py-5">
      <div className="text-sm font-medium">Другие версии сборки</div>
      <div className="mt-0.5 text-[13px] text-muted">
        Вернуться на прошлую версию: лаунчер скачает её моды заново и заменит нынешние, ваши моды останутся. Обратно на свежую версию — кнопка «Обновить» выше.
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-3">
        {!builds ? (
          <span className="text-[13px] text-muted">Загрузка…</span>
        ) : !target ? (
          <span className="text-[13px] text-muted">Других версий нет</span>
        ) : (
          <>
            <select
              value={target.commit}
              onChange={(e) => {
                setPick(e.target.value);
                setConfirm(false);
              }}
              className="h-9 rounded-control border border-input bg-input/32 px-3 font-mono text-[13px] outline-none focus:border-accent/64 focus:ring-2 focus:ring-accent/16"
            >
              {builds.map((b) => (
                <option key={b.commit} value={b.commit}>
                  {b.version}
                </option>
              ))}
            </select>
            {confirm ? (
              <>
                <Button variant="primary" disabled={busy} onClick={go}>
                  <History size={15} />
                  Да, перейти на {target.version}
                </Button>
                <Button variant="ghost" onClick={() => setConfirm(false)}>
                  Отмена
                </Button>
              </>
            ) : (
              <Button disabled={busy} onClick={() => setConfirm(true)}>
                <History size={15} />
                Перейти на {target.version}
              </Button>
            )}
          </>
        )}
      </div>
    </div>
  );
}

type Tone = "ok" | "accent" | "muted";

const dotClass: Record<Tone, string> = {
  ok: "bg-ok",
  accent: "bg-accent",
  muted: "bg-faint",
};

interface VersionRowProps {
  icon: ReactNode;
  title: string;
  hint?: string;
  current: string | null;
  next?: string;
  state: { tone: Tone; text: string };
  detail?: string;
  changes?: ChangelogEntry[];
  action?: ReactNode;
}

function VersionRow({ icon, title, hint, current, next, state, detail, changes, action }: VersionRowProps) {
  const [open, setOpen] = useState(false);
  const hasChanges = !!changes?.length;
  return (
    <li className="py-3">
      <div className="flex items-center gap-3">
        <span className="flex size-9 shrink-0 items-center justify-center rounded-control bg-raised text-muted">{icon}</span>
        <div className="min-w-0 flex-1">
          <div className="truncate text-sm">
            {title}
            {hint && <span className="text-faint"> · {hint}</span>}
          </div>
          <div className="mt-0.5 flex flex-wrap items-center gap-x-1.5 text-[12px] text-muted">
            <span className={`size-1.5 shrink-0 rounded-full ${dotClass[state.tone]}`} />
            <span>
              {state.text}
              {next && <span className="font-mono text-fg tabular-nums"> {next}</span>}
            </span>
            {detail && <span>· {detail}</span>}
            {hasChanges && (
              <button onClick={() => setOpen(!open)} aria-expanded={open} className="inline-flex items-center gap-0.5 underline-offset-2 hover:text-fg hover:underline">
                · что нового
                <ChevronDown size={12} className={`transition-transform ${open ? "rotate-180" : ""}`} />
              </button>
            )}
          </div>
        </div>
        <span className="w-20 shrink-0 text-right font-mono text-[13px] text-muted tabular-nums">{current ?? "—"}</span>
        <div className="flex w-32 shrink-0 justify-end">{action}</div>
      </div>
      {open && hasChanges && (
        <div className="mt-3 ml-12 max-h-72 overflow-y-auto rounded-control bg-raised/50 pt-4">
          <Changelog entries={changes} installed={current} />
        </div>
      )}
    </li>
  );
}

const CHECK_HOURS: [number, string][] = [
  [1, "Каждый час"],
  [6, "Каждые 6 часов"],
  [24, "Раз в день"],
  [0, "Только вручную"],
];

const folders: [Folder, string][] = [
  ["saves", "Сохранения"],
  ["instance", "Mod Organizer 2"],
  ["game", "Игра"],
  ["backups", "Бекапы"],
  ["logs", "Логи лаунчера"],
];

function Field(props: { label: string; hint: string; children: React.ReactNode }) {
  return (
    <div className="px-5 py-5">
      <div className="text-sm font-medium">{props.label}</div>
      <div className="mt-0.5 text-[13px] text-muted">{props.hint}</div>
      <div className="mt-3">{props.children}</div>
    </div>
  );
}

function Input({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  return (
    <input
      value={value}
      spellCheck={false}
      onChange={(e) => onChange(e.target.value)}
      className="h-9 w-full rounded-control border border-input bg-input/32 px-3 font-mono text-[13px] outline-none focus:border-accent/64 focus:ring-2 focus:ring-accent/16"
    />
  );
}

function AuthorUnlock({ repo, onEnabled }: { repo: string; onEnabled: () => void }) {
  const { run, refreshStatus, refreshGames, refreshBuild } = useApp();
  const [open, setOpen] = useState(false);
  const [repoInput, setRepoInput] = useState(repo);
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open) setRepoInput(repo);
  }, [repo, open]);

  if (!open) {
    return (
      <button onClick={() => setOpen(true)} className="text-[11px] text-faint underline-offset-2 hover:text-muted hover:underline">
        Я автор сборки
      </button>
    );
  }
  const enable = () =>
    run(async () => {
      setBusy(true);
      try {
        await api.authorEnable(repoInput.trim() || null, token.trim() || null);
        await Promise.all([refreshStatus(), refreshGames(), refreshBuild()]);
        onEnabled();
      } finally {
        setBusy(false);
      }
    });

  return (
    <div className="panel px-5 py-5">
      <div className="text-sm font-medium">Режим автора</div>
      <div className="mt-0.5 text-[13px] text-muted">
        Для того, кто собирает и публикует сборку — свою собственную или командную: правки модов в этой папке становятся
        следующим выпуском, обновление и починка выключаются, появляется вкладка «Выпуск». Укажите свой репозиторий GitHub
        (для пустого репозитория создайте его с README, чтобы была ветка main) и токен с правом записи
        (fine-grained token, Contents: Read and write). Токен сохранится в диспетчере учётных данных Windows.
      </div>
      <div className="mt-3 space-y-2">
        <input
          value={repoInput}
          spellCheck={false}
          autoComplete="off"
          aria-label="Репозиторий GitHub"
          placeholder="username/my-modpack"
          onChange={(e) => setRepoInput(e.target.value)}
          className="h-9 w-full rounded-control border border-input bg-input/32 px-3 font-mono text-[13px] outline-none focus:border-accent/64 focus:ring-2 focus:ring-accent/16"
        />
        <div className="flex gap-2">
          <input
            type="password"
            value={token}
            spellCheck={false}
            autoComplete="off"
            aria-label="Токен GitHub"
            placeholder={import.meta.env.DEV ? "github_pat_… (в dev можно без токена)" : "github_pat_…"}
            onChange={(e) => setToken(e.target.value)}
            className="h-9 min-w-0 flex-1 rounded-control border border-input bg-input/32 px-3 font-mono text-[13px] outline-none focus:border-accent/64 focus:ring-2 focus:ring-accent/16"
          />
          <Button variant="primary" onClick={enable} disabled={busy || !repoInput.trim() || (!token.trim() && !import.meta.env.DEV)}>
            {busy && <Loader2 size={15} className="animate-spin" />}
            Включить
          </Button>
          <Button variant="ghost" onClick={() => setOpen(false)}>
            Отмена
          </Button>
        </div>
      </div>
    </div>
  );
}
