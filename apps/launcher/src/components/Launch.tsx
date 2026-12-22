import { ChevronDown, Download, FolderCog, FolderSearch, Loader2, Play, Users, Wrench } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { api, type Executable } from "../api";
import { activeInstance, primaryAction, useApp, type PrimaryAction, type Progress } from "../store";
import { Button } from "./Button";
import { GameRunning } from "./GameRunning";

const WIDE_LABEL = "max-[1439px]:sr-only";

/** The launcher's one job, reachable from every page: start the game (or get it ready), MO2 and its tools. */
export function Launch() {
  const { status, build, progress, settings, run, setPage, openSettings, startUpdate, switchInstance } = useApp();
  const [launching, setLaunching] = useState(false);
  const action = primaryAction(status, build, !!progress, settings);
  const toolsOff = !status?.mo2Installed || !!progress;
  const coop = !!activeInstance(settings)?.modpack && !!status?.coopAvailable;

  const onPrimary = async () => {
    switch (action) {
      case "play":
        setLaunching(true);
        useApp.setState({ launchedAt: Date.now(), runReport: null });
        await run(api.launchGame);
        // MO2 deploys REDmod before the game window appears; keep the button busy meanwhile.
        setTimeout(() => setLaunching(false), 5000);
        return;
      case "install":
        setPage("mods");
        return startUpdate();
      case "game":
        return openSettings("game");
    }
  };

  return (
    <div className="flex items-center gap-1">
      <ToolsMenu disabled={toolsOff} />
      <Button variant="ghost" size="sm" disabled={toolsOff} onClick={() => run(api.openMo2)} title="Открыть Mod Organizer 2">
        <FolderCog size={16} />
        <span className={WIDE_LABEL}>MO2</span>
      </Button>
      {coop && (
        <Button
          variant="ghost"
          size="sm"
          aria-pressed={status.coopActive}
          disabled={!!progress || status.gameRunning || status.mo2Running}
          className={status.coopActive ? "text-accent" : ""}
          title={status.coopActive ? "Coop: только моды автора, как у всех игроков. Нажмите, чтобы вернуть свой список" : "Coop: играть только с модами автора, как у всех игроков"}
          onClick={() =>
            void (async () => {
              let needsInstall = false;
              const ok = await switchInstance(async () => {
                needsInstall = await api.setCoop(!status.coopActive);
              });
              if (ok && needsInstall) {
                setPage("mods");
                await startUpdate();
              }
            })()
          }
        >
          <Users size={16} />
          <span className={WIDE_LABEL}>Coop</span>
        </Button>
      )}
      {launching ? (
        <Button variant="primary" size="sm" className="ml-1 min-w-28" disabled>
          <Loader2 size={16} className="animate-spin" />
          Запуск…
        </Button>
      ) : action === "running" ? (
        <GameRunning />
      ) : (
        <Button
          variant="primary"
          size="sm"
          className="ml-1 min-w-28"
          disabled={!["play", "install", "game"].includes(action)}
          onClick={onPrimary}
        >
          {primaryLabel(action, progress)}
        </Button>
      )}
    </div>
  );
}

/** MO2's other executables (REDmod, WolvenKit, what the player added in MO2), started inside its virtual file system. */
function ToolsMenu({ disabled }: { disabled: boolean }) {
  const { run, settings } = useApp();
  const [tools, setTools] = useState<Executable[]>([]);
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    api.executables().then(setTools, () => setTools([]));
  }, [settings?.instanceDir]);
  useEffect(() => {
    if (!open) return;
    const outside = (e: Event) => !ref.current?.contains(e.target as Node) && setOpen(false);
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    window.addEventListener("mousedown", outside);
    window.addEventListener("keydown", esc);
    return () => {
      window.removeEventListener("mousedown", outside);
      window.removeEventListener("keydown", esc);
    };
  }, [open]);
  if (tools.length === 0) return null;
  return (
    <div ref={ref} className="relative">
      <Button variant="ghost" size="sm" disabled={disabled} title="Программы: запустить через Mod Organizer 2" onClick={() => setOpen(!open)} aria-haspopup="menu" aria-expanded={open} className={open ? "bg-white/4 text-fg" : ""}>
        <Wrench size={16} />
        <span className={WIDE_LABEL}>Программы</span>
        <ChevronDown size={14} className={`text-faint transition-transform ${open ? "rotate-180" : ""}`} />
      </Button>
      {open && (
        <div role="menu" className="popover absolute top-full right-0 z-50 mt-2 w-72 p-1 shadow-lg">
          {tools.map((t) => (
            <button
              key={t.title}
              role="menuitem"
              title={t.binary}
              onClick={() => {
                setOpen(false);
                void run(() => api.launchExecutable(t.title));
              }}
              className="flex h-8 w-full items-center gap-2.5 rounded-md px-2.5 text-left text-[13px] text-fg outline-none hover:bg-raised focus:bg-raised"
            >
              <Play size={13} className="shrink-0 opacity-70" />
              <span className="truncate">{t.title}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function primaryLabel(action: Exclude<PrimaryAction, "running">, progress: Progress | null): ReactNode {
  switch (action) {
    case "loading":
      return <Loader2 size={16} className="animate-spin" />;
    case "updating": {
      const b = progress?.bytes;
      return <><Loader2 size={16} className="animate-spin" />{b && b.total > 0 ? `${Math.floor((b.done / b.total) * 100)}%` : "Обновление…"}</>;
    }
    case "game":
      return <><FolderSearch size={16} />Указать игру</>;
    case "install":
      return <><Download size={16} />Установить сборку</>;
    case "setup":
    case "play":
      return <><Play size={16} fill="currentColor" />Играть</>;
  }
}
