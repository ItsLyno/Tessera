import {
  Bell,
  Bug,
  ChevronDown,
  CircleArrowUp,
  CircleCheck,
  Copy,
  FolderSearch,
  Link2Off,
  Loader2,
  Rocket,
  TriangleAlert,
  Wrench,
  X,
  type LucideIcon,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Badge } from "./Badge";
import { api, type GameMismatch, type LastUpdate, type OwnCopy, type RunReport } from "../api";
import { plural } from "../format";
import { indexBuildMods, type BuildMod } from "../modsModel";
import { attentionItems } from "../modsOverview";
import { availableUpdates, startModUpdates, UPDATE_ALL_HINT } from "../modUpdates";
import { activeInstance, isRepairOnly, modsLockReason, useApp } from "../store";
import { Button } from "./Button";
import { RunProblems } from "./RunProblems";

const OWN_COPIES_SEEN = "lyno.ownCopiesSeen";

const MODS = ["мод", "мода", "модов"] as const;
const modNames = (mods: BuildMod[]) => mods.map((m) => m.title ?? m.name).join(", ");

function readOwnSeen(): string | null {
  try {
    return localStorage.getItem(OWN_COPIES_SEEN);
  } catch {
    return null;
  }
}

function useInbox() {
  const { build, settings, status, runReport, launcherUpdate, nexus, nexusLimits, nexusUpdates } = useApp();
  const [ownSeen, setOwnSeen] = useState(readOwnSeen);
  const index = useMemo(() => indexBuildMods(build?.mods ?? [], build?.installedVersion ?? null), [build?.mods, build?.installedVersion]);
  const updates = useMemo(() => availableUpdates(nexusUpdates), [nexusUpdates]);
  const attention = useMemo(
    () => attentionItems(index, { author: !!settings?.authorMode, updates: updates.length }),
    [index, settings?.authorMode, updates.length],
  );

  const last = build?.lastUpdate;
  const own = activeInstance(settings)?.modpack && last && last.ownCopies.length > 0 && !settings?.authorMode && ownSeen !== last.to ? last : null;
  const limits =
    nexus?.account && nexusLimits &&
    nexusLimits.hourly !== null && nexusLimits.hourlyLimit && nexusLimits.hourly < nexusLimits.hourlyLimit * 0.1 &&
    nexusLimits.daily !== null && nexusLimits.dailyLimit && nexusLimits.daily < nexusLimits.dailyLimit * 0.1
      ? nexusLimits
      : null;
  const gameMissing = status?.gameFound === false;
  const mismatch = status?.gameMismatch ?? null;
  const broken = attention.filter((a) => a.kind !== "updates");
  const problems = broken.length + [gameMissing, mismatch, runReport].filter(Boolean).length;
  const news = [updates.length > 0, own, launcherUpdate, limits].filter(Boolean).length;

  const dismissOwn = (to: string) => {
    try {
      localStorage.setItem(OWN_COPIES_SEEN, to);
    } catch {
    }
    setOwnSeen(to);
  };
  return { gameMissing, mismatch, broken, updates, own, limits, runReport, launcherUpdate, problems, news, dismissOwn, critical: gameMissing || !!runReport?.scriptsFailed };
}

export function Inbox() {
  const { problems, news, critical, runReport } = useInbox();
  const [open, setOpen] = useState(false);
  const [showProblems, setShowProblems] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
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

  const label = [problems > 0 && `Требуют внимания: ${problems}`, news > 0 && `Уведомления: ${news}`].filter(Boolean).join(", ") || "Уведомления";
  const tone = critical ? "bg-bad/12 text-bad hover:bg-bad/20" : "bg-warn/12 text-warn hover:bg-warn/20";
  return (
    <>
      <div ref={ref}>
        <button
          type="button"
          onClick={() => setOpen(!open)}
          aria-label={label}
          title={label}
          aria-expanded={open}
          className={`relative flex h-7 min-w-7 items-center justify-center gap-1.5 rounded-control text-[13px] font-medium transition-colors ${
            problems > 0 ? `px-2 ${tone}` : open ? "bg-white/4 text-fg" : "text-muted hover:bg-white/4 hover:text-fg"
          }`}
        >
          {problems > 0 ? <TriangleAlert size={15} /> : <Bell size={16} />}
          {problems > 0 && (
            <span className="tabular-nums">
              {problems}
              <span className="max-xl:hidden">{` ${plural(problems, "проблема", "проблемы", "проблем")}`}</span>
            </span>
          )}
          {news > 0 && (
            <Badge variant="default" size="sm" className="absolute -top-1 -right-1 tabular-nums" aria-hidden>
              {news}
            </Badge>
          )}
        </button>
        {open && (
          <div className="popover absolute top-full right-0 z-50 mt-2 max-h-[70vh] w-[440px] overflow-y-auto text-[13px] shadow-2xl">
            <InboxList
              onClose={() => setOpen(false)}
              onProblems={() => {
                setOpen(false);
                setShowProblems(true);
              }}
            />
          </div>
        )}
      </div>
      {showProblems && runReport && <RunProblems report={runReport} onClose={() => setShowProblems(false)} />}
    </>
  );
}

export function InboxList({ onClose, onProblems }: { onClose: () => void; onProblems: () => void }) {
  const { build, progress, backupProgress, status, run, games, settings, nexus, openSettings, startUpdate, switchMods, showInMods, dismissRunReport } = useApp();
  const { gameMissing, mismatch, broken, updates, own, limits, runReport, launcherUpdate, problems, news, dismissOwn } = useInbox();
  const [installing, setInstalling] = useState(false);
  const lock = modsLockReason({ progress, backupProgress, status }) ?? undefined;
  const account = nexus?.account ?? null;
  const repairOnly = isRepairOnly(build);
  const gameName = games?.games.find((g) => g.id === settings?.activeGame)?.name ?? "игры";
  const closing = (action: () => unknown) => () => {
    onClose();
    void action();
  };

  if (problems + news === 0) {
    return (
      <div className="flex items-center gap-3 px-5 py-4 text-muted">
        <CircleCheck size={16} className="text-ok" />
        Всё в порядке
      </div>
    );
  }
  return (
    <>
      {problems > 0 && (
        <Group title="Требует внимания">
          {gameMissing && (
            <Item icon={FolderSearch} tone="text-bad" title="Игра не найдена" text={`Без папки ${gameName} игру не запустить`}>
              <Button size="sm" onClick={closing(() => openSettings("game"))}>Указать в настройках</Button>
            </Item>
          )}
          {runReport && (
            <Item
              tone={runReport.scriptsFailed ? "text-bad" : "text-warn"}
              icon={Bug}
              title={runReport.scriptsFailed ? "Скрипты модов не собрались" : "Ошибки в последнем запуске"}
              text={runSummary(runReport)}
              onDismiss={() => dismissRunReport(false)}
            >
              <Button size="sm" onClick={onProblems}>Подробнее</Button>
            </Item>
          )}
          {broken.map((item) =>
            item.kind === "dependencies" ? (
              <Item
                key={item.kind}
                icon={Link2Off}
                tone="text-warn"
                title={`${item.mods.length} ${plural(item.mods.length, "моду", "модам", "модам")} не хватает зависимостей`}
                text={item.enable.length > 0 ? `${modNames(item.mods)}. Нужно включить: ${modNames(item.enable)}` : modNames(item.mods)}
              >
                {item.enable.length > 0 && (
                  <Button size="sm" disabled={!!lock} title={lock} onClick={() => void switchMods(item.enable.map((m) => ({ id: m.id, folder: m.name, enabled: true })))}>Включить</Button>
                )}
                <Button size="sm" variant="ghost" onClick={closing(() => showInMods({ kind: "mod", name: item.mods[0].name }))}>Показать</Button>
              </Item>
            ) : item.kind === "damaged" ? (
              <Item
                key={item.kind}
                icon={Wrench}
                tone="text-warn"
                title={`${item.mods.length} ${plural(item.mods.length, ...MODS)} с повреждёнными файлами`}
                text={repairOnly ? modNames(item.mods) : `${modNames(item.mods)}. Исправится вместе с обновлением сборки`}
              >
                <Button size="sm" disabled={!!lock} title={lock} onClick={closing(() => startUpdate())}>{repairOnly ? "Восстановить" : "Обновить сборку"}</Button>
              </Item>
            ) : null,
          )}
          {mismatch && <MismatchItem mismatch={mismatch} gameName={gameName} />}
        </Group>
      )}
      {news > 0 && (
        <Group title="Новое">
          {updates.length > 0 && (
            <Item
              icon={CircleArrowUp}
              tone="text-accent"
              title={`${updates.length} ${plural(updates.length, "обновление", "обновления", "обновлений")} на Nexus`}
              text={updates.map((u) => u.folder).join(", ")}
            >
              {account && (
                <Button size="sm" title={UPDATE_ALL_HINT} onClick={closing(() => run(() => startModUpdates(updates, account.premium)))}>Обновить все</Button>
              )}
              <Button size="sm" variant="ghost" onClick={closing(() => showInMods({ kind: "updates" }))}>Показать</Button>
            </Item>
          )}
          {launcherUpdate && (
            <Item icon={Rocket} tone="text-accent" title={`Tessera ${launcherUpdate.version}`} text={launcherUpdate.notes ?? "Доступно обновление лаунчера"}>
              <Button
                size="sm"
                disabled={installing || !!progress || !!status?.updating}
                title={progress || status?.updating ? "Дождитесь окончания обновления сборки" : undefined}
                onClick={() => run(async () => {
                  setInstalling(true);
                  try {
                    await api.installLauncherUpdate();
                  } finally {
                    setInstalling(false);
                  }
                })}
              >
                {installing && <Loader2 className="animate-spin" />}
                {installing ? "Загрузка лаунчера…" : "Обновить лаунчер"}
              </Button>
            </Item>
          )}
          {own && <OwnCopiesItem update={own} onDismiss={() => dismissOwn(own.to)} />}
          {limits && (
            <Item icon={TriangleAlert} tone="text-warn" title="Осталось мало запросов к Nexus" text={`На этот час осталось ${limits.hourly}, на сутки — ${limits.daily}.`}>
              <Button size="sm" onClick={closing(() => openSettings("nexus"))}>Настройки Nexus</Button>
            </Item>
          )}
        </Group>
      )}
    </>
  );
}

function Group({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section aria-label={title} className="border-line not-first:border-t">
      <h2 className="px-5 pt-3.5 text-xs font-medium text-muted">{title}</h2>
      <div className="divide-y divide-line/60">{children}</div>
    </section>
  );
}

function MismatchItem({ mismatch: m, gameName }: { mismatch: GameMismatch; gameName: string }) {
  const [open, setOpen] = useState(false);
  const yours = m.found ? `патч ${m.found}` : "другая версия";
  return (
    <Item
      icon={TriangleAlert}
      tone="text-warn"
      title={m.newer === false ? "Игра старее сборки" : m.newer ? "Игра обновилась" : "Другая версия игры"}
      text={
        m.newer
          ? `У вас ${yours}, а сборка сделана для патча ${m.expected}`
          : `Сборка сделана для патча ${m.expected}, а у вас ${yours}${m.newer === false ? ": обновите игру" : ""}`
      }
      below={
        open && (
          <div className="mt-3 space-y-2 border-t border-line/60 pt-3 text-muted">
            {m.newer === false ? (
              <p>{`Обновите ${gameName} в Steam, GOG или Epic: моды сборки рассчитаны на более новый патч.`}</p>
            ) : (
              <>
                <p>
                  RED4ext, Cyber Engine Tweaks, redscript и моды на них работают с одним патчем игры. После обновления
                  игры они часто не запускаются, пока не выйдут их новые версии и обновление сборки.
                </p>
                <p>
                  Играть можно, но если игра падает или моды не работают, дождитесь обновления сборки. Чтобы игра не
                  обновлялась без спроса: в Steam — свойства игры → Обновления → «Обновлять игру только при её
                  запуске», в GOG Galaxy и Epic отключите автообновление игры.
                </p>
              </>
            )}
          </div>
        )
      }
    >
      <Button size="sm" variant="ghost" onClick={() => setOpen(!open)} aria-expanded={open}>
        Подробнее
        <ChevronDown size={14} className={`transition-transform ${open ? "rotate-180" : ""}`} />
      </Button>
    </Item>
  );
}

/** The update brought mods the player had installed themselves: theirs are switched off so the build's version
 *  loads (two copies of one mod break each other). An optional one they may keep instead of the build's. */
function OwnCopiesItem({ update, onDismiss }: { update: LastUpdate; onDismiss: () => void }) {
  const { run, refreshBuild, refreshUserMods } = useApp();
  const [open, setOpen] = useState(false);
  const keepMine = (c: OwnCopy) =>
    run(async () => {
      await api.setModEnabled(c.id, false);
      await api.setUserModEnabled(c.folder, true);
      await Promise.all([refreshBuild(), refreshUserMods()]);
    });
  const n = update.ownCopies.length;
  return (
    <Item
      tone="text-muted"
      icon={Copy}
      title={n === 1 ? "Ваша копия мода выключена" : "Ваши копии модов выключены"}
      text={
        n === 1
          ? `Мод «${update.ownCopies[0].title}» вошёл в сборку ${update.to}`
          : `${n} ${plural(n, "мод вошёл", "мода вошли", "модов вошли")} в сборку ${update.to}`
      }
      onDismiss={onDismiss}
      below={
        open && (
          <div className="mt-3 space-y-3 border-t border-line/60 pt-3 text-muted">
            <p>
              Две копии одного мода мешают друг другу, а версия сборки проверена вместе с остальными модами — поэтому
              работает она. Ваши копии остались в ваших модах, выключенными: их можно удалить или включить обратно.
            </p>
            <ul className="space-y-2">
              {update.ownCopies.map((c) => (
                <li key={c.folder} className="flex items-center gap-3">
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-fg">{c.folder}</div>
                    <div className="truncate text-[12px]">
                      {c.renamedFrom ? `Переименован из «${c.renamedFrom}»: это название теперь у мода сборки` : `Тот же мод на Nexus, что и «${c.title}» в сборке`}
                    </div>
                  </div>
                  {c.optional ? (
                    <Button variant="ghost" className="shrink-0" title="Выключить мод сборки и включить ваш" onClick={() => keepMine(c)}>
                      Оставить мой
                    </Button>
                  ) : (
                    <span className="shrink-0 text-[12px]" title="Без него сборка не работает">
                      Основа сборки
                    </span>
                  )}
                </li>
              ))}
            </ul>
          </div>
        )
      }
    >
      <Button variant="ghost" onClick={() => setOpen(!open)} aria-expanded={open}>
        Подробнее
        <ChevronDown size={14} className={`transition-transform ${open ? "rotate-180" : ""}`} />
      </Button>
    </Item>
  );
}

function runSummary(r: RunReport): string {
  const mods = [...new Set(r.problems.flatMap((p) => (p.modFolder ? [p.modFolder] : [])))];
  const named = mods.length === 0 ? "" : mods.length === 1 ? `: «${mods[0]}»` : `: «${mods[0]}» и ещё ${mods.length - 1}`;
  if (r.scriptsFailed) return `Моды на redscript не работали${named}`;
  const n = r.problems.filter((p) => p.severity === "error").reduce((sum, p) => sum + p.count, 0);
  if (n === 0) return `Плагины не загрузились или не подходят к версии игры${named}`;
  return `Моды записали ${n} ${plural(n, "ошибку", "ошибки", "ошибок")}${named}`;
}

/** One entry: the icon's colour says how urgent, the title what happened, actions under the text (the list is narrow). */
function Item(props: {
  tone: string;
  icon: LucideIcon;
  title: string;
  text: string;
  onDismiss?: () => void;
  below?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <div className="flex gap-3 px-5 py-4">
      <props.icon size={16} className={`mt-0.5 shrink-0 ${props.tone}`} />
      <div className="min-w-0 flex-1">
        <div className="flex items-start gap-2">
          <div className="min-w-0 flex-1">
            <div className="font-medium text-fg">{props.title}</div>
            <div className="line-clamp-3 text-muted" title={props.text}>{props.text}</div>
          </div>
          {props.onDismiss && (
            <button onClick={props.onDismiss} aria-label="Скрыть" className="-mt-1 -mr-2 inline-flex size-7 shrink-0 items-center justify-center rounded-md text-muted hover:bg-raised hover:text-fg">
              <X size={14} />
            </button>
          )}
        </div>
        <div className="mt-2.5 flex flex-wrap gap-2">{props.children}</div>
        {props.below}
      </div>
    </div>
  );
}
