import { Boxes, Download, Layers, LayoutGrid, Loader2, PanelLeftClose, PanelLeftOpen, Rocket, Settings, type LucideIcon } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { useShallow } from "zustand/react/shallow";
import SymbolMark from "../assets/tessera-symbol.svg?react";
import { activeInstance, isJobActive, useApp, type Page } from "../store";
import { Badge } from "./Badge";
import { BetaBadge } from "./BetaBadge";
import { GamePicker } from "./GamePicker";
import { ProfilePicker } from "./ProfilePicker";
import { Downloads } from "./SidebarStatus";
import { slotRef } from "./Slot";
import { releaseSections } from "./releaseSections";

const WIDTH_KEY = "lyno.sidebarWidth";
const COLLAPSED_KEY = "lyno.sidebarCollapsed";
const WIDTH_DEFAULT = 272;
const clampWidth = (w: number) => Math.min(480, Math.max(260, w));
const titles = { mods: "Библиотека", catalog: "Фильтры Nexus", builds: "Сборки", release: "Выпуск" };
const firstReleaseSections = new Set(["wizard", "version", "channels", "access"]);

export function Sidebar() {
  const { page, setPage, openSettings, settings, status } = useApp(
    useShallow((s) => ({
      page: s.page,
      setPage: s.setPage,
      openSettings: s.openSettings,
      settings: s.settings,
      status: s.status,
    })),
  );
  const [width, setWidth] = useState(() => clampWidth(Number(localStorage.getItem(WIDTH_KEY)) || WIDTH_DEFAULT));
  const widthRef = useRef(width);
  widthRef.current = width;
  const resizeRaf = useRef(0);
  useEffect(() => () => cancelAnimationFrame(resizeRaf.current), []);
  const [collapsed, setCollapsed] = useState(() => localStorage.getItem(COLLAPSED_KEY) === "1");
  const [downloads, setDownloads] = useState(false);
  const previewResize = (to: number) => {
    const next = clampWidth(to);
    widthRef.current = next;
    if (resizeRaf.current) return;
    resizeRaf.current = requestAnimationFrame(() => {
      resizeRaf.current = 0;
      setWidth(widthRef.current);
    });
  };
  const commitResize = (to: number) => {
    cancelAnimationFrame(resizeRaf.current);
    resizeRaf.current = 0;
    const next = clampWidth(to);
    widthRef.current = next;
    setWidth(next);
    localStorage.setItem(WIDTH_KEY, String(next));
  };
  const collapse = (value: boolean) => {
    setCollapsed(value);
    localStorage.setItem(COLLAPSED_KEY, value ? "1" : "0");
  };
  const navigate = (next: Page) => {
    setDownloads(false);
    collapse(false);
    setPage(next);
  };
  const title = downloads ? "Загрузки" : titles[page];
  return (
    <aside style={{ width: collapsed ? 52 : width }} className="relative z-30 flex shrink-0 bg-bg glass:bg-glass">
      <nav aria-label="Разделы" className="flex w-[52px] shrink-0 flex-col items-center gap-1 border-r border-line pb-2">
        <div data-tauri-drag-region className="mb-1 flex h-12 w-full flex-col items-center justify-center gap-1">
          <SymbolMark role="img" aria-label="Tessera" className="pointer-events-none w-6 text-accent" />
          <BetaBadge title="Tessera в бете: возможны ошибки" />
        </div>
        <RailButton label="Моды" icon={Layers} active={page === "mods" && !downloads} onClick={() => navigate("mods")} />
        <RailButton label="Каталог Nexus" icon={LayoutGrid} active={page === "catalog" && !downloads} onClick={() => navigate("catalog")} />
        <RailButton label="Сборки" icon={Boxes} active={page === "builds" && !downloads} onClick={() => navigate("builds")} />
        <DownloadButton active={downloads} onClick={() => {
          setDownloads(!downloads || collapsed);
          collapse(false);
        }} />
        {settings?.authorMode && !!activeInstance(settings) && (
          <RailButton label="Выпуск" icon={Rocket} active={page === "release" && !downloads} onClick={() => navigate("release")} />
        )}
        <div data-tauri-drag-region className="w-full flex-1" />
        {collapsed && <RailButton label="Развернуть панель" icon={PanelLeftOpen} onClick={() => collapse(false)} />}
        <RailButton label="Настройки" icon={Settings} onClick={() => openSettings("game")} />
      </nav>
      <div hidden={collapsed} className="flex min-w-0 flex-1 flex-col border-r border-line">
        <div data-tauri-drag-region className="flex h-12 shrink-0 items-center justify-between pr-2 pl-4">
          <span className="pointer-events-none text-[13px] font-medium">{title}</span>
          <button
            aria-label="Свернуть панель"
            title="Свернуть панель"
            className="grid size-7 place-items-center rounded-md text-muted hover:bg-raised hover:text-fg"
            onClick={() => collapse(true)}
          >
            <PanelLeftClose size={16} />
          </button>
        </div>
        <div className="mx-2 mb-2 shrink-0 rounded-lg bg-surface">
          <GamePicker variant="card" />
          <ProfilePicker onSelect={() => setDownloads(false)} />
        </div>
        {downloads && <Downloads />}
        <div key={page} hidden={downloads} className="min-h-0 flex-1 overflow-y-auto px-2 pb-2">
          {page === "mods" && <div ref={slotRef("categories")} />}
          {page === "catalog" && <div ref={slotRef("catalogFilters")} />}
          {page === "release" && (
            <nav aria-label="Инструменты автора">
              {Object.entries(releaseSections)
                .filter(([id]) => status?.installedVersion || firstReleaseSections.has(id))
                .map(([id, label]) => (
                  <button key={id} onClick={() => document.getElementById(id)?.scrollIntoView({ block: "start" })}
                    className="flex h-8 w-full items-center rounded-md px-2 text-[13px] text-muted hover:bg-raised hover:text-fg">
                    {label}
                  </button>
                ))}
            </nav>
          )}
        </div>
      </div>
      {!collapsed && (
        <div
          role="separator"
          aria-orientation="vertical"
          aria-label="Ширина боковой панели"
          onPointerDown={(e) => e.currentTarget.setPointerCapture(e.pointerId)}
          onPointerMove={(e) => { if (e.currentTarget.hasPointerCapture(e.pointerId)) previewResize(e.clientX); }}
          onPointerUp={() => commitResize(widthRef.current)}
          onDoubleClick={() => commitResize(WIDTH_DEFAULT)}
          className="absolute inset-y-0 -right-1 z-10 w-2 cursor-col-resize after:absolute after:inset-y-0 after:left-1/2 after:w-px after:-translate-x-1/2 after:transition-colors hover:after:bg-accent/60 active:after:bg-accent"
        />
      )}
    </aside>
  );
}

function RailButton({ label, icon: Icon, active, onClick, children }: {
  label: string; icon: LucideIcon; active?: boolean; onClick: () => void; children?: ReactNode;
}) {
  return (
    <button
      aria-label={label}
      aria-current={active ? "page" : undefined}
      onClick={onClick}
      className={`group relative grid size-9 place-items-center rounded-lg transition-colors active:scale-[0.97] ${active ? "bg-accent/10 text-accent" : "text-muted hover:bg-raised hover:text-fg"}`}
    >
      <Icon size={19} strokeWidth={1.8} />
      {children}
      <span aria-hidden className="popover pointer-events-none absolute left-full z-50 ml-3 px-2 py-1 text-xs whitespace-nowrap text-fg opacity-0 shadow-lg group-hover:opacity-100 group-hover:delay-300 group-focus-visible:opacity-100">
        {label}
      </span>
    </button>
  );
}

function DownloadButton({ active, onClick }: { active: boolean; onClick: () => void }) {
  const { nexusJobs, downloads } = useApp(
    useShallow((s) => ({ nexusJobs: s.nexusJobs, downloads: s.downloads })),
  );
  const jobs = nexusJobs.filter(isJobActive);
  const failed = nexusJobs.filter((j) => j.state.kind === "failed").length;
  const asking = jobs.some((j) => j.state.kind.startsWith("choosing"));
  const count = failed || jobs.length || downloads?.filter((d) => !d.installed).length;
  return (
    <RailButton label="Загрузки" icon={Download} active={active} onClick={onClick}>
      {jobs.length > 0 && !asking && <Loader2 className="absolute bottom-0 left-0 animate-spin rounded-full bg-bg text-accent" size={12} />}
      {!!count && (
        <Badge size="sm" variant={failed ? "destructive" : asking ? "warning" : jobs.length ? "default" : "secondary"}
          className="absolute -top-0.5 -right-1 tabular-nums" title={failed ? "Загрузки с ошибкой" : jobs.length ? "Активные загрузки" : "Скачаны, но не установлены"}>
          {count}
        </Badge>
      )}
    </RailButton>
  );
}
