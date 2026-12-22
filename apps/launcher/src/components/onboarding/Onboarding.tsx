import {
  AlertTriangle,
  ArrowLeft,
  Check,
  Download,
  ExternalLink,
  FolderInput,
  FolderOpen,
  Gamepad2,
  Globe,
  HardDrive,
  KeyRound,
  Layers,
  Link2,
  Loader2,
  Radio,
} from "lucide-react";
import { animate, AnimatePresence, motion, MotionConfig, useMotionValue, useReducedMotion } from "motion/react";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Badge } from "../Badge";
import { api, gameDir, setGameDir, type TesseraBuild } from "../../api";
import Wordmark from "../../assets/tessera-logo.svg?react";
import { formatBytes } from "../../format";
import { activeInstance, useApp } from "../../store";
import { Button } from "../Button";
import { Checkbox } from "../Checkbox";
import { GamePicker } from "../GamePicker";
import { WindowControls } from "../Topbar";
import { BuildShowcase } from "./BuildShowcase";
import { cameraAt, focusFor, poseAt, poseOf, stepsFor, type Mode, type Pose, type StepId } from "./flow";
import { LauncherMock } from "./LauncherMock";
import { BLUR_SWAP, Dots, ErrorBanner, Scene } from "./parts";
import { sceneOf } from "./scenes";

const MotionWordmark = motion.create(Wordmark);
const WORDMARK_ASPECT = 1202 / 168;

const API_KEYS_URL = "https://next.nexusmods.com/settings/api-keys";
const TOPBAR_H = 48;
const MAX_ZOOM = 2.2;
const FLIGHT = { duration: 1.15, ease: [0.65, 0, 0.35, 1] as const };
const SETTLE = { duration: 0.45, ease: [0.22, 1, 0.36, 1] as const };
const FULL_VIEW: StepId[] = ["welcome", "almost", "done"];
const FINISH_MS = 1150;

interface OnboardingProps {
  canClose: boolean;
  onFinish: (startBuildInstall: boolean) => void;
  onClose?: () => void;
}

export function Onboarding(props: OnboardingProps) {
  return (
    <MotionConfig reducedMotion="user">
      <Tour {...props} />
    </MotionConfig>
  );
}

function Tour({ canClose, onFinish, onClose }: OnboardingProps) {
  const { settings, status, build, nexus, progress, saveSettings, switchInstance, startMo2Setup, refreshStatus, refreshBuild, refreshNexus, games } =
    useApp();
  const game = games?.games.find((g) => g.id === settings?.activeGame);
  const gameName = game?.name ?? "игры";
  const activeGame = settings?.activeGame;
  const reduceMotion = useReducedMotion();

  const [intro, setIntro] = useState(!reduceMotion);
  const endIntro = useCallback(() => setIntro(false), []);
  const [stepId, setStepId] = useState<StepId>("welcome");
  const [skipTour, setSkipTour] = useState(false);
  const [finishing, setFinishing] = useState(false);
  const [checksLoading, setChecksLoading] = useState(true);

  const [mode, setMode] = useState<Mode | null>(null);
  const [selectedBuild, setSelectedBuild] = useState<TesseraBuild | null>(null);
  const [library, setLibrary] = useState<{ game: string; builds: TesseraBuild[]; registryUnavailable: boolean } | null>(null);
  const [libraryLoading, setLibraryLoading] = useState(false);
  const [libraryError, setLibraryError] = useState<string | null>(null);
  const [defaultBuildDir, setDefaultBuildDir] = useState("");
  const [buildDir, setBuildDir] = useState("");
  const [mo2Dir, setMo2Dir] = useState("");
  const [existingDir, setExistingDir] = useState("");
  const [autoInstallBuild, setAutoInstallBuild] = useState(true);
  const [freeBytes, setFreeBytes] = useState<number | null>(null);
  const [setupBusy, setSetupBusy] = useState(false);
  const [mo2Waiting, setMo2Waiting] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);
  const [willInstallBuild, setWillInstallBuild] = useState(false);

  useEffect(() => {
    setSelectedBuild(null);
    setLibrary(null);
    setLibraryError(null);
    setBuildDir("");
  }, [activeGame]);

  const [nexusMode, setNexusMode] = useState<"pick" | "key" | "sso">("pick");
  const [apiKey, setApiKey] = useState("");
  const [nexusBusy, setNexusBusy] = useState(false);

  const steps = stepsFor({ mode, modpack: !!game?.modpack, skipTour });
  const installed = activeInstance(settings);
  const keepInstalled = () => {
    if (!installed) return;
    const kept: Mode = installed.modpack ? "build" : "existing";
    const after = stepsFor({ mode: kept, modpack: !!game?.modpack, skipTour });
    setMode(kept);
    setWillInstallBuild(false);
    const targetStep = after.find((s, i) => i > after.indexOf("mode") && s !== "build");
    go(targetStep ?? after[after.length - 1]);
  };
  const index = Math.max(0, steps.indexOf(stepId));
  const go = (id: StepId) => {
    setLocalError(null);
    setStepId(id);
  };
  const next = () => go(steps[Math.min(steps.length - 1, index + 1)]);
  const back = () => go(steps[Math.max(0, index - 1)]);

  useEffect(() => {
    let alive = true;
    setChecksLoading(true);
    Promise.all([api.defaultPaths().catch(() => null), refreshStatus(), refreshBuild(), refreshNexus()]).then(([defPaths]) => {
      if (!alive) return;
      if (defPaths) {
        setDefaultBuildDir(defPaths.buildDir);
        setMo2Dir(defPaths.mo2Dir);
      }
      setChecksLoading(false);
    });
    return () => {
      alive = false;
    };
  }, [refreshBuild, refreshNexus, refreshStatus, activeGame]);

  const prevProgress = useRef(progress);
  useEffect(() => {
    if (mo2Waiting && prevProgress.current && !progress) {
      setMo2Waiting(false);
      const err = useApp.getState().error;
      if (err) {
        setLocalError(err);
      } else {
        setWillInstallBuild(false);
        next();
      }
    }
    prevProgress.current = progress;
  });

  const activeDir = mode === "build" ? buildDir : mode === "mo2" ? mo2Dir : mode === "existing" ? existingDir : "";
  const diskProbeDir = mode === "build" ? buildDir.trim() || defaultBuildDir : activeDir.trim();
  useEffect(() => {
    if (!diskProbeDir) {
      setFreeBytes(null);
      return;
    }
    let alive = true;
    const t = setTimeout(() => {
      void api.diskFree(diskProbeDir).then((bytes) => {
        if (alive) setFreeBytes(bytes);
      });
    }, 180);
    return () => {
      alive = false;
      clearTimeout(t);
    };
  }, [diskProbeDir]);

  const pickBuild = useCallback(
    (picked: TesseraBuild) => {
      setSelectedBuild(picked);
      setLocalError(null);
      const existing = useApp.getState().settings?.instances.find((i) => i.modpack === picked.manifest && i.game === activeGame);
      setBuildDir(existing?.dir ?? "");
    },
    [activeGame],
  );

  const loadLibrary = useCallback(
    async (gameId: string) => {
      setLibraryLoading(true);
      setLibraryError(null);
      try {
        const view = await api.libraryTessera();
        setLibrary({ game: gameId, builds: view.builds, registryUnavailable: view.registryUnavailable });
        setSelectedBuild((prev) => {
          if (prev && view.builds.some((b) => b.manifest === prev.manifest)) return prev;
          const existing = useApp.getState().settings?.instances.find((i) => i.modpack && i.game === gameId);
          const initial = (existing && view.builds.find((b) => b.manifest === existing.modpack)) ?? view.builds[0] ?? null;
          if (initial) {
            const match = useApp.getState().settings?.instances.find((i) => i.modpack === initial.manifest && i.game === gameId);
            setBuildDir(match?.dir ?? "");
          }
          return initial;
        });
      } catch (e) {
        setLibraryError(e instanceof Error ? e.message : String(e));
      } finally {
        setLibraryLoading(false);
      }
    },
    [],
  );

  useEffect(() => {
    if (stepId !== "build" || !activeGame || library?.game === activeGame) return;
    void loadLibrary(activeGame);
  }, [stepId, activeGame, library?.game, loadLibrary]);

  const previewLibraryLink = async (input: string) => {
    const preview = await api.libraryPreview(input);
    if (activeGame && preview.game !== activeGame) {
      throw new Error(`«${preview.name}» — сборка для другой игры`);
    }
    setLibrary((prev) => {
      const current = prev && prev.game === activeGame ? prev.builds : [];
      const builds = current.some((b) => b.manifest === preview.manifest)
        ? current.map((b) => (b.manifest === preview.manifest ? preview : b))
        : [preview, ...current];
      return { game: activeGame ?? "", builds, registryUnavailable: prev?.registryUnavailable ?? false };
    });
    pickBuild(preview);
  };

  const pickGameFolder = async () => {
    setLocalError(null);
    const picked = await api.pickFolder((settings && gameDir(settings)) ?? undefined);
    if (!picked || !settings) return;
    const ok = await saveSettings({ ...settings, ...setGameDir(settings, picked) });
    if (!ok) setLocalError(useApp.getState().error);
  };

  const pickTargetFolder = async () => {
    setLocalError(null);
    const picked = await api.pickFolder(activeDir || (mode === "build" ? defaultBuildDir : "") || undefined);
    if (!picked) return;
    if (mode === "build") setBuildDir(picked);
    else if (mode === "mo2") setMo2Dir(picked);
    else setExistingDir(picked);
  };

  const confirmSetup = async () => {
    if (!mode) return;
    if (mode === "build" && !selectedBuild) return;
    setLocalError(null);
    setSetupBusy(true);
    try {
      if (mode === "build" && selectedBuild) {
        const ok = await switchInstance(() => api.libraryInstall(selectedBuild.manifest, buildDir.trim() || null));
        if (!ok) return setLocalError(useApp.getState().error);
        if (!selectedBuild.verified && !selectedBuild.own) {
          await api.libraryAdd(selectedBuild.manifest).catch(() => {});
        }
        setWillInstallBuild(autoInstallBuild && !useApp.getState().status?.installedVersion);
        next();
      } else if (mode === "mo2") {
        setMo2Waiting(true);
        await startMo2Setup(mo2Dir.trim() || null);
        if (!useApp.getState().progress) {
          setMo2Waiting(false);
          const err = useApp.getState().error;
          if (err) setLocalError(err);
        }
      } else {
        const ok = await switchInstance(() => api.instanceAdd(existingDir.trim()));
        if (!ok) return setLocalError(useApp.getState().error);
        setWillInstallBuild(false);
        next();
      }
    } finally {
      setSetupBusy(false);
    }
  };

  const setBeta = async (beta: boolean) => {
    if (!settings || settings.beta === beta) return;
    if (!(await saveSettings({ ...settings, beta }))) setLocalError(useApp.getState().error);
  };

  const startNexusSso = async () => {
    setLocalError(null);
    setNexusMode("sso");
    setNexusBusy(true);
    try {
      useApp.setState({ nexus: await api.nexusSsoLogin() });
      await refreshNexus();
    } catch (e) {
      setLocalError(String(e));
    } finally {
      setNexusMode("pick");
      setNexusBusy(false);
    }
  };

  const cancelNexusSso = async () => {
    await api.nexusSsoCancel().catch(() => {});
    setNexusMode("pick");
    setNexusBusy(false);
  };

  const submitNexusKey = async () => {
    if (!apiKey.trim()) return;
    setLocalError(null);
    setNexusBusy(true);
    try {
      useApp.setState({ nexus: await api.nexusSetKey(apiKey.trim()) });
      setApiKey("");
      await refreshNexus();
      setNexusMode("pick");
    } catch (e) {
      setLocalError(String(e));
    } finally {
      setNexusBusy(false);
    }
  };

  const toggleNxm = async (enable: boolean) => {
    if (!nexus) return;
    setLocalError(null);
    try {
      const handler = enable ? await api.nxmRegister() : await api.nxmUnregister();
      useApp.setState({ nexus: { ...nexus, handler } });
    } catch (e) {
      setLocalError(String(e));
    }
  };

  const finish = () => {
    setFinishing(true);
    setTimeout(() => onFinish(willInstallBuild), reduceMotion ? 0 : FINISH_MS);
  };

  const rootRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const size = useSize(rootRef);
  const panelH = useSize(panelRef).h;

  const gameState = checksLoading ? "checking" : status?.gameFound ? "ready" : "warn";
  const gameStatusText = checksLoading
    ? "Поиск игры…"
    : status?.gameFound
      ? status.gamePatch
        ? `Найдена · патч ${status.gamePatch}`
        : "Найдена"
      : "Не найдена — укажите папку";
  const needSpace = mode === "build" && selectedBuild && !selectedBuild.installed ? (selectedBuild.size ?? 0) : 0;
  const lowSpace = freeBytes !== null && needSpace > 0 && freeBytes < needSpace;

  const nxmRow = nexus?.handler.supported ? (
    <OptionRow
      icon={<Link2 size={16} />}
      title="Ссылки nxm://"
      sub={
        nexus.handler.ours
          ? "Кнопка «Mod Manager Download» открывает лаунчер"
          : nexus.handler.other
            ? `Сейчас их открывает ${nexus.handler.other}`
            : "Ставить моды кнопкой «Mod Manager Download»"
      }
      right={
        nexus.handler.ours ? (
          <Granted>Включено</Granted>
        ) : (
          <Button size="sm" variant="primary" onClick={() => void toggleNxm(true)}>
            Включить
          </Button>
        )
      }
    />
  ) : null;

  const content: Record<StepId, StepContent> = {
    welcome: {
      title: "Добро пожаловать в Tessera.",
      text: `Лаунчер над Mod Organizer 2 для ${gameName}: сборка модов, ваши моды и Nexus в одном окне. Пока это бета: возможны ошибки. Вот короткий тур.`,
      cta: { label: "Начать тур", onClick: next },
      secondary: {
        label: "Пропустить тур",
        onClick: () => {
          setSkipTour(true);
          go("game");
        },
      },
    },
    game: {
      title: "Сначала — игра.",
      text: "Лаунчер ищет игру в Steam, GOG и Epic сам. Если копий несколько или она лежит в другой папке, укажите её.",
      rows: (
        <>
          <GamePicker />
          <OptionRow
            icon={<Gamepad2 size={16} />}
            title={gameStatusText}
            tone={gameState}
            sub={status?.gameDir ?? `Папка с ${game?.exe.split("/").pop() ?? "игрой"}`}
            mono
            right={
              <Button size="sm" onClick={() => void pickGameFolder()}>
                <FolderOpen size={13} />
                {status?.gameFound ? "Изменить" : "Указать"}
              </Button>
            }
          />
        </>
      ),
      cta: { label: "Продолжить", onClick: next },
    },
    mode: {
      title: mo2Waiting ? "Ставим Mod Organizer 2." : "Сборка или свой MO2.",
      text: mo2Waiting
        ? "Скачиваем портативный MO2 с GitHub и настраиваем его на игру."
        : "Готовая сборка ставится и обновляется сама — выберите её в библиотеке. Можно взять чистый Mod Organizer 2 или подключить свой.",
      rows: mo2Waiting ? (
        <OptionRow
          icon={<Loader2 size={16} className="animate-spin text-accent" />}
          title={progress?.step?.label ?? "Подготовка…"}
          sub={progress?.bytes && progress.bytes.total > 0 ? `${formatBytes(progress.bytes.done)} / ${formatBytes(progress.bytes.total)}` : mo2Dir}
          mono
          progress={progress?.bytes && progress.bytes.total > 0 ? progress.bytes.done / progress.bytes.total : undefined}
        />
      ) : (
        <>
          <div className="grid grid-cols-3 gap-2">
            <ModeTile
              active={mode === "build"}
              icon={<Layers size={16} />}
              title="Готовая сборка"
              sub={selectedBuild ? selectedBuild.name : game?.modpack ? "Рекомендуем" : "Из библиотеки"}
              onClick={() => {
                setMode("build");
                go("build");
              }}
            />
            <ModeTile active={mode === "mo2"} icon={<Download size={16} />} title="Чистый MO2" sub="Скачать с GitHub" onClick={() => setMode("mo2")} />
            <ModeTile active={mode === "existing"} icon={<FolderInput size={16} />} title="Свой MO2" sub="Уже настроенный" onClick={() => setMode("existing")} />
          </div>
          <AnimatePresence initial={false}>
            {(mode === "mo2" || mode === "existing") && (
              <motion.div
                key="path"
                initial={{ opacity: 0, height: 0 }}
                animate={{ opacity: 1, height: "auto" }}
                exit={{ opacity: 0, height: 0 }}
                className="overflow-hidden"
              >
                <div className="flex gap-2 pt-0.5">
                  <input
                    value={activeDir}
                    spellCheck={false}
                    aria-label="Папка установки"
                    placeholder="D:\\Modding\\MO2"
                    onChange={(e) => {
                      setLocalError(null);
                      if (mode === "mo2") setMo2Dir(e.target.value);
                      else setExistingDir(e.target.value);
                    }}
                    className="h-9 min-w-0 flex-1 rounded-control border border-input bg-input/32 px-3 font-mono text-[13px] text-fg outline-none focus:border-accent/64 focus:ring-2 focus:ring-accent/16"
                  />
                  <Button size="lg" onClick={() => void pickTargetFolder()}>
                    <FolderOpen size={15} />
                    Обзор…
                  </Button>
                </div>
                <div className="mt-2 flex items-center justify-between gap-4 px-1 text-[12px]">
                  <span className="inline-flex items-center gap-1.5 font-mono text-muted">
                    {freeBytes !== null && (
                      <>
                        <HardDrive size={13} />
                        Свободно {formatBytes(freeBytes)}
                      </>
                    )}
                  </span>
                </div>
              </motion.div>
            )}
          </AnimatePresence>
        </>
      ),
      cta: {
        label: mo2Waiting
          ? "Устанавливаем…"
          : setupBusy
            ? "Применяем…"
            : mode === "build"
              ? "Выбрать сборку"
              : mode === "mo2"
                ? "Скачать и настроить"
                : mode === "existing"
                  ? "Подключить"
                  : "Выберите вариант",
        onClick: () => {
          if (mode === "build") go("build");
          else void confirmSetup();
        },
        disabled: !mode || setupBusy || mo2Waiting || (mode === "existing" && !existingDir.trim()),
      },
      secondary: mo2Waiting
        ? { label: "Отменить", onClick: () => void api.cancelUpdate() }
        : installed
          ? { label: `Оставить как есть: ${installed.name}`, onClick: keepInstalled }
          : undefined,
    },
    build: {
      rows: selectedBuild ? (
        <div>
          <div className="flex gap-2">
            <input
              value={buildDir}
              spellCheck={false}
              aria-label="Папка установки сборки"
              placeholder="Папка установки (по умолчанию)"
              onChange={(e) => {
                setLocalError(null);
                setBuildDir(e.target.value);
              }}
              className="h-9 min-w-0 flex-1 rounded-control border border-input bg-input/32 px-3 font-mono text-[13px] text-fg outline-none focus:border-accent/64 focus:ring-2 focus:ring-accent/16"
            />
            <Button size="lg" onClick={() => void pickTargetFolder()}>
              <FolderOpen size={15} />
              Обзор…
            </Button>
          </div>
          <div className="mt-2 flex items-center justify-between gap-4 px-1 text-[12px]">
            <span className={`inline-flex items-center gap-1.5 font-mono ${lowSpace ? "text-bad" : "text-muted"}`}>
              {freeBytes !== null && (
                <>
                  {lowSpace ? <AlertTriangle size={13} /> : <HardDrive size={13} />}
                  Свободно {formatBytes(freeBytes)}
                  {needSpace > 0 && ` · нужно ~${formatBytes(needSpace)}`}
                </>
              )}
            </span>
            {!selectedBuild.installed && (
              <label className="flex cursor-pointer items-center gap-2 text-muted hover:text-fg">
                <Checkbox checked={autoInstallBuild} onChange={setAutoInstallBuild} />
                Сразу начать загрузку
              </label>
            )}
          </div>
        </div>
      ) : undefined,
      cta: {
        label: setupBusy
          ? "Применяем…"
          : selectedBuild
            ? selectedBuild.installed
              ? `Открыть ${selectedBuild.name}`
              : `Выбрать ${selectedBuild.name}`
            : "Выберите сборку",
        onClick: () => void confirmSetup(),
        disabled: !selectedBuild || setupBusy,
      },
      secondary: installed ? { label: `Оставить как есть: ${installed.name}`, onClick: keepInstalled } : undefined,
    },
    updates: {
      title: "Обновления — только разница.",
      text: "Новая версия сборки докачивает лишь изменённые моды: части качаются параллельно, каждая сверяется по хешу.",
      rows: (
        <OptionRow
          icon={<Radio size={16} />}
          title="Канал обновлений"
          sub={settings?.beta ? "Бета: новые версии раньше, могут быть сырыми" : "Релиз: проверенные версии"}
          right={
            <div className="flex items-center gap-0.5 rounded-lg border border-line bg-surface p-0.5">
              {([false, true] as const).map((beta) => (
                <button
                  key={String(beta)}
                  type="button"
                  onClick={() => void setBeta(beta)}
                  className={`h-7 rounded-md px-3 text-[12px] transition-colors ${
                    !!settings?.beta === beta ? "bg-raised text-fg" : "text-muted hover:text-fg"
                  }`}
                >
                  {beta ? "Бета" : "Релиз"}
                </button>
              ))}
            </div>
          }
        />
      ),
      cta: { label: "Продолжить", onClick: next },
    },
    own: {
      title: "Ваши моды неприкосновенны.",
      text: "Всё, что вы ставите сами, живёт в «Моих модах» поверх сборки. Обновления их не трогают, а ваша версия мода сборки остаётся вашей.",
      cta: { label: "Продолжить", onClick: next },
    },
    nexus: {
      title: "Nexus в один клик.",
      text: "Кнопка «Mod Manager Download» на сайте отправляет мод в лаунчер, установщики FOMOD проходят прямо здесь.",
      rows: nxmRow,
      cta: { label: "Продолжить", onClick: next },
    },
    diagnose: {
      title: "Вылетело — разберёмся.",
      text: "После игры лаунчер читает логи фреймворков и показывает, какой мод сломался и что с ним сделать.",
      cta: { label: "Продолжить", onClick: next },
    },
    almost: {
      title: "Почти готово.",
      text: "Подключите Nexus Mods, чтобы качать моды и проверять обновления. Можно и позже, в настройках.",
      rows: (
        <>
          <OptionRow icon={<Gamepad2 size={16} />} title={gameName} sub={gameStatusText} right={status?.gameFound ? <Granted>Найдена</Granted> : undefined} />
          <OptionRow
            icon={<Globe size={16} />}
            title="Nexus Mods"
            sub={
              nexus?.account
                ? `${nexus.account.name} · ${nexus.account.premium ? "Premium" : "бесплатный аккаунт"}`
                : nexusMode === "sso"
                  ? "Подтвердите вход в открывшейся вкладке браузера"
                  : "Скачивание модов и проверка обновлений"
            }
            right={
              nexus?.account ? (
                <Granted>Подключён</Granted>
              ) : nexusMode === "sso" ? (
                <Button size="sm" onClick={() => void cancelNexusSso()}>
                  <Loader2 size={13} className="animate-spin" />
                  Отмена
                </Button>
              ) : (
                <div className="flex gap-1.5">
                  <Button size="sm" variant="ghost" onClick={() => setNexusMode(nexusMode === "key" ? "pick" : "key")}>
                    <KeyRound size={13} />
                    Ключ
                  </Button>
                  {nexus?.sso ? (
                    <Button size="sm" variant="primary" onClick={() => void startNexusSso()}>
                      Войти
                    </Button>
                  ) : (
                    <Button size="sm" variant="primary" onClick={() => void api.openUrl(API_KEYS_URL)}>
                      <ExternalLink size={13} />
                      Получить ключ
                    </Button>
                  )}
                </div>
              )
            }
          />
          <AnimatePresence initial={false}>
            {nexusMode === "key" && !nexus?.account && (
              <motion.div key="key" initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: "auto" }} exit={{ opacity: 0, height: 0 }} className="overflow-hidden">
                <div className="flex gap-2">
                  <input
                    type="password"
                    value={apiKey}
                    spellCheck={false}
                    autoComplete="off"
                    autoFocus
                    placeholder="Personal API Key из Settings → API Keys"
                    onChange={(e) => setApiKey(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && apiKey.trim() && !nexusBusy) void submitNexusKey();
                    }}
                    className="h-9 min-w-0 flex-1 rounded-control border border-input bg-input/32 px-3 font-mono text-[13px] text-fg outline-none focus:border-accent/64 focus:ring-2 focus:ring-accent/16"
                  />
                  <Button size="lg" variant="primary" disabled={nexusBusy || !apiKey.trim()} onClick={() => void submitNexusKey()}>
                    {nexusBusy && <Loader2 size={14} className="animate-spin" />}
                    Войти
                  </Button>
                </div>
              </motion.div>
            )}
          </AnimatePresence>
          {nxmRow}
        </>
      ),
      cta: { label: "Продолжить", onClick: next },
    },
    done: {
      title: "Всё готово.",
      text: willInstallBuild
        ? "Сборка начнёт загружаться, как только откроется лаунчер. Пока она качается, можно заглянуть в настройки."
        : "«Играть» — справа вверху, моды — в списке, настройки — внизу слева.",
      cta: { label: willInstallBuild ? "Начать установку сборки" : "Открыть лаунчер", onClick: finish, disabled: finishing },
    },
  };
  const current = content[stepId];

  const view = finishing
    ? { x: 0, y: 0, w: size.w, h: size.h }
    : inset({ x: 0, y: TOPBAR_H, w: size.w, h: Math.max(120, size.h - TOPBAR_H - panelH + 40) }, FULL_VIEW.includes(stepId) ? 0.84 : 0.96);
  const focus = finishing ? { x: 0, y: 0, w: size.w, h: size.h } : focusFor(stepId, size.w, size.h);
  const target = poseOf(focus, view, finishing ? 1 : MAX_ZOOM);
  const camera = useCamera(target, `${stepId}|${finishing}`, finishing ? 0 : 0.22, size.w > 0, !!reduceMotion);

  const backDisabled = index === 0 || intro || finishing || mo2Waiting || setupBusy;

  return (
    <div ref={rootRef} className="relative h-full w-full overflow-hidden bg-bg text-fg select-none">
      <motion.div
        className="absolute inset-0"
        initial={false}
        animate={intro ? { filter: "blur(26px)", scale: 1.06 } : { filter: "blur(0px)", scale: 1 }}
        transition={{ duration: 0.9, ease: [0.22, 1, 0.36, 1] }}
      >
        <Scene picture={sceneOf(stepId)} hidden={finishing} />

        {size.w > 0 && (
          <motion.div
            aria-hidden
            inert
            className="pointer-events-none absolute top-0 left-0 origin-top-left"
            style={{ x: camera.x, y: camera.y, scale: camera.scale, width: size.w, height: size.h }}
            initial={false}
            animate={{ opacity: stepId === "build" ? 0 : 1, filter: stepId === "build" ? "blur(16px)" : "blur(0px)" }}
            transition={SETTLE}
          >
            <motion.div
              className="h-full w-full overflow-hidden"
              initial={false}
              animate={{
                borderRadius: finishing ? 0 : 14,
                boxShadow: finishing ? "0 0 0 0px rgb(255 255 255 / 0), 0 0 0 0 rgb(0 0 0 / 0)" : "0 0 0 1px rgb(255 255 255 / 0.12), 0 40px 120px 0 rgb(0 0 0 / 0.85)",
              }}
              transition={SETTLE}
            >
              <LauncherMock
                step={finishing ? "done" : stepId}
                scene={sceneOf("done")}
                width={size.w}
                height={size.h}
                game={game}
                gameFound={gameStatusText}
                version={build?.latestVersion ?? "1.4.0"}
              />
            </motion.div>
          </motion.div>
        )}

        <AnimatePresence>
          {stepId === "build" && !finishing && (
            <motion.div
              key="build-showcase"
              {...BLUR_SWAP}
              className="absolute inset-x-0 top-12 z-10 overflow-y-auto"
              style={{ bottom: Math.max(150, panelH - 36) }}
            >
              <BuildShowcase
                gameName={gameName}
                builds={library && library.game === activeGame ? library.builds : []}
                loading={libraryLoading}
                error={libraryError}
                registryUnavailable={library && library.game === activeGame ? library.registryUnavailable : false}
                selected={selectedBuild}
                onSelect={pickBuild}
                onRetry={() => activeGame && void loadLibrary(activeGame)}
                onPreviewLink={previewLibraryLink}
              />
            </motion.div>
          )}
        </AnimatePresence>

        <AnimatePresence>
          {stepId === "done" && !finishing && (
            <motion.div
              key="dim"
              className="pointer-events-none absolute inset-0 bg-black/55 backdrop-blur-[2px]"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.6 }}
            />
          )}
        </AnimatePresence>
        {stepId === "done" && size.w > 0 && <FinaleLogo center={{ x: view.x + view.w / 2, y: view.y + view.h / 2 }} finishing={finishing} />}

        <motion.div
          ref={panelRef}
          className="absolute inset-x-0 bottom-0 z-20 bg-[linear-gradient(to_bottom,transparent,#000_48px)] px-8 pt-14 pb-7"
          initial={false}
          animate={finishing ? { opacity: 0, y: 40 } : { opacity: 1, y: 0 }}
          transition={{ duration: 0.4, ease: [0.4, 0, 1, 1] }}
        >
          <div className="mx-auto flex max-w-[600px] flex-col items-center text-center">
            <Dots count={steps.length} index={index} />
            <AnimatePresence mode="popLayout" initial={false}>
              <motion.div key={stepId} {...BLUR_SWAP} className="flex w-full flex-col items-center">
                {current.title && <h1 className="mt-5 text-[27px] leading-tight font-semibold tracking-tight">{current.title}</h1>}
                {current.text && <p className="mt-2 max-w-[540px] text-[14px] leading-relaxed text-muted">{current.text}</p>}
                {current.rows && <div className="mt-5 w-full max-w-[520px] space-y-1.5 text-left">{current.rows}</div>}
              </motion.div>
            </AnimatePresence>
            {localError && <ErrorBanner message={localError} onDismiss={() => setLocalError(null)} />}
            <motion.div layout="position" className="mt-6 flex flex-col items-center">
              <Button variant="primary" className="h-11 min-w-64 rounded-full px-8 text-[15px]" disabled={current.cta.disabled} onClick={current.cta.onClick}>
                <AnimatePresence mode="popLayout" initial={false}>
                  <motion.span key={current.cta.label} {...BLUR_SWAP}>
                    {current.cta.label}
                  </motion.span>
                </AnimatePresence>
              </Button>
              <div className="mt-2.5 h-5">
                {current.secondary && (
                  <button type="button" onClick={current.secondary.onClick} className="text-[13px] text-faint transition-colors hover:text-fg">
                    {current.secondary.label}
                  </button>
                )}
              </div>
            </motion.div>
          </div>
        </motion.div>
      </motion.div>

      <motion.div
        data-tauri-drag-region
        className="absolute inset-x-0 top-0 z-30 flex h-12 items-center gap-2 px-6"
        initial={false}
        animate={{ opacity: intro || finishing ? 0 : 1 }}
      >
        <AnimatePresence>
          {!backDisabled && (
            <motion.button
              key="back"
              type="button"
              aria-label="Назад"
              onClick={back}
              initial={{ opacity: 0, scale: 0.8 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.8 }}
              className="flex size-9 items-center justify-center rounded-full border border-line bg-surface/80 text-muted backdrop-blur-md transition-colors hover:text-fg"
            >
              <ArrowLeft size={16} />
            </motion.button>
          )}
        </AnimatePresence>
        <div data-tauri-drag-region className="h-full flex-1" />
        {canClose && onClose && (
          <div className="flex h-9 items-center rounded-lg border border-line bg-surface/80 px-1 backdrop-blur-md">
            <Button variant="ghost" size="sm" onClick={onClose}>
              Закрыть тур
            </Button>
          </div>
        )}
        <WindowControls />
      </motion.div>

      <AnimatePresence>{intro && <Intro gameName={gameName} onDone={endIntro} />}</AnimatePresence>
    </div>
  );
}

interface StepContent {
  title?: string;
  text?: string;
  rows?: ReactNode;
  cta: { label: string; onClick: () => void; disabled?: boolean };
  secondary?: { label: string; onClick: () => void };
}

function useSize(ref: React.RefObject<HTMLElement | null>): { w: number; h: number } {
  const [size, setSize] = useState({ w: 0, h: 0 });
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => setSize({ w: el.offsetWidth, h: el.offsetHeight });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [ref]);
  return size;
}

function inset(r: { x: number; y: number; w: number; h: number }, keep: number) {
  return { x: r.x + (r.w * (1 - keep)) / 2, y: r.y + (r.h * (1 - keep)) / 2, w: r.w * keep, h: r.h * keep };
}

function useCamera(target: Pose, move: string, dip: number, ready: boolean, instant: boolean) {
  const x = useMotionValue(0);
  const y = useMotionValue(0);
  const scale = useMotionValue(1);
  const pose = useRef<Pose | null>(null);
  const lastMove = useRef(move);
  const key = `${move}|${target.focusX}|${target.focusY}|${target.viewX}|${target.viewY}|${target.scale}`;

  useEffect(() => {
    if (!ready) return;
    const apply = (c: { x: number; y: number; scale: number }) => {
      x.set(c.x);
      y.set(c.y);
      scale.set(c.scale);
    };
    const from = pose.current;
    if (!from || instant) {
      pose.current = target;
      apply(cameraAt(target, target, 1, 0));
      return;
    }
    const flight = lastMove.current !== move;
    lastMove.current = move;
    const curve = flight ? dip : 0;
    const controls = animate(0, 1, {
      ...(flight ? FLIGHT : SETTLE),
      onUpdate: (t) => {
        pose.current = poseAt(from, target, t, curve);
        apply(cameraAt(from, target, t, curve));
      },
    });
    return () => controls.stop();
  }, [key, ready, instant]);

  return { x, y, scale };
}

function Intro({ gameName, onDone }: { gameName: string; onDone: () => void }) {
  useEffect(() => {
    const t = setTimeout(onDone, 3100);
    const skip = (e: KeyboardEvent) => {
      if (e.key === "Enter" || e.key === " " || e.key === "Escape") onDone();
    };
    window.addEventListener("keydown", skip);
    return () => {
      clearTimeout(t);
      window.removeEventListener("keydown", skip);
    };
  }, [onDone]);
  const caption = `Mod Organizer 2 · ${gameName}`;
  const typeFrom = 1.55;
  const typeStep = 0.028;
  return (
    <motion.button
      type="button"
      onClick={onDone}
      aria-label="Пропустить заставку"
      className="absolute inset-0 z-40 flex cursor-default flex-col items-center justify-center gap-4 outline-none"
      exit={{ opacity: 0, filter: "blur(12px)", scale: 1.04 }}
      transition={{ duration: 0.7, ease: [0.22, 1, 0.36, 1] }}
    >
      <span className="relative block">
        <MotionWordmark
          role="img"
          aria-label="Tessera"
          className="block h-14 w-auto text-accent"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          transition={{ delay: 0.8, duration: 0 }}
        />
        <motion.span
          aria-hidden
          className="absolute -inset-x-2 -inset-y-1.5 bg-accent"
          initial={{ clipPath: "inset(0 100% 0 0)" }}
          animate={{ clipPath: ["inset(0 100% 0 0)", "inset(0 0% 0 0)", "inset(0 0% 0 100%)"] }}
          transition={{ duration: 1.1, delay: 0.3, times: [0, 0.45, 1], ease: [0.76, 0, 0.24, 1] }}
        />
      </span>
      <motion.span
        aria-hidden
        className="h-px w-64 origin-left bg-white/25"
        initial={{ scaleX: 0 }}
        animate={{ scaleX: 1 }}
        transition={{ delay: 1.2, duration: 0.5, ease: [0.76, 0, 0.24, 1] }}
      />
      <span className="flex items-center font-mono text-xs tracking-wide text-muted" aria-label={caption}>
        {[...caption].map((ch, i) => (
          <motion.span key={i} aria-hidden className="whitespace-pre" initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ delay: typeFrom + i * typeStep, duration: 0 }}>
            {ch}
          </motion.span>
        ))}
        <motion.span
          aria-hidden
          className="ml-1 inline-block h-3 w-1.5 bg-accent"
          initial={{ opacity: 0 }}
          animate={{ opacity: [1, 1, 0, 0] }}
          transition={{ delay: typeFrom, duration: 0.9, times: [0, 0.5, 0.5, 1], repeat: Infinity, ease: "linear" }}
        />
      </span>
    </motion.button>
  );
}

function FinaleLogo({ center, finishing }: { center: { x: number; y: number }; finishing: boolean }) {
  const height = 44;
  const width = height * WORDMARK_ASPECT;
  const landed = { left: 16, top: 15, height: 16, width: 16 * WORDMARK_ASPECT };
  return (
    <MotionWordmark
      aria-hidden
      className="pointer-events-none absolute z-10 max-w-none text-accent drop-shadow-[0_0_28px_rgb(243_230_0/0.45)]"
      initial={{ opacity: 0, scale: 0.4, left: center.x - width / 2, top: center.y - height / 2, height, width }}
      animate={
        finishing
          ? { opacity: [1, 1, 0], scale: 1, ...landed, filter: "drop-shadow(0 0 0px rgb(243 230 0 / 0))" }
          : { opacity: 1, scale: 1, left: center.x - width / 2, top: center.y - height / 2, height, width }
      }
      transition={
        finishing
          ? { duration: 0.95, ease: [0.65, 0, 0.35, 1], opacity: { duration: 1.1, times: [0, 0.85, 1] } }
          : { type: "spring", stiffness: 260, damping: 16, delay: 0.5 }
      }
    />
  );
}

type Tone = "checking" | "ready" | "warn";

function OptionRow(props: { icon: ReactNode; title: string; sub?: string; right?: ReactNode; tone?: Tone; mono?: boolean; progress?: number }) {
  const tone = props.tone === "ready" ? "text-ok" : props.tone === "warn" ? "text-warn" : "text-fg";
  return (
    <div className="relative flex min-h-13 items-center gap-3 overflow-hidden rounded-xl bg-white/[0.035] px-3.5 py-2 ring-1 ring-line backdrop-blur-md">
      <span className="flex size-5 shrink-0 items-center justify-center text-muted">
        {props.tone === "checking" ? <Loader2 size={16} className="animate-spin" /> : props.icon}
      </span>
      <span className="min-w-0 flex-1">
        <span className={`block truncate text-[13px] font-medium ${tone}`}>{props.title}</span>
        {props.sub && <span className={`block truncate text-[12px] text-faint ${props.mono ? "font-mono text-[11px]" : ""}`}>{props.sub}</span>}
      </span>
      {props.right && <span className="shrink-0">{props.right}</span>}
      {props.progress !== undefined && (
        <span className="absolute inset-x-0 bottom-0 h-0.5 bg-raised">
          <span className="block h-full bg-accent transition-[width]" style={{ width: `${Math.min(100, props.progress * 100)}%` }} />
        </span>
      )}
    </div>
  );
}

function Granted({ children }: { children: string }) {
  return (
    <Badge variant="success">
      <Check size={13} />
      {children}
    </Badge>
  );
}

function ModeTile(props: { active: boolean; icon: ReactNode; title: string; sub: string; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={props.onClick}
      className={`relative flex min-w-0 flex-col items-start gap-2 rounded-xl px-3.5 py-3 text-left ring-1 backdrop-blur-md transition-[background-color,box-shadow] ${
        props.active ? "bg-accent/8 ring-accent" : "bg-white/[0.035] ring-line hover:bg-white/[0.06]"
      }`}
    >
      <span className={props.active ? "text-accent" : "text-muted"}>{props.icon}</span>
      <span className="w-full min-w-0 pr-4">
        <span className="block truncate text-[13px] font-medium text-fg">{props.title}</span>
        <span className="block truncate text-[11px] text-faint">{props.sub}</span>
      </span>
      {props.active && (
        <motion.span layoutId="mode-check" className="absolute top-2.5 right-2.5 flex size-4 items-center justify-center rounded-full bg-accent text-accent-fg">
          <Check size={11} strokeWidth={3} />
        </motion.span>
      )}
    </button>
  );
}
