import { Bug, BugOff, Check, Loader2, Search, SearchCheck, SkipForward, Undo2, X } from "lucide-react";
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
  autoBenchmark: boolean;
  locked: boolean;
  lockReason: string;
  busy: boolean;
  onAnswer: (verdict: BisectVerdict) => void;
  onBack: () => void;
  onFinish: (disable: boolean) => void;
  onNextRound: () => void;
  onMeasure: (fps: number | null) => void;
};

const list = (mods: string[], max = 12) => (mods.length > max ? `${mods.slice(0, max).join(", ")} и ещё ${mods.length - max}` : mods.join(", "));
const fps = (n: number | null) => (n === null ? "—" : `${Math.round(n * 10) / 10}`);

function stepHeader(view: BisectView): string {
  const base = `Шаг ${view.step}, ещё ≈${view.stepsLeft} ${plural(view.stepsLeft, "шаг", "шага", "шагов")}`;
  if (view.phase.kind === "categories") {
    return `${base} · категорий ${view.suspects} из ${view.categoriesTotal}`;
  }
  if (view.phase.kind === "categoryMods") {
    return `${base} · категория ${list(view.phase.categories, 3)} (${view.suspects} из ${view.total})`;
  }
  return `${base} · подозреваемых ${view.suspects} из ${view.total}`;
}

function stepText(view: BisectView): string {
  const rest = view.off.length > 0 ? " (кроме уже найденных)" : "";
  if (view.phase.kind === "categories") {
    switch (view.check) {
      case "full":
        return view.benchmark ? `Замер со всеми категориями${rest}.` : `Включены все категории${rest}. Баг ещё есть?`;
      case "control":
        return "Контроль: все подозреваемые категории выключены. Если баг остался, дело не в них.";
      case "verify":
        return `Проверка: включена только найденная категория: ${list(view.kept)}.`;
      default:
        return `Включено ${view.enabledCategories.length} из ${view.suspects} категорий (${view.enabled.length} модов)${view.kept.length > 0 ? `, и найденные: ${list(view.kept)}` : ""}.`;
    }
  }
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

export function BisectPanel({ view, autoBenchmark, locked, lockReason, busy, onAnswer, onBack, onFinish, onNextRound, onMeasure }: Props) {
  const [manualFps, setManualFps] = useState("");
  const parsedFps = Number(manualFps.replace(",", "."));
  const validFps = Number.isFinite(parsedFps) && parsedFps > 0;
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
              <div className="font-medium text-fg">{stepHeader(view)}</div>
              <div className="text-muted">
                {stepText(view)}{" "}
                {view.benchmark
                  ? view.detectedFps !== null
                    ? locked
                      ? `Бенчмарк завершён (${fps(view.detectedFps)} FPS). Закройте игру, и результат запишется сам.`
                      : `Найден результат бенчмарка: ${fps(view.detectedFps)} FPS.`
                    : autoBenchmark
                      ? "Запустите игру кнопкой «Играть» и проведите бенчмарк в настройках игры — результат подхватится сам после закрытия игры, либо введите FPS вручную."
                      : "Запустите игру кнопкой «Играть», проверьте FPS, закройте игру и введите значение ниже."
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
        {busy && <Loader2 size={14} className="animate-spin text-muted" />}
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
          <form
            className="flex flex-wrap items-center gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              if (off || !validFps) return;
              onMeasure(parsedFps);
              setManualFps("");
            }}
          >
            {view.detectedFps !== null && !locked && (
              <Button type="button" variant="primary" size="sm" disabled={off} title={title} onClick={() => onMeasure(null)}>
                <Check size={14} />
                {`Записать ${fps(view.detectedFps)} FPS`}
              </Button>
            )}
            <input
              type="text"
              inputMode="decimal"
              value={manualFps}
              onChange={(e) => setManualFps(e.target.value)}
              placeholder="FPS вручную"
              aria-label="FPS вручную"
              disabled={off}
              className="h-8 w-32 rounded-control border border-input bg-surface px-2.5 font-mono text-[12px] tabular-nums outline-none placeholder:text-faint focus:border-accent/64 disabled:opacity-50"
            />
            <Button type="submit" variant={view.detectedFps !== null ? "secondary" : "primary"} size="sm" disabled={off || !validFps} title={title}>
              <Check size={14} />
              Записать FPS
            </Button>
          </form>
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
  onStart: (benchmark: boolean, byCategory: boolean, keep: string[]) => void;
  onClose: () => void;
}) {
  const [benchmark, setBenchmark] = useState(false);
  const [byCategory, setByCategory] = useState(false);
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
        <div className="flex flex-wrap items-center gap-2">
          <div role="group" aria-label="Что ищем" className={segmentedGroupClassName}>
            <Chip active={!benchmark} onClick={() => setBenchmark(false)}>
              Вылет или баг
            </Chip>
            <Chip active={benchmark} onClick={() => setBenchmark(true)}>
              Низкий FPS
            </Chip>
          </div>
          {status.categoryCount >= 2 && (
            <div role="group" aria-label="Способ поиска" className={segmentedGroupClassName}>
              <Chip active={!byCategory} onClick={() => setByCategory(false)}>
                По модам
              </Chip>
              <Chip active={byCategory} onClick={() => setByCategory(true)}>
                По категориям
              </Chip>
            </div>
          )}
        </div>
        {benchmark ? (
          <p>
            {status.benchmark
              ? "Вы сами запускаете игру кнопкой «Играть» и запускаете встроенный бенчмарк в настройках игры — лаунчер сам подхватит результат после закрытия игры. Также можно ввести FPS вручную."
              : "Вы сами запускаете игру кнопкой «Играть», замеряете FPS в одной и той же сцене, закрываете игру и вводите значение."}{" "}
            Сначала два замера, со всеми модами и без них: если разница меньше 5%, дело не в модах. Если FPS съедают сразу
            несколько модов, найдётся самый маленький набор, который отнимает больше половины.
          </p>
        ) : (
          <p>
            Игра вылетает без ошибок в логах или что-то сломалось в игре? Первый шаг выключает всех подозреваемых: если баг
            остался, дело не в модах. Дальше каждый шаг делит подозреваемых пополам, вы запускаете игру и отвечаете. В конце
            найденный мод проверяется отдельно, а если баг дают два мода вместе, найдутся оба. Среди 200 модов хватает 10
            шагов.
          </p>
        )}
        {byCategory && (
          <p>
            Сначала поиск выключает моды целыми категориями (сепараторами), а когда найдёт проблемную категорию — сузит
            поиск до конкретного мода внутри неё.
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
          <Button variant="primary" disabled={locked || busy} title={locked ? lockReason : undefined} onClick={() => onStart(benchmark, byCategory, [...keep])}>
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
  const { run } = useApp();
  const [status, setStatus] = useState<BisectStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const view = status?.session ?? null;
  const setView = (session: BisectView | null) => setStatus((s) => (s ? { ...s, session } : s));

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
    if (!view?.benchmark || view.outcome) return;
    if (view.detectedFps !== null && !locked && !busy) {
      void act(async () => setView(await api.bisectMeasure(null)));
      return;
    }
    if (!status?.benchmark) return;
    const timer = setInterval(() => void refresh(), 3000);
    return () => clearInterval(timer);
  }, [view?.benchmark, view?.outcome, view?.detectedFps, locked, busy, status?.benchmark]);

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
          autoBenchmark={!!status?.benchmark}
          locked={locked}
          lockReason={lockReason}
          busy={busy}
          onAnswer={(verdict) => act(async () => setView(await api.bisectAnswer(verdict)))}
          onBack={() => act(async () => setView(await api.bisectBack()))}
          onNextRound={() => act(async () => setView(await api.bisectNextRound()))}
          onMeasure={(value) => act(async () => setView(await api.bisectMeasure(value)))}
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
          onStart={(benchmark, byCategory, keep) =>
            act(async () => {
              setView(await api.bisectStart(benchmark, byCategory, keep));
              onStartClose();
            })
          }
        />
      )}
    </>
  );
}
