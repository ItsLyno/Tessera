import { Popover } from "@base-ui/react/popover";
import { Loader2, ScrollText, Square } from "lucide-react";
import { useEffect, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import { api, type GameInfo, type InstanceProfiles, type Status } from "../api";
import { useApp } from "../store";
import { Badge } from "./Badge";
import { Button } from "./Button";
import { GameCover } from "./GamePicker";
import { LogViewer } from "./LogViewer";

export type KillPhase = "idle" | "confirm" | "stopping";
export type KillEvent = "request" | "cancel" | "confirm" | "reset";

const STOP_FALLBACK_MS = 10_000;

export function formatElapsed(startedSecs: number, nowMs: number): string {
  const s = Math.max(0, Math.floor(nowMs / 1000) - startedSecs);
  const h = Math.floor(s / 3600);
  const m = String(Math.floor((s % 3600) / 60)).padStart(2, "0");
  const sec = String(s % 60).padStart(2, "0");
  return h > 0 ? `${h}:${m}:${sec}` : `${m}:${sec}`;
}

export function sessionRows(status: Pick<Status, "gamePatch" | "installedVersion" | "modsEnabled" | "modsTotal">): [string, string][] {
  const rows: [string, string][] = [];
  if (status.gamePatch) rows.push(["Патч игры", status.gamePatch]);
  if (status.installedVersion) rows.push(["Сборка", status.installedVersion]);
  rows.push(["Модов включено", `${status.modsEnabled} из ${status.modsTotal}`]);
  return rows;
}

export function activeProfileLabel(profileTree: InstanceProfiles[]): string | null {
  const current = profileTree.find((i) => i.active);
  if (!current) return null;
  if (current.kind === "build") return current.name;
  return current.profiles.find((p) => p.active)?.name ?? current.name;
}

export function nextKillPhase(phase: KillPhase, event: KillEvent): KillPhase {
  if (event === "reset") return "idle";
  if (phase === "stopping") return "stopping";
  if (phase === "idle" && event === "request") return "confirm";
  if (phase === "confirm" && event === "cancel") return "idle";
  if (phase === "confirm" && event === "confirm") return "stopping";
  return phase;
}

export function GameRunningPanel(props: {
  game: Pick<GameInfo, "name" | "cover"> | null;
  profileLabel: string | null;
  status: Pick<Status, "gamePatch" | "installedVersion" | "modsEnabled" | "modsTotal" | "coopActive">;
  elapsed: string | null;
  killPhase: KillPhase;
  onOpenLogs: () => void;
  onRequestKill: () => void;
  onCancelKill: () => void;
  onConfirmKill: () => void;
}) {
  const rows = sessionRows(props.status);
  return (
    <div>
      <div className="flex items-center gap-3">
        {props.game && <GameCover game={props.game} className="h-10 w-7.5 text-[11px]" />}
        <div className="min-w-0 flex-1">
          <div className="truncate text-sm font-semibold text-fg">{props.game?.name ?? "Игра запущена"}</div>
          {(props.profileLabel || props.status.coopActive) && (
            <div className="mt-0.5 flex items-center gap-1.5">
              {props.profileLabel && <span className="truncate text-xs text-muted">{props.profileLabel}</span>}
              {props.status.coopActive && <Badge variant="info" size="sm">Coop</Badge>}
            </div>
          )}
        </div>
        {props.elapsed && (
          <time className="shrink-0 font-mono text-xs text-ok tabular-nums">{props.elapsed}</time>
        )}
      </div>
      <dl className="mt-3 grid grid-cols-[1fr_auto] gap-x-4 gap-y-1 text-[13px]">
        {rows.map(([k, v]) => (
          <div key={k} className="contents">
            <dt className="text-muted">{k}</dt>
            <dd className="font-mono text-fg tabular-nums">{v}</dd>
          </div>
        ))}
      </dl>
      <p className="mt-3 border-t border-line pt-3 text-xs text-muted">
        Список модов заблокирован, пока открыта игра. Загрузки с Nexus установятся после выхода.
      </p>
      {props.killPhase === "confirm" ? (
        <div
          role="alertdialog"
          aria-label="Принудительно завершить игру"
          className="mt-3 rounded-lg border border-bad/32 bg-bad/10 p-3"
        >
          <p className="text-xs text-fg">
            Процесс закроется принудительно — несохранённый прогресс пропадёт. Используйте, только если игра зависла.
          </p>
          <div className="mt-2.5 flex justify-end gap-2">
            <Button variant="secondary" size="sm" autoFocus onClick={props.onCancelKill}>
              Отмена
            </Button>
            <Button variant="danger" size="sm" onClick={props.onConfirmKill}>
              Завершить процесс
            </Button>
          </div>
        </div>
      ) : (
        <div className="mt-3 flex items-center justify-between gap-2">
          <Button variant="secondary" size="sm" onClick={props.onOpenLogs}>
            <ScrollText size={14} />
            Логи
          </Button>
          {props.killPhase === "stopping" ? (
            <Button variant="danger" size="sm" disabled>
              <Loader2 size={14} className="animate-spin" />
              Завершение…
            </Button>
          ) : (
            <Button
              variant="ghost"
              size="sm"
              className="text-bad hover:bg-bad/10 hover:text-bad"
              onClick={props.onRequestKill}
            >
              <Square size={12} fill="currentColor" />
              Завершить игру
            </Button>
          )}
        </div>
      )}
    </div>
  );
}

export function GameRunning() {
  const { status, settings, games, profileTree, run } = useApp(
    useShallow((s) => ({
      status: s.status,
      settings: s.settings,
      games: s.games,
      profileTree: s.profileTree,
      run: s.run,
    })),
  );
  const [open, setOpen] = useState(false);
  const [killPhase, setKillPhase] = useState<KillPhase>("idle");
  const [logsOpen, setLogsOpen] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const running = !!status?.gameRunning;
  const started = status?.gameStarted ?? null;

  useEffect(() => {
    if (!running) {
      setOpen(false);
      setKillPhase("idle");
      setLogsOpen(false);
    }
  }, [running]);

  useEffect(() => {
    if (!running || started === null) return;
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [running, started]);

  useEffect(() => {
    if (killPhase !== "stopping") return;
    const t = setTimeout(() => setKillPhase("idle"), STOP_FALLBACK_MS);
    return () => clearTimeout(t);
  }, [killPhase]);

  if (!status || !running) return null;

  const activeGame = games?.games.find((g) => g.id === settings?.activeGame) ?? null;
  const profileLabel = activeProfileLabel(profileTree);
  const elapsed = started !== null ? formatElapsed(started, now) : null;

  const confirmKill = async () => {
    setKillPhase((p) => nextKillPhase(p, "confirm"));
    await run(api.stopGame);
  };

  return (
    <>
      <span role="status" className="sr-only">
        Игра запущена
      </span>
      <Popover.Root
        open={open}
        onOpenChange={(nextOpen, details) => {
          if (!nextOpen && killPhase === "confirm" && details.reason === "escape-key") {
            details.cancel();
            setKillPhase((p) => nextKillPhase(p, "cancel"));
            return;
          }
          setOpen(nextOpen);
          if (!nextOpen && killPhase === "confirm") {
            setKillPhase((p) => nextKillPhase(p, "cancel"));
          }
        }}
      >
        <Popover.Trigger className="ml-1 inline-flex h-7 shrink-0 cursor-pointer items-center gap-2 rounded-control border border-ok/30 bg-ok/12 px-2.5 text-sm font-medium text-fg outline-none transition-colors duration-150 hover:bg-ok/18 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent focus-visible:ring-offset-1 focus-visible:ring-offset-bg active:scale-[0.97]">
          <span aria-hidden className="size-2 shrink-0 rounded-full bg-ok" />
          <span>В игре</span>
          {elapsed && <time className="font-mono text-xs text-muted tabular-nums">{elapsed}</time>}
        </Popover.Trigger>
        <Popover.Portal>
          <Popover.Positioner align="end" sideOffset={8} className="z-50 outline-none">
            <Popover.Popup
              aria-label="Запущенная игра"
              className="popover w-88 origin-top-right p-4 shadow-2xl outline-none transition-[scale,opacity] duration-150 data-starting-style:scale-98 data-starting-style:opacity-0 data-ending-style:scale-98 data-ending-style:opacity-0 motion-reduce:transition-none"
            >
              <GameRunningPanel
                game={activeGame}
                profileLabel={profileLabel}
                status={status}
                elapsed={elapsed}
                killPhase={killPhase}
                onOpenLogs={() => {
                  setOpen(false);
                  setLogsOpen(true);
                }}
                onRequestKill={() => setKillPhase((p) => nextKillPhase(p, "request"))}
                onCancelKill={() => setKillPhase((p) => nextKillPhase(p, "cancel"))}
                onConfirmKill={() => void confirmKill()}
              />
            </Popover.Popup>
          </Popover.Positioner>
        </Popover.Portal>
      </Popover.Root>
      {logsOpen && <LogViewer onClose={() => setLogsOpen(false)} />}
    </>
  );
}
