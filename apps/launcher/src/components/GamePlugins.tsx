import { Copy, FolderOpen, Plus, RotateCw, Trash2, TriangleAlert } from "lucide-react";
import { useState } from "react";
import { api } from "../api";
import { gamePluginPrompt } from "../game-plugin-prompt";
import { useApp } from "../store";
import { Button } from "./Button";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "./Collapsible";
import { GameCover } from "./GamePicker";

const folderName = (dir: string) => dir.split(/[\\/]/).pop() ?? dir;

/** Built-in games and the ones from `plugins/`: a plugin is installed from its folder and loads on the next start. */
export function GamePlugins() {
  const { games, settings, progress, run, refreshGames, selectGame, removeGame } = useApp();
  const [changes, setChanges] = useState<string[]>([]);
  const [removed, setRemoved] = useState<string[]>([]);
  const [confirm, setConfirm] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [copyStatus, setCopyStatus] = useState("");
  if (!games) return null;

  const copyPrompt = async () => {
    try {
      await navigator.clipboard.writeText(gamePluginPrompt);
      setCopyStatus("Промпт скопирован");
    } catch {
      setCopyStatus("Не удалось скопировать. Раскройте промпт и скопируйте его вручную.");
    }
  };

  const act = async (action: () => Promise<string>) => {
    setBusy(true);
    await run(async () => {
      const change = await action();
      setChanges((c) => [...c, change]);
      await refreshGames();
    });
    setBusy(false);
  };
  const install = async () => {
    const dir = await api.pickFolder();
    if (dir) await act(async () => `Добавлена ${await api.pluginInstall(dir)}`);
  };
  const remove = (dir: string, label: string) =>
    act(async () => {
      await api.pluginRemove(dir);
      setRemoved((r) => [...r, dir]);
      setConfirm(null);
      return `Удалена ${label}`;
    });

  const rows = [
    ...games.games.map((g) => ({ key: g.id, dir: g.plugin, label: g.name, game: g, error: null as string | null })),
    ...games.errors.map((e) => ({ key: e.dir, dir: e.dir, label: `plugins/${folderName(e.dir)}`, game: null, error: e.message })),
  ].filter((r) => !r.dir || !removed.includes(r.dir));
  const added = settings?.games ?? [];

  return (
    <section className="space-y-3">
      <div>
        <h3 className="text-sm font-semibold">Доступные игры</h3>
        <p className="mt-0.5 text-[13px] text-muted">
          Добавленные игры показываются в боковой панели. Убранная игра пропадает только из списка: её Mod Organizer 2 и
          моды остаются на диске и вернутся, если добавить игру снова. Новые игры подключаются плагинами: папка с
          game.toml, которую MO2 знает по своему плагину игры; плагин загружается при следующем запуске лаунчера.
        </p>
      </div>
      {changes.length > 0 && (
        <div className="panel flex items-center gap-3 px-4 py-3">
          <div className="min-w-0 flex-1 text-[13px]">
            <div>{changes.join(" · ")}</div>
            <div className="text-muted">Изменения вступят в силу после перезапуска лаунчера.</div>
          </div>
          <Button variant="primary" disabled={!!progress} onClick={() => void run(api.restart)}>
            <RotateCw size={15} />
            Перезапустить
          </Button>
        </div>
      )}
      <div className="panel divide-y divide-line/60">
        {rows.map((r) => (
          <div key={r.key} className="flex items-center gap-3 px-4 py-2.5">
            {r.game ? (
              <GameCover game={r.game} className="h-10 w-7.5 text-[11px]" />
            ) : (
              <span className="flex h-10 w-7.5 shrink-0 items-center justify-center rounded-md border border-line bg-raised">
                <TriangleAlert size={14} className="text-bad" />
              </span>
            )}
            <div className="min-w-0 flex-1">
              <div className="truncate text-[13px] font-medium">{r.label}</div>
              <div className={`truncate text-[12px] ${r.error ? "text-bad" : "text-faint"}`} title={r.dir ?? undefined}>
                {r.error ?? (r.dir ? `Плагин · plugins/${folderName(r.dir)}` : "Встроенная")}
              </div>
            </div>
            {r.game && !added.includes(r.game.id) && (
              <Button variant="primary" disabled={busy || !!progress} onClick={() => void selectGame(r.game!.id)}>
                <Plus size={15} />
                Добавить
              </Button>
            )}
            {r.game && added.includes(r.game.id) && r.game.id !== settings?.activeGame && (
              <Button disabled={busy || !!progress} onClick={() => void selectGame(r.game!.id)}>
                Открыть
              </Button>
            )}
            {r.game && added.includes(r.game.id) && (
              <Button
                disabled={busy || !!progress || added.length < 2}
                title={added.length < 2 ? "Это единственная игра: сначала добавьте другую" : undefined}
                onClick={() => void removeGame(r.game!.id)}
              >
                Убрать
              </Button>
            )}
            {r.dir &&
              (confirm === r.dir ? (
                <>
                  <Button disabled={busy} onClick={() => setConfirm(null)}>
                    Отмена
                  </Button>
                  <Button variant="danger" disabled={busy} onClick={() => void remove(r.dir!, r.label)}>
                    Удалить
                  </Button>
                </>
              ) : (
                <Button
                  disabled={busy || r.game?.id === settings?.activeGame}
                  title={r.game?.id === settings?.activeGame ? "Сначала выберите другую игру" : undefined}
                  onClick={() => setConfirm(r.dir)}
                >
                  <Trash2 size={15} />
                </Button>
              ))}
          </div>
        ))}
      </div>
      <div className="flex gap-2">
        <Button disabled={busy} onClick={() => void install()}>
          <Plus size={15} />
          Добавить плагин…
        </Button>
        <Button onClick={() => void run(() => api.openFolder("plugins"))}>
          <FolderOpen size={15} />
          Папка плагинов
        </Button>
      </div>
      <div className="panel space-y-3 px-4 py-4">
        <div>
          <h3 className="text-sm font-semibold">Создать плагин с помощью ИИ</h3>
          <p className="mt-0.5 text-[13px] text-muted">
            Вставьте промпт в чат с ИИ и назовите свою игру. ИИ проверит поддержку в Mod Organizer 2 и подготовит
            файлы плагина, которые можно добавить здесь.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <Button onClick={() => void copyPrompt()}>
            <Copy size={15} />
            Скопировать промпт
          </Button>
          <span role="status" className="text-[13px] text-muted">{copyStatus}</span>
        </div>
        <Collapsible>
          <CollapsibleTrigger className="text-[13px] text-muted hover:text-fg">Показать промпт</CollapsibleTrigger>
          <CollapsiblePanel>
            <pre className="mt-2 max-h-64 overflow-y-auto rounded-control bg-raised p-3 font-sans text-[13px] whitespace-pre-wrap [overflow-wrap:anywhere] select-text">
              {gamePluginPrompt}
            </pre>
          </CollapsiblePanel>
        </Collapsible>
      </div>
    </section>
  );
}
