import {
  ArrowUp,
  Bell,
  ChevronDown,
  ChevronRight,
  ChevronsUpDown,
  Download,
  FileWarning,
  FolderCog,
  Loader2,
  Lock,
  MoreHorizontal,
  Package,
  PackagePlus,
  Play,
  Search,
  Settings as SettingsIcon,
  Layers,
  LayoutGrid,
  PanelLeftClose,
  Wrench,
  type LucideIcon,
} from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Badge } from "../Badge";
import { segmentedGroupClassName, segmentedItemClassName } from "../SegmentedControl";
import type { GameInfo } from "../../api";
import SymbolMark from "../../assets/tessera-symbol.svg?react";
import { DitherLayer } from "../../background";
import { Button } from "../Button";
import { GameCover } from "../GamePicker";
import { WindowControls } from "../Topbar";
import { SIDEBAR_W, type StepId } from "./flow";

const TIMELINES: Record<StepId, readonly number[]> = {
  welcome: [60_000],
  game: [1700, 2600],
  mode: [3200, 1400],
  build: [60_000],
  updates: [1400, 2600, 2600],
  own: [900, 1300, 1600, 2000],
  nexus: [1300, 2300, 1700, 1800],
  diagnose: [1500, 1100, 3200],
  almost: [60_000],
  done: [60_000],
};

const SCROLL: Partial<Record<StepId, number>> = { updates: 150, own: 10_000 };

function useTimeline(step: StepId): { phase: number; round: number } {
  const durations = TIMELINES[step];
  const [state, setState] = useState({ step, tick: 0 });
  const tick = state.step === step ? state.tick : 0;
  useEffect(() => {
    const t = setTimeout(() => setState({ step, tick: tick + 1 }), durations[tick % durations.length]);
    return () => clearTimeout(t);
  }, [step, tick, durations]);
  return { phase: tick % durations.length, round: Math.floor(tick / durations.length) };
}

interface Row {
  name: string;
  version: string;
  on?: boolean;
  lock?: boolean;
  badge?: "up" | "pending";
}

interface Group {
  title: string;
  color: string;
  rows: Row[];
}

const CYAN = "#22d3ee";
const PURPLE = "#c084fc";
const GRAY = "#737373";
const RED = "#ef4444";
const GREEN = "#34d399";
const YELLOW = "#f3e600";
const AMBER = "#f59e0b";

const GROUPS: Group[] = [
  {
    title: "Фреймворки",
    color: CYAN,
    rows: [
      { name: "Cyber Engine Tweaks", version: "1.35.0", lock: true },
      { name: "RED4ext", version: "1.27.0", lock: true },
      { name: "redscript", version: "0.5.27", lock: true },
      { name: "ArchiveXL", version: "1.21.1", lock: true },
      { name: "TweakXL", version: "1.10.6", lock: true },
      { name: "Codeware", version: "1.15.0", lock: true },
      { name: "Mod Settings", version: "0.2.11", lock: true },
    ],
  },
  {
    title: "Графика",
    color: PURPLE,
    rows: [
      { name: "Nova LUT", version: "2.3", on: true },
      { name: "Ultra Plus", version: "5.1.2", on: true },
      { name: "HD Reworked Project — Ultra Quality", version: "1.0", on: false },
    ],
  },
  {
    title: "Геймплей",
    color: GRAY,
    rows: [
      { name: "Immersive Rippers", version: "1.2", on: true },
      { name: "Never Lose Your Car", version: "1.0.3", on: false },
      { name: "Appearance Menu Mod", version: "2.6.3", on: true },
      { name: "Better Vehicle Handling", version: "2.4", on: true },
    ],
  },
];

const UPDATED: Record<string, string> = { "Immersive Rippers": "1.3", "Appearance Menu Mod": "2.7.0" };
const OWN: Row[] = [
  { name: "Cyberpunk HD Billboards", version: "1.1", on: true },
  { name: "My Custom Weather", version: "0.4", on: true },
];
const DROPPED: Row = { name: "Johnny Jacket Retexture", version: "2.0", on: true };
const GUILTY = "Never Lose Your Car";

const NAV: ({ name: string; color: string; count: number } | { section: string; colors: string[]; count: number })[] = [
  { name: "Фреймворки", color: CYAN, count: 7 },
  { name: "Графика", color: PURPLE, count: 3 },
  { name: "Геймплей", color: GRAY, count: 4 },
  { section: "Core", colors: [RED], count: 44 },
  { section: "Fixes", colors: [GREEN], count: 31 },
  { section: "Visuals", colors: [PURPLE], count: 22 },
  { section: "Characters", colors: [YELLOW], count: 23 },
  { section: "Gameplay", colors: [GRAY], count: 27 },
  { section: "World", colors: [CYAN], count: 17 },
  { name: "UI & HUD", color: AMBER, count: 11 },
  { name: "Audio & Radio", color: AMBER, count: 6 },
  { name: "Patches & Compatibility", color: AMBER, count: 6 },
];

export interface MockProps {
  step: StepId;
  scene: string;
  width: number;
  height: number;
  game?: GameInfo;
  gameFound: string;
  version: string;
}

export function LauncherMock(props: MockProps) {
  const { phase, round } = useTimeline(props.step);
  return (
    <div className="flex bg-bg text-[14px] text-fg" style={{ width: props.width, height: props.height }}>
      <MockSidebar {...props} phase={phase} />
      <div className="relative isolate flex min-w-0 flex-1 flex-col">
        <DitherLayer
          picture={props.scene}
          fade
          opacity={0.45}
          ripples={false}
          className="absolute inset-x-0 top-0 -z-10 h-34 [mask-image:linear-gradient(to_bottom,#000_70%,transparent)]"
        />
        <MockTopbar {...props} phase={phase} />
        <MockMods {...props} phase={phase} round={round} />
      </div>
    </div>
  );
}

type Demo = MockProps & { phase: number };

export function MockSidebar({ step, phase, game, gameFound }: Demo) {
  const scanning = step === "game" && phase === 0;
  const found = step === "game" && phase === 1;
  const downloading = step === "nexus" && phase < 3;
  return (
    <aside className="relative z-30 flex shrink-0 border-r border-line bg-bg" style={{ width: SIDEBAR_W }}>
      <div className="flex w-[52px] shrink-0 flex-col items-center gap-1 border-r border-line pb-2 text-muted">
        <div className="mb-1 grid h-12 place-items-center">
          <SymbolMark aria-hidden className="w-6 text-accent" />
        </div>
        {[Layers, LayoutGrid, Download].map((Icon, index) => (
          <span key={index} className={`grid size-9 place-items-center rounded-lg ${index === (downloading ? 2 : 0) ? "bg-accent/10 text-accent" : ""}`}>
            <Icon size={19} strokeWidth={1.8} />
          </span>
        ))}
        <span className="mt-auto grid size-9 place-items-center"><SettingsIcon size={19} /></span>
      </div>
      <div className="flex min-w-0 flex-1 flex-col">
        <div className="flex h-12 shrink-0 items-center justify-between px-4 text-[13px] font-medium">
          {downloading ? "Загрузки" : "Библиотека"}
          <PanelLeftClose size={16} className="text-muted" />
        </div>
        <div
          className={`mx-2 mb-2 shrink-0 overflow-hidden rounded-lg bg-surface ring-1 transition-[box-shadow] duration-500 ${
            found ? "ring-accent/60 shadow-[0_0_24px_-4px_var(--color-accent)]" : "ring-transparent"
          }`}
        >
          <div
            className={`relative flex w-full items-center gap-2.5 overflow-hidden p-1.5 transition-colors duration-500 ${
              found ? "bg-accent/[0.06]" : ""
            }`}
          >
            {game ? <GameCover game={game} className="h-8 w-6 text-[11px]" /> : <span className="h-8 w-6 rounded-md bg-raised" />}
            <span className="min-w-0 flex-1">
              <span className="block truncate text-[13px] font-medium">{game?.name ?? "Cyberpunk 2077"}</span>
              {step === "game" && <span className={`block truncate text-[11px] ${found ? "text-accent" : "text-faint"}`}>{scanning ? "Поиск игры…" : gameFound}</span>}
            </span>
            <ChevronsUpDown size={14} className="shrink-0 text-faint" />
            {scanning && (
              <motion.span
                className="pointer-events-none absolute inset-y-0 w-24 bg-[linear-gradient(90deg,transparent,rgb(243_230_0/0.18),transparent)]"
                initial={{ left: "-30%" }}
                animate={{ left: "110%" }}
                transition={{ duration: 1.1, repeat: Infinity, ease: "easeInOut" }}
              />
            )}
          </div>
          <div className="flex h-8 w-full items-center gap-2 border-t border-line pr-3 pl-3.5 text-[13px] text-muted">
            <span className="mx-1 size-2 rounded-full bg-accent" />
            <span className="flex-1">LYNO</span>
            <ChevronDown size={14} className="text-faint" />
          </div>
        </div>
        {downloading ? <MockDownloads phase={phase} /> : (
          <div className="min-h-0 flex-1 overflow-hidden px-2 pb-2">
            <div className="flex h-8 items-center justify-between px-2 text-[11px] text-faint">
              <span>Категории</span>
              <span>Свернуть все</span>
            </div>
            <nav className="py-0.5">
              {NAV.map((n, i) =>
                "section" in n ? (
                  <div key={n.section} className="flex h-7 w-full items-center gap-2 rounded-md pr-2 pl-2 text-[13px] font-medium text-muted">
                    <ChevronRight size={14} className="shrink-0 opacity-60" />
                    <span className="flex shrink-0 gap-0.5">
                      {n.colors.map((c) => (
                        <span key={c} className="size-2 rounded-full" style={{ background: c }} />
                      ))}
                    </span>
                    <span className="min-w-0 flex-1 truncate">{n.section}</span>
                    <span className="font-mono text-[11px] font-normal text-muted tabular-nums">{n.count}</span>
                  </div>
                ) : (
                  <div
                    key={n.name}
                    className={`flex h-7 w-full items-center gap-2.5 rounded-md pr-2 pl-2 text-[13px] ${i === 0 ? "bg-raised text-fg" : "text-muted"}`}
                  >
                    <span className="size-2 shrink-0 rounded-full" style={{ background: n.color }} />
                    <span className="min-w-0 flex-1 truncate">{n.name}</span>
                    <span className="font-mono text-[11px] text-muted tabular-nums">{n.count}</span>
                  </div>
                ),
              )}
            </nav>
          </div>
        )}
      </div>
    </aside>
  );
}

function MockDownloads({ phase }: { phase: number }) {
  const state = phase === 0 ? "Загрузка" : phase === 1 ? "Выбор вариантов" : "Установлен";
  return (
    <motion.div
      initial={{ opacity: 0, x: -8, scale: 0.97 }}
      animate={{ opacity: 1, x: 0, scale: 1 }}
      exit={{ opacity: 0, x: -8, scale: 0.97 }}
      transition={{ type: "spring", stiffness: 320, damping: 28 }}
      className="flex flex-col overflow-hidden text-[13px]"
    >
      <ul className="divide-y divide-line/60 border-b border-line">
        <li className="py-2 pr-4 pl-4">
          <div className="flex flex-col gap-0.5">
            <span className="min-w-0 flex-1 truncate">Nova LUT 2.3</span>
            <span className={`shrink-0 ${phase === 1 ? "text-warn" : phase === 2 ? "text-ok" : "text-muted"}`}>{state}</span>
          </div>
          <div className="mt-1.5 h-0.5 rounded-full bg-raised">
            <motion.div
              className="h-full rounded-full bg-accent"
              initial={{ width: phase === 0 ? "4%" : "100%" }}
              animate={{ width: "100%" }}
              transition={{ duration: 1.2, ease: [0.4, 0, 0.2, 1] }}
            />
          </div>
          <div className="mt-1 flex justify-between font-mono text-[11px] text-faint tabular-nums">
            <span>{phase === 0 ? "48 МБ · 12,4 МБ/с" : "48 МБ"}</span>
            {phase === 1 && <span>FOMOD: 3 шага</span>}
          </div>
        </li>
      </ul>
      <div className="flex h-9 shrink-0 items-center justify-between px-4">
        <span className="label">Архивы</span>
        <span className="text-muted">downloads/</span>
      </div>
      <div className="pb-1">
        {["Ultra Plus 5.1.2", "Appearance Menu Mod 2.6.3"].map((name) => (
          <div key={name} className="py-1.5 pr-2 pl-4">
            <span className="block truncate text-[13px]">{name}</span>
            <span className="block truncate text-[11px] text-faint">Установлен · Nexus</span>
          </div>
        ))}
      </div>
    </motion.div>
  );
}

function MockTopbar({ step, phase, version }: Demo) {
  const running = step === "diagnose" && phase === 0;
  const problem = step === "diagnose" && phase > 0;
  return (
    <header className="relative z-20 flex h-12 shrink-0 items-center gap-2 px-6">
      <div className="flex h-9 min-w-0 shrink items-center gap-3 rounded-lg border border-line bg-surface/80 px-3.5 backdrop-blur-md">
        <h1 className="truncate text-sm font-medium">Моды</h1>
        <span className="truncate font-mono text-xs text-muted tabular-nums">
          201 мод · сборка {step === "updates" && phase === 2 ? nextVersion(version) : version}
        </span>
      </div>
      <div className="h-full flex-1" />
      <div className="flex h-9 shrink-0 items-center gap-1 rounded-lg border border-line bg-surface/80 px-1 backdrop-blur-md">
        <div className="relative">
          <span className={`relative flex size-7 items-center justify-center rounded-control ${phase === 2 && problem ? "bg-white/4 text-fg" : "text-muted"}`}>
            <Bell size={16} />
            <AnimatePresence>
              {problem && (
                <Badge
                  variant="destructive"
                  size="sm"
                  className="absolute -top-1 -right-1 tabular-nums"
                  render={<motion.span
                    initial={{ scale: 0 }}
                    animate={{ scale: 1 }}
                    exit={{ scale: 0 }}
                    transition={{ type: "spring", stiffness: 500, damping: 18 }}
                  />}
                >
                  1
                </Badge>
              )}
            </AnimatePresence>
          </span>
          <AnimatePresence>{problem && phase === 2 && <InboxPopover />}</AnimatePresence>
        </div>
        {step === "updates" && phase < 2 && (
          <Button variant="ghost" size="sm" tabIndex={-1} className="text-accent">
            {phase === 1 ? <Loader2 className="animate-spin" /> : <Package />}
            {phase === 1 ? "Обновление…" : "Обновить"}
          </Button>
        )}
        <Button variant="ghost" size="sm" tabIndex={-1}>
          <Wrench size={16} />
          Программы
          <ChevronDown size={14} className="text-faint" />
        </Button>
        <Button variant="ghost" size="sm" tabIndex={-1}>
          <FolderCog size={16} />
          MO2
        </Button>
        <Button variant="primary" size="sm" tabIndex={-1} className="ml-1 min-w-28" disabled={running}>
          {running ? (
            "Игра запущена"
          ) : (
            <>
              <Play size={16} fill="currentColor" />
              Играть
            </>
          )}
        </Button>
      </div>
      <WindowControls />
    </header>
  );
}

function InboxPopover() {
  return (
    <motion.div
      initial={{ opacity: 0, y: -6, scale: 0.97 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      exit={{ opacity: 0, y: -6, scale: 0.97 }}
      transition={{ type: "spring", stiffness: 320, damping: 28 }}
      className="popover absolute top-full right-0 z-50 mt-2 w-[420px] origin-top-right text-[13px] shadow-2xl"
    >
      <div className="px-5 pt-4 pb-2 font-medium">Уведомления</div>
      <div className="mx-3 mb-3 rounded-lg border border-line/60 bg-raised/30 p-3">
        <div className="flex items-center gap-2 font-medium">
          <FileWarning size={15} className="text-bad" />
          Ошибки последнего запуска
        </div>
        <div className="mt-2 font-mono text-[11px] text-faint">r6/logs/redscript_rCURRENT.log</div>
        <div className="mt-1 text-muted">
          Ошибка компиляции скриптов в моде <span className="text-fg">{GUILTY}</span>
        </div>
        <div className="mt-2.5 flex gap-2">
          <Button size="sm" tabIndex={-1}>
            Выключить мод
          </Button>
          <Button size="sm" variant="ghost" tabIndex={-1}>
            Открыть лог
          </Button>
        </div>
      </div>
    </motion.div>
  );
}

function MockMods({ step, phase, round }: Demo & { round: number }) {
  const listRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    listRef.current?.scrollTo({ top: SCROLL[step] ?? 0, behavior: "smooth" });
  }, [step]);
  const populating = step === "mode";
  const updated = step === "updates" && phase === 2;
  const pending = step === "updates" && phase === 1;
  const dropped = step === "own" && phase >= 2;
  const flashed = step === "own" && phase === 3;
  const guilty = step === "diagnose" && phase === 2;
  const own = dropped ? [...OWN, DROPPED] : OWN;
  let n = 0;
  let order = 0;
  const appear = (el: ReactNode, key: string) =>
    populating ? (
      <motion.div
        key={`${key}-${round}`}
        initial={{ opacity: 0, x: -10 }}
        animate={{ opacity: 1, x: 0 }}
        transition={{ delay: 0.15 + order++ * 0.07, type: "spring", stiffness: 300, damping: 26 }}
      >
        {el}
      </motion.div>
    ) : (
      <div key={key}>{el}</div>
    );

  return (
    <main className="relative flex min-h-0 flex-1 flex-col">
      <div className="px-6 pt-4">
        <div className="flex items-center gap-3">
          <div className={segmentedGroupClassName}>
            <Chip active>Все</Chip>
            <Chip count={13}>Выключенные</Chip>
            <Chip count={5}>Изменения</Chip>
          </div>
          <span className="relative w-64">
            <Search size={15} className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-faint" />
            <span className="flex h-8 w-full items-center rounded-control border border-input bg-surface pr-3 pl-9 text-[13px] text-faint">
              Поиск: просто начните печатать
            </span>
          </span>
          <Button size="icon" tabIndex={-1}>
            <MoreHorizontal size={16} />
          </Button>
          <Button tabIndex={-1}>
            <PackagePlus size={15} />
            Установить мод
          </Button>
        </div>
      </div>
      <div className="relative mt-4 flex min-h-0 flex-1">
        <div ref={listRef} className="min-h-0 flex-1 overflow-hidden border-t border-line bg-bg">
          <div className="label sticky top-0 z-10 flex h-9 items-center border-b border-line bg-bg">
            <span className="w-16 shrink-0 pl-5">#</span>
            <span className="min-w-0 flex-1">
              Название <span className="font-normal text-faint">· ниже в списке — важнее</span>
            </span>
            <span className="w-32 shrink-0">Версия</span>
            <span className="w-24 shrink-0" />
          </div>
          {GROUPS.map((g) => (
            <div key={g.title}>
              {appear(<Separator title={g.title} color={g.color} count={g.rows.length} glow={flashed} />, g.title)}
              {g.rows.map((r) => {
                const changed = UPDATED[r.name];
                const row: Row = {
                  ...r,
                  version: updated && changed ? changed : r.version,
                  badge: (updated || flashed) && changed ? "up" : pending && changed ? "pending" : r.badge,
                };
                const tone = guilty && r.name === GUILTY ? "bad" : updated && changed ? "ok" : undefined;
                return appear(<ModRow row={row} n={++n} tone={tone} />, r.name);
              })}
            </div>
          ))}
          <div>
            {appear(<Separator title="Мои моды" hint="поверх сборки: важнее любого её мода" count={own.length} />, "own")}
            {own.map((r) =>
              appear(
                r === DROPPED ? (
                  <motion.div
                    initial={{ opacity: 0, height: 0 }}
                    animate={{ opacity: 1, height: 40 }}
                    transition={{ type: "spring", stiffness: 320, damping: 30 }}
                    className="overflow-hidden"
                  >
                    <ModRow row={r} n={++n} tone={phase === 2 ? "accent" : undefined} />
                  </motion.div>
                ) : (
                  <ModRow row={r} n={++n} />
                ),
                r.name,
              ),
            )}
            <div className="h-24" />
          </div>
        </div>
        <AnimatePresence>
          {step === "own" && phase === 1 && (
            <motion.div
              key="ghost"
              initial={{ opacity: 0, x: 520, y: -150, rotate: 3, scale: 0.95 }}
              animate={{ opacity: 1, x: 120, y: 150, rotate: -1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.98 }}
              transition={{ type: "spring", stiffness: 110, damping: 18 }}
              className="popover absolute top-0 left-0 z-20 flex h-9 items-center gap-2 px-3 text-[13px] shadow-2xl ring-1 ring-accent/50"
            >
              <PackagePlus size={15} className="text-accent" />
              {DROPPED.name}.zip
            </motion.div>
          )}
        </AnimatePresence>
      </div>
    </main>
  );
}

function Separator(props: { title: string; color?: string; count: number; hint?: string; glow?: boolean }) {
  const tint = { "--sep": props.color ?? "var(--color-faint)" } as React.CSSProperties;
  return (
    <div
      style={tint}
      className={`flex h-8 items-center border-b border-line bg-[color-mix(in_srgb,var(--sep)_10%,var(--color-surface))] pr-5 shadow-[inset_3px_0_0_var(--sep)] transition-[filter] duration-500 ${
        props.glow ? "brightness-150" : ""
      }`}
    >
      <span className="flex h-full min-w-0 flex-1 items-center gap-2 pl-4 text-[13px] font-semibold text-fg">
        <ChevronRight size={14} className="shrink-0 rotate-90 text-muted" />
        <span className="truncate">{props.title}</span>
        <Badge variant="secondary" size="sm" className="font-mono tabular-nums">{props.count}</Badge>
        {props.hint && <span className="truncate text-[12px] font-normal text-faint">{props.hint}</span>}
      </span>
    </div>
  );
}

const TONES = {
  ok: "bg-ok/8",
  bad: "bg-bad/12 shadow-[inset_3px_0_0_var(--color-bad)]",
  accent: "bg-accent/10",
};

function ModRow({ row, n, tone }: { row: Row; n: number; tone?: keyof typeof TONES }) {
  const off = row.on === false;
  return (
    <div className={`flex h-10 items-center border-b border-line/60 transition-colors duration-500 ${tone ? TONES[tone] : ""}`}>
      <span className="w-16 shrink-0 pl-5 font-mono text-[11px] text-faint tabular-nums">{n}</span>
      <span className="flex min-w-0 flex-1 items-center gap-2">
        <span className={`truncate ${off ? "text-faint" : ""}`}>{row.name}</span>
        <AnimatePresence>
          {row.badge === "up" && <AnimatedModBadge key="up" variant="success" icon={ArrowUp} />}
          {row.badge === "pending" && <AnimatedModBadge key="pending" variant="secondary" icon={ArrowUp} />}
        </AnimatePresence>
        {tone === "bad" && (
          <Badge variant="warning">ошибка в логе</Badge>
        )}
      </span>
      <span className="w-32 shrink-0 truncate font-mono text-xs text-muted tabular-nums">
        <AnimatePresence mode="popLayout" initial={false}>
          <motion.span
            key={row.version}
            className="inline-block"
            initial={{ opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -8 }}
          >
            {row.version}
          </motion.span>
        </AnimatePresence>
      </span>
      <span className="flex w-24 shrink-0 items-center justify-end gap-1 pr-5">
        {row.lock ? (
          <span className="mr-1 inline-flex h-[18px] w-8 items-center justify-center text-faint">
            <Lock size={14} />
          </span>
        ) : (
          <span className={`mr-1 inline-flex h-[18px] w-8 items-center rounded-full p-[2px] ${off ? "bg-input" : "bg-emerald-500"}`}>
            <span className={`block size-3.5 rounded-full shadow-sm ${off ? "bg-muted" : "translate-x-3.5 bg-white"}`} />
          </span>
        )}
        <span className="w-7" />
      </span>
    </div>
  );
}

function AnimatedModBadge({ variant, icon: Icon }: { variant: "success" | "secondary"; icon: LucideIcon }) {
  return (
    <Badge
      variant={variant}
      render={<motion.span
        initial={{ scale: 0, opacity: 0 }}
        animate={{ scale: 1, opacity: 1 }}
        exit={{ scale: 0, opacity: 0 }}
        transition={{ type: "spring", stiffness: 500, damping: 22 }}
      />}
    >
      <Icon />
    </Badge>
  );
}

function Chip(props: { active?: boolean; count?: number; children: string }) {
  return (
    <span className={segmentedItemClassName} data-pressed={props.active ? "" : undefined}>
      {props.children}
      {props.count !== undefined && <Badge variant="secondary" size="sm" className="font-mono tabular-nums">{props.count}</Badge>}
    </span>
  );
}

function nextVersion(version: string): string {
  const parts = version.split(".");
  const minor = Number(parts[1]);
  return Number.isFinite(minor) ? `${parts[0]}.${minor + 1}.0` : version;
}
