import { isTauri } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { Download, Minus, Package, Square, X } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { useShallow } from "zustand/react/shallow";
import { downloadLabel, plural } from "../format";
import { activeInstance, isRepairOnly, useApp } from "../store";
import { Changelog, upcoming } from "./Changelog";
import { Button } from "./Button";
import { Inbox } from "./Inbox";
import { Launch } from "./Launch";
import { slotRef } from "./Slot";

export function Topbar() {
  return (
    <header data-tauri-drag-region className="relative z-30 flex h-12 shrink-0 items-center gap-2 px-6">
      <div
        ref={slotRef("title")}
        data-tauri-drag-region
        className="flex h-9 min-w-0 shrink items-center gap-3 rounded-lg border border-line bg-surface/95 px-3.5 empty:hidden"
      />
      <div ref={slotRef("toolbar")} data-tauri-drag-region className="flex min-w-0 shrink items-center gap-2 empty:hidden" />
      <div data-tauri-drag-region className="h-full flex-1" />
      <div className="relative flex h-9 shrink-0 items-center gap-1 rounded-lg border border-line bg-surface/95 px-1">
        <Inbox />
        <BuildUpdate />
        <Launch />
      </div>
      <WindowControls />
    </header>
  );
}

export function WindowControls() {
  const win = isTauri() ? getCurrentWindow() : null;
  return (
    <div className="flex h-9 shrink-0 items-center gap-0.5 rounded-lg border border-line bg-surface/95 px-1">
      <WinButton label="Свернуть" onClick={() => win?.minimize()}>
        <Minus size={16} strokeWidth={1.5} />
      </WinButton>
      <WinButton label="Развернуть" onClick={() => win?.toggleMaximize()}>
        <Square size={12} strokeWidth={1.5} />
      </WinButton>
      <WinButton label="Закрыть" danger onClick={() => win?.close()}>
        <X size={16} strokeWidth={1.5} />
      </WinButton>
    </div>
  );
}

function WinButton(props: { label: string; danger?: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button
      aria-label={props.label}
      title={props.label}
      onClick={props.onClick}
      className={`flex size-7 items-center justify-center rounded-md text-muted transition-colors ${
        props.danger ? "hover:bg-[#c42b1c] hover:text-white" : "hover:bg-white/6 hover:text-fg"
      }`}
    >
      {props.children}
    </button>
  );
}

function BuildUpdate() {
  const { setPage, startUpdate, settings, build: b, status, progress } = useApp(
    useShallow((s) => ({
      setPage: s.setPage,
      startUpdate: s.startUpdate,
      settings: s.settings,
      build: s.build,
      status: s.status,
      progress: s.progress,
    })),
  );
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: PointerEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    window.addEventListener("pointerdown", close);
    window.addEventListener("keydown", esc);
    return () => {
      window.removeEventListener("pointerdown", close);
      window.removeEventListener("keydown", esc);
    };
  }, [open]);
  if (!activeInstance(settings)?.modpack || !b?.online || b.upToDate || settings?.authorMode || progress) return null;
  const changes = upcoming(b.changelog, b.installedVersion);
  const action = isRepairOnly(b) ? "Восстановить" : b.installedVersion ? "Обновить" : "Установить";
  const label = isRepairOnly(b) ? "Восстановить сборку" : b.installedVersion ? `Сборка ${b.latestVersion}` : "Установить сборку";

  return (
    <div ref={ref}>
      <Button
        variant="ghost"
        size="sm"
        title={label}
        aria-label={label}
        onClick={() => setOpen(!open)}
        aria-expanded={open}
        className="text-accent"
      >
        <Package size={16} />
        <span className="max-xl:hidden">{action}</span>
      </Button>
      {open && (
        <div className="popover absolute top-full right-0 z-50 mt-2 flex max-h-[60vh] w-[420px] flex-col overflow-hidden text-[13px] shadow-2xl">
          <div className="flex items-center gap-3 border-b border-line px-4 py-3">
            <div className="min-w-0 flex-1">
              <div className="font-medium">{label}</div>
              <div className="text-xs text-muted">
                {b.changes} {plural(b.changes, "изменение", "изменения", "изменений")} · {downloadLabel(b)}
              </div>
            </div>
            <Button
              className="h-8 text-[13px]"
              disabled={!!status?.updating}
              onClick={() => {
                setOpen(false);
                setPage("mods");
                void startUpdate();
              }}
            >
              <Download size={14} />
              {action}
            </Button>
          </div>
          {changes.length > 0 && (
            <div className="min-h-0 overflow-y-auto px-4 py-3">
              <Changelog entries={changes} installed={b.installedVersion} />
            </div>
          )}
        </div>
      )}
    </div>
  );
}
