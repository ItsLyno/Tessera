import { FolderSearch, Lock, TriangleAlert } from "lucide-react";
import { useState } from "react";
import type { GameMismatch } from "../api";
import { useApp } from "../store";
import { Alert, InlineButton } from "./Alert";
import { Button } from "./Button";
import { UpdateProgress } from "./UpdateProgress";

/** What stands between the player and a working game, on the page itself: a healthy setup shows nothing.
 *  Everything that can wait (updates, the last run's errors) is in the header's `Inbox`. */
export function Notices() {
  const { status, progress, openSettings, games, settings } = useApp();
  const gameName = games?.games.find((g) => g.id === settings?.activeGame)?.name ?? "игры";
  return (
    <div className="space-y-2 empty:hidden [&:not(:empty)]:mt-4">
      {progress && <UpdateProgress progress={progress} />}
      {status?.gameRunning && (
        <Alert variant="default" icon={Lock} title="Игра запущена — список модов только для чтения" />
      )}
      {status && !status.gameFound && (
        <Alert
          variant="error"
          icon={FolderSearch}
          title="Игра не найдена"
          action={
            <Button size="sm" onClick={() => openSettings("game")}>
              Указать в настройках
            </Button>
          }
        >
          {`Без папки ${gameName} игру не запустить`}
        </Alert>
      )}
      {status?.gameMismatch && <GameMismatchAlert m={status.gameMismatch} />}
    </div>
  );
}

/** The game is another patch than the build: frameworks (RED4ext, CET, redscript) are made for one patch, so
 *  after a game update the build often breaks until its own update. Playing stays allowed: the player decides. */
function GameMismatchAlert({ m }: { m: GameMismatch }) {
  const [open, setOpen] = useState(false);
  const yours = m.found ? `патч ${m.found}` : "другая версия";
  const text =
    m.newer === false
      ? `Сборка сделана для патча ${m.expected}, а у вас ${yours}: обновите игру`
      : m.newer
        ? `У вас ${yours}, а сборка сделана для патча ${m.expected}`
        : `Сборка сделана для патча ${m.expected}, а у вас ${yours}`;
  return (
    <Alert
      variant="warning"
      icon={TriangleAlert}
      title={m.newer === false ? "Игра старее сборки" : m.newer ? "Игра обновилась" : "Другая версия игры"}
    >
      <p>{text}</p>
      {open &&
        (m.newer === false ? (
          <p>Обновите Cyberpunk 2077 в Steam, GOG или Epic: моды сборки рассчитаны на более новый патч.</p>
        ) : (
          <>
            <p>
              RED4ext, Cyber Engine Tweaks, redscript и моды на них работают с одним патчем игры. После обновления
              игры они часто не запускаются, пока не выйдут их новые версии и обновление сборки.
            </p>
            <p>
              Играть можно, но если игра падает или моды не работают — дождитесь обновления сборки. Чтобы игра не
              обновлялась без спроса: в Steam — свойства игры → Обновления → «Обновлять игру только при её
              запуске», в GOG Galaxy и Epic — отключите автообновление игры.
            </p>
          </>
        ))}
      <InlineButton className="-mt-1.5" onClick={() => setOpen(!open)} aria-expanded={open}>
        {open ? "Свернуть" : "Подробнее"}
      </InlineButton>
    </Alert>
  );
}
