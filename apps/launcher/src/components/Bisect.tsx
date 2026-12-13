import { Bug, BugOff, Loader2, Play, Search, SearchCheck, SkipForward, Undo2, X } from "lucide-react";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { api, type BisectStatus, type BisectVerdict, type BisectView } from "../api";
import { plural } from "../format";
import { useApp } from "../store";
import { Button } from "./Button";
import { Checkbox } from "./Checkbox";
import { Chip } from "./Chip";
import { Dialog, DialogClose } from "./Dialog";
import { segmentedGroupClassName } from "./SegmentedControl";

type Props = {
  view: BisectView;
  locked: boolean;
  lockReason: string;
  busy: boolean;
  onAnswer: (verdict: BisectVerdict) => void;
  onBack: () => void;
  onFinish: (disable: boolean) => void;
  onNextRound: () => void;
  onRun: () => void;
};

const list = (mods: string[], max = 12) => (mods.length > max ? `${mods.slice(0, max).join(", ")} и ещё ${mods.length - max}` : mods.join(", "));
const fps = (n: number | null) => (n === null ? "—" : `${Math.round(n * 10) / 10}`);

function stepText(view: BisectView): string {
  const rest = view.off.length > 0 ? " (кроме уже найденных)" : "";
  switch (view.check) {
    case "full":
      return view.benchmark ? `Замер со всеми подозреваемыми${rest}.` : `Включены все подозреваемые${rest}. Баг ещё есть?`;
    case "control":
      return "Контроль: все подозреваемые выключены. Если баг остался, дело не в них.";
    case "verify":
      return `Проверка: из подозреваемых включён только найденный: ${list(view.kept)}.`;
    default:
      return `Включено ${view.enabled.length} из ${view.suspects} подозреваемых${view.kept.length > 0 ? `, и найденные: ${list(view.kept)}` : ""}.`;
  }
}

function outcomeText(view: BisectView): { title: string; text: string } {
  const outcome = view.outcome!;
  const before = view.off.length > 0 ? ` Раньше найдены: ${list(view.off)}.` : "";
  switch (outcome.kind) {
    case "found":
      return outcome.mods.length === 1
        ? { title: `Нашли: ${outcome.mods[0]}`, text: `Проверен отдельно: баг даёт он.${before}` }
        : { title: `Нашли: ${list(outcome.mods)}`, text: `Баг дают вместе: по отдельности его нет.${before}` };
    case "notMods":
      return {
        title: "Баг не в подозреваемых модах",
        text: "Баг остался со всеми выключенными подозреваемыми, так что дело не в них: ищите в модах ядра, закреплённых модах, самой игре, драйвере или настройках.",
      };
    case "clear":
      return view.off.length > 0
        ? { title: "Больше ничего не нашли", text: `С остальными модами всё в порядке.${before}` }
        : view.benchmark
          ? {
              title: "Моды почти не влияют на FPS",
              text: `Со всеми подозреваемыми ${fps(view.fps.full)} FPS, без них ${fps(view.fps.clean)}. Проверьте драйвер видеокарты, DLSS/FSR, заполнение видеопамяти и настройки графики.`,
            }
          : { title: "Бага нет", text: "Со всеми модами баг не повторился." };
    case "unclear":
      return {
        title: "Результат не повторился",
        text: `Ответы противоречат друг другу или все варианты пропущены. Проверьте вручную: ${list(outcome.mods)}.`,
      };
  }
}

export function BisectPanel({ view, locked, lockReason, busy, onAnswer, onBack, onFinish, onNextRound, onRun }: Props) {
  const off = locked || busy;
  const title = locked ? lockReason : undefined;
  const answer = (verdict: BisectVerdict, label: string, icon: ReactNode, primary = false) => (
    <Button variant={primary ? "primary" : "secondary"} size="sm" disabled={off} title={title} onClick={() => onAnswer(verdict)}>
      {icon}
      {label}
    </Button>
  );
  const found = view.outcome?.kind === "found";
  const head = view.outcome ? outcomeText(view) : null;

  return (
    <div role="region" aria-label="Поиск сломанного мода" className="mt-3 rounded-xl border border-accent/32 bg-accent/8 px-4 py-3 text-[13px]">
      <div className="flex items-center gap-3">
        <SearchCheck size={16} className="shrink-0 text-accent" />
        <div className="min-w-0 flex-1">
          {head ? (
            <>
              <div className="font-medium text-fg">{head.title}</div>
              <div className="text-muted">{head.text}</div>
            </>
          ) : (
            <>
              <div className="font-medium text-fg">
                {`Шаг ${view.step}, ещё ≈${view.stepsLeft} ${plural(view.stepsLeft, "шаг", "шага", "шагов")} · подозреваемых ${view.suspects} из ${view.total}`}
              </div>
              <div className="text-muted">
                {stepText(view)}{" "}
                {view.benchmark
                  ? view.running
                    ? "Идёт бенчмарк: около минуты, потом лаунчер сам закроет игру и запишет результат."
                    : "Лаунчер запустит встроенный бенчмарк и сам сравнит FPS."
                  : "Запустите игру кнопкой «Играть», проверьте баг, закройте игру и ответьте."}
              </div>
            </>
          )}
          {view.benchmark && (
            <div className="mt-1 font-mono text-[12px] text-muted tabular-nums">
              {`все вкл. ${fps(view.fps.full)} · все выкл. ${fps(view.fps.clean)} · последний ${fps(view.fps.last)} FPS`}
            </div>
          )}
        </div>
        {(busy || view.running) && <Loader2 size={14} className="animate-spin text-muted" />}
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-2">
        {view.outcome ? (
          <>
            {(found || view.off.length > 0) && (
              <Button variant="primary" size="sm" disabled={off} title={title} onClick={() => onFinish(true)}>
                <BugOff size={14} />
                Выключить найденное и вернуть список
              </Button>
            )}
            {found && (
              <Button size="sm" disabled={off} title={title ?? "Выключить найденное и проверить остальные моды"} onClick={onNextRound}>
                <Search size={14} />
                Искать дальше
              </Button>
            )}
          </>
        ) : view.benchmark ? (
          (!view.running || !locked) && (
            <Button variant="primary" size="sm" disabled={off} title={title} onClick={onRun}>
              <Play size={14} />
              {view.running ? "Запустить замер снова" : "Запустить замер"}
            </Button>
          )
        ) : (
          <>
            {answer("bug", "Баг остался", <Bug size={14} />, true)}
            {answer("clean", "Баг пропал", <BugOff size={14} />)}
            {view.check === "split" && answer("skip", "Не проверил", <SkipForward size={14} />)}
          </>
        )}
        {view.canBack && (
          <Button variant="ghost" size="sm" disabled={off} title={title ?? "Отменить последний ответ"} onClick={onBack}>
            <Undo2 size={14} />
            Назад
          </Button>
        )}
        <Button variant="ghost" size="sm" className="ml-auto" disabled={off} title={title} onClick={() => onFinish(false)}>
          <X size={14} />
          {view.outcome ? "Вернуть список как был" : "Прервать и вернуть список"}
        </Button>
      </div>
    </div>
  );
}

function StartDialog({ status, locked, lockReason, busy, onStart, onClose }: {
  status: BisectStatus;
  locked: boolean;
  lockReason: string;
  busy: boolean;
  onStart: (benchmark: boolean, keep: string[]) => void;
  onClose: () => void;
}) {
  const [benchmark, setBenchmark] = useState(false);
  const [keep, setKeep] = useState<Set<string>>(() => new Set());
  const [query, setQuery] = useState("");
  const shown = useMemo(
    () => status.candidates.filter((m) => m.toLowerCase().includes(query.trim().toLowerCase())),
    [status.candidates, query],
  );
  const toggle = (m: string, on: boolean) =>
    setKeep((prev) => {
      const next = new Set(prev);
      if (on) next.add(m);
      else next.delete(m);
      return next;
    });

  return (
    <Dialog onClose={onClose} className="max-h-full max-w-xl">
      <div className="flex h-14 shrink-0 items-center gap-3 border-b border-line px-5">
        <SearchCheck size={16} className="text-muted" />
        <div className="min-w-0 flex-1 truncate text-sm font-semibold">Найти сломанный мод</div>
        <DialogClose onClick={onClose} />
      </div>
      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-5 py-4 text-[13px] text-muted">
        {status.benchmark && (
          <div role="group" aria-label="Что ищем" className={segmentedGroupClassName}>
            <Chip active={!benchmark} onClick={() => setBenchmark(false)}>
              Вылет или баг
            </Chip>
            <Chip active={benchmark} onClick={() => setBenchmark(true)}>
              Низкий FPS
            </Chip>
          </div>
        )}
        {benchmark ? (
          <p>
            Лаунчер сам запускает встроенный бенчмарк игры: одна и та же сцена каждый раз, FPS меряется, а не на глаз.
            Сначала два замера, со всеми модами и без них: если разница меньше 5%, дело не в модах. Дальше на каждом шаге
            около минуты. Если FPS съедают сразу несколько модов, найдётся самый маленький набор, который отнимает больше
            половины. Геймплейные скрипты на бенчмарк почти не влияют, текстуры, освещение и толпы влияют.
          </p>
        ) : (
          <p>
            Игра вылетает без ошибок в логах или что-то сломалось в игре? Первый шаг выключает всех подозреваемых: если баг
            остался, дело не в модах. Дальше каждый шаг делит подозреваемых пополам, вы запускаете игру и отвечаете. В конце
            найденный мод проверяется отдельно, а если баг дают два мода вместе, найдутся оба. Среди 200 модов хватает 10
            шагов.
          </p>
        )}
        <p>
          Моды ядра сборки и то, что им нужно, не выключаются. Не сохраняйтесь во время поиска: моды пишут свои данные в
          сохранения. Список вернётся в конце, его можно вернуть и из истории списка.
        </p>
        {status.candidates.length > 0 && (
          <div>
            <div className="mb-1.5 flex items-center justify-between gap-3">
              <span className="text-fg">
                Не выключать{keep.size > 0 && <span className="text-muted">{` · ${keep.size}`}</span>}
              </span>
              <input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Поиск мода"
                spellCheck={false}
                className="h-7 w-48 rounded-control border border-input bg-surface px-2.5 text-[12px] outline-none placeholder:text-faint focus:border-accent/64"
              />
            </div>
            <p className="mb-1.5 text-[12px]">Отметьте моды, в которых уверены или без которых бага не воспроизвести.</p>
            <ul className="max-h-48 overflow-y-auto rounded-lg border border-line/60 px-2 py-1">
              {shown.map((m) => (
                <li key={m}>
                  <label className="flex cursor-pointer items-center gap-2 py-1 text-fg">
                    <Checkbox checked={keep.has(m)} onChange={(on) => toggle(m, on)} />
                    <span className="truncate">{m}</span>
                  </label>
                </li>
              ))}
            </ul>
          </div>
        )}
        <div className="flex justify-end gap-2 pt-1">
          <Button onClick={onClose}>Отмена</Button>
          <Button variant="primary" disabled={locked || busy} title={locked ? lockReason : undefined} onClick={() => onStart(benchmark, [...keep])}>
            {busy ? <Loader2 size={14} className="animate-spin" /> : <SearchCheck size={14} />}
            Начать поиск
          </Button>
        </div>
      </div>
    </Dialog>
  );
}

export function Bisect({ starting, onStartClose, locked, lockReason, onChanged }: {
  starting: boolean;
  onStartClose: () => void;
  locked: boolean;
  lockReason: string;
  onChanged: () => Promise<void>;
}) {
  const { run, status: app } = useApp();
  const [status, setStatus] = useState<BisectStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const view = status?.session ?? null;
  const setView = (session: BisectView | null) => setStatus((s) => (s ? { ...s, session } : s));
  const gameRunning = !!app?.gameRunning;

  const refresh = () => api.bisectStatus().then(setStatus, () => setStatus(null));
  useEffect(() => {
    void refresh();
  }, [starting]);

  const act = (action: () => Promise<void>) =>
    run(async () => {
      setBusy(true);
      try {
        await action();
        await onChanged();
      } finally {
        setBusy(false);
      }
    });

  useEffect(() => {
    if (!view?.running) return;
    if (view.ready && gameRunning) {
      void api.stopGame();
      return;
    }
    if (view.ready && !locked) {
      void act(async () => setView(await api.bisectMeasure()));
      return;
    }
    const timer = setInterval(() => void refresh(), 3000);
    return () => clearInterval(timer);
  }, [view?.running, view?.ready, locked, gameRunning]);

  const finish = (disable: boolean) =>
    act(async () => {
      const off = await api.bisectFinish(disable);
      await refresh();
      if (off.length > 0) useApp.setState({ notice: `Список вернулся, выключены: ${off.join(", ")}` });
    });

  return (
    <>
      {view && (
        <BisectPanel
          view={view}
          locked={locked}
          lockReason={lockReason}
          busy={busy}
          onAnswer={(verdict) => act(async () => setView(await api.bisectAnswer(verdict)))}
          onBack={() => act(async () => setView(await api.bisectBack()))}
          onNextRound={() => act(async () => setView(await api.bisectNextRound()))}
          onRun={() =>
            act(async () => {
              useApp.setState({ launchedAt: Date.now(), runReport: null });
              await api.bisectRunBenchmark();
              await refresh();
            })
          }
          onFinish={finish}
        />
      )}
      {starting && status && !view && (
        <StartDialog
          status={status}
          locked={locked}
          lockReason={lockReason}
          busy={busy}
          onClose={onStartClose}
          onStart={(benchmark, keep) =>
            act(async () => {
              setView(await api.bisectStart(benchmark, keep));
              onStartClose();
            })
          }
        />
      )}
    </>
  );
}
