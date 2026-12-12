import { Bug, BugOff, Loader2, SearchCheck, Undo2, X } from "lucide-react";
import { useEffect, useState } from "react";
import { api, type BisectView } from "../api";
import { plural } from "../format";
import { useApp } from "../store";
import { Button } from "./Button";
import { Dialog, DialogClose } from "./Dialog";

type Props = {
  view: BisectView;
  locked: boolean;
  lockReason: string;
  busy: boolean;
  onAnswer: (bug: boolean) => void;
  onBack: () => void;
  onFinish: (disableCulprit: boolean) => void;
};

export function BisectPanel({ view, locked, lockReason, busy, onAnswer, onBack, onFinish }: Props) {
  const off = locked || busy;
  const title = locked ? lockReason : undefined;
  return (
    <div role="region" aria-label="Поиск сломанного мода" className="mt-3 rounded-xl border border-accent/32 bg-accent/8 px-4 py-3 text-[13px]">
      <div className="flex items-center gap-3">
        <SearchCheck size={16} className="shrink-0 text-accent" />
        {view.culprit ? (
          <div className="min-w-0 flex-1">
            <div className="font-medium text-fg">
              Нашли: <span className="text-accent">{view.culprit}</span>
            </div>
            <div className="text-muted">Выключите его, а остальной список вернётся как был до поиска.</div>
          </div>
        ) : (
          <div className="min-w-0 flex-1">
            <div className="font-medium text-fg">
              {`Шаг ${view.step}, ещё ${view.stepsLeft} ${plural(view.stepsLeft, "шаг", "шага", "шагов")} · подозреваемых ${view.suspects} из ${view.total}`}
            </div>
            <div className="text-muted">
              {`Включена половина подозреваемых (${view.enabled.length}). Запустите игру кнопкой «Играть», проверьте баг, закройте игру и ответьте.`}
            </div>
          </div>
        )}
        {busy && <Loader2 size={14} className="animate-spin text-muted" />}
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-2">
        {view.culprit ? (
          <Button variant="primary" size="sm" disabled={off} title={title} onClick={() => onFinish(true)}>
            <BugOff size={14} />
            Выключить его и вернуть список
          </Button>
        ) : (
          <>
            <Button variant="primary" size="sm" disabled={off} title={title} onClick={() => onAnswer(true)}>
              <Bug size={14} />
              Баг остался
            </Button>
            <Button size="sm" disabled={off} title={title} onClick={() => onAnswer(false)}>
              <BugOff size={14} />
              Баг пропал
            </Button>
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
          Прервать и вернуть список
        </Button>
      </div>
    </div>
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
  const [view, setView] = useState<BisectView | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api.bisectStatus().then(setView, () => setView(null));
  }, []);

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

  const start = () =>
    act(async () => {
      setView(await api.bisectStart());
      onStartClose();
    });

  const finish = (disableCulprit: boolean) =>
    act(async () => {
      const off = await api.bisectFinish(disableCulprit);
      setView(null);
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
          onAnswer={(bug) => act(async () => setView(await api.bisectAnswer(bug)))}
          onBack={() => act(async () => setView(await api.bisectBack()))}
          onFinish={finish}
        />
      )}
      {starting && (
        <Dialog onClose={onStartClose} className="max-w-lg">
          <div className="flex h-14 shrink-0 items-center gap-3 border-b border-line px-5">
            <SearchCheck size={16} className="text-muted" />
            <div className="min-w-0 flex-1 truncate text-sm font-semibold">Найти сломанный мод</div>
            <DialogClose onClick={onStartClose} />
          </div>
          <div className="space-y-3 px-5 py-4 text-[13px] text-muted">
            <p>
              Игра вылетает без ошибок в логах или что-то сломалось в игре? Лаунчер найдёт мод, который в этом виноват:
              на каждом шаге он выключает половину включённых модов, вы запускаете игру и говорите, остался ли баг.
              Среди 200 модов хватает 8 шагов.
            </p>
            <p>
              Моды ядра сборки и то, что им нужно, не выключаются. Текущий список сохранится и вернётся в конце, его можно
              вернуть и из истории списка.
            </p>
            <div className="flex justify-end gap-2 pt-1">
              <Button onClick={onStartClose}>Отмена</Button>
              <Button variant="primary" disabled={locked || busy} title={locked ? lockReason : undefined} onClick={start}>
                {busy ? <Loader2 size={14} className="animate-spin" /> : <SearchCheck size={14} />}
                Начать поиск
              </Button>
            </div>
          </div>
        </Dialog>
      )}
    </>
  );
}
