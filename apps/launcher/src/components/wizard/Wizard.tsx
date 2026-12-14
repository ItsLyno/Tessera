import { ArrowLeft, Check, Layers, SlidersHorizontal, Sparkles, X } from "lucide-react";
import { AnimatePresence, motion, MotionConfig } from "motion/react";
import { useMemo, useState, type ReactNode } from "react";
import { useShallow } from "zustand/react/shallow";
import { api, type BuildInfo, type InstallWizard as InstallWizardDraft, type ModRow, type WizardInfo, type WizardItem, type WizardPage, type WizardPick } from "../../api";
import city from "../../assets/background.webp";
import { formatBytes, plural } from "../../format";
import { useApp } from "../../store";
import { Button } from "../Button";
import { FomodDialog } from "../FomodWizard";
import { BLUR_SWAP, Dots, ErrorBanner, Scene } from "../onboarding/parts";
import { WindowControls } from "../Topbar";
import { downloadSize, fomodOffPages, normalize, pageProblem, pagesFor, presetOf, toggle, wizardMods, type WizardMode } from "./model";

type BuildMod = Extract<ModRow, { kind: "mod" }>;
type Step = { kind: "intro" } | { kind: "page"; page: WizardPage } | { kind: "fomod"; ids: string[] } | { kind: "summary" };

/** Opens a FOMOD mod's options; absent where they can't be picked (the author's preview). */
type Configure = ((id: string) => void) | undefined;

const PICK_HINT: Record<WizardPick, string> = {
  one: "Выберите один вариант",
  atMostOne: "Не больше одного",
  any: "Можно выбрать любые",
};

export function InstallWizard() {
  const { build, mode, preview, close } = useApp(useShallow((s) => ({ build: s.build, mode: s.wizard, preview: s.wizardPreview, close: s.closeWizard })));
  const info = preview ? previewInfo(build, preview) : build?.wizard;
  if (!build || !info || !mode) return null;
  return (
    <MotionConfig reducedMotion="user">
      <Flow key={mode} build={build} info={info} mode={mode} preview={!!preview} onClose={close} />
    </MotionConfig>
  );
}

function previewInfo(build: BuildInfo | null, wizard: InstallWizardDraft): WizardInfo {
  const asked = new Set(wizardMods(wizard));
  const mods = (build?.mods ?? []).flatMap((m) => (m.kind === "mod" && asked.has(m.id) && m.enabled ? [m.id] : []));
  return { wizard, choices: { mods }, pending: [] };
}

function Flow(props: { build: BuildInfo; info: WizardInfo; mode: WizardMode; preview: boolean; onClose: () => void }) {
  const { build, info, mode, preview, onClose } = props;
  const wizard = info.wizard;
  const applyWizard = useApp((s) => s.applyWizard);
  const rows = useMemo(() => new Map(build.mods.flatMap((m) => (m.kind === "mod" ? [[m.id, m] as const] : []))), [build.mods]);
  const pending = mode === "pending" ? info.pending : [];
  const steps: Step[] = useMemo(() => {
    const offPages = fomodOffPages(wizard).filter((id) => mode === "full" || pending.includes(id));
    return [
      { kind: "intro" },
      ...pagesFor(wizard, pending).map((page): Step => ({ kind: "page", page })),
      ...(offPages.length > 0 ? [{ kind: "fomod", ids: offPages } as Step] : []),
      { kind: "summary" },
    ];
  }, [wizard, pending, mode]);
  const [index, setIndex] = useState(0);
  const [picks, setPicks] = useState(() => normalize(wizard, new Set(info.choices.mods)));
  const [fomod, setFomod] = useState<Record<string, string>>(() => info.choices.fomod ?? {});
  const [configuring, setConfiguring] = useState<string | null>(null);
  const fomodMods = new Set(wizard.fomod ?? []);
  const configure: Configure = preview ? undefined : setConfiguring;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const requires = (id: string) => rows.get(id)?.requires ?? [];
  const pick = (id: string, on: boolean) => setPicks((p) => toggle(wizard, requires, p, id, on));
  const step = steps[index];
  const problem = step.kind === "page" ? pageProblem(step.page, picks) : null;
  const firstInstall = build.installedVersion === null;

  const finish = async () => {
    if (preview) return onClose();
    setBusy(true);
    setError(null);
    try {
      await applyWizard({ mods: [...picks], fomod });
    } catch (e) {
      setError(String(e));
      setBusy(false);
    }
  };
  const next = () => (index === steps.length - 1 ? void finish() : setIndex(index + 1));

  const asked = wizardMods(wizard);
  const content: { title: string; text?: string; body: ReactNode } =
    step.kind === "intro"
      ? {
          title: mode === "pending" ? `Новое в сборке ${build.latestVersion}` : `Установка ${build.name}`,
          text:
            mode === "pending"
              ? "В обновлении появились моды на выбор. Отметьте, какие поставить, остальное обновится как обычно."
              : "Основа сборки ставится всегда. Дальше можно выбрать, какие моды поставить: невыбранные не будут скачиваться. Выбор можно поменять потом — «Мастер установки» в меню модов.",
          body:
            mode === "full" && wizard.presets?.length ? (
              <Presets build={build} picks={picks} onPick={(mods) => setPicks(new Set(mods))} />
            ) : null,
        }
      : step.kind === "page"
        ? {
            title: step.page.title,
            text: step.page.description,
            body: (
              <div className="space-y-5">
                {step.page.items.map((item, i) => (
                  <Item key={i} item={item} rows={rows} picks={picks} pending={pending} onPick={pick} fomod={fomodMods} configure={configure} />
                ))}
              </div>
            ),
          }
        : step.kind === "fomod"
          ? {
              title: "Варианты установки",
              text: "У этих модов есть свой установщик с вариантами. Без выбора они встанут так, как у автора сборки.",
              body: (
                <div className="space-y-2">
                  {step.ids.map((id) => rows.get(id)).filter((m): m is BuildMod => !!m).map((m) => (
                    <FomodRow key={m.id} row={m} chosen={m.id in fomod} configure={configure} />
                  ))}
                </div>
              ),
            }
          : {
            title: "Всё готово к установке",
            text: firstInstall
              ? "Сначала скачается основа сборки, затем выбранные моды. Прогресс будет на главном экране."
              : "Выбранные моды скачаются, невыбранные выключатся: их можно вернуть этим же мастером.",
            body: <Summary asked={asked} rows={rows} picks={picks} fomod={Object.keys(fomod).length} />,
          };

  const cta = index < steps.length - 1 ? "Далее" : preview ? "Закрыть предпросмотр" : firstInstall ? "Установить сборку" : "Применить";

  return (
    <div className="fixed inset-0 z-50 overflow-hidden bg-bg text-fg select-none">
      <Scene picture={city} hidden={false} />
      <div className="pointer-events-none absolute inset-0 bg-black/60 backdrop-blur-[2px]" />
      {configuring && (
        <FomodDialog
          key={configuring}
          onClose={() => setConfiguring(null)}
          source={{
            title: rows.get(configuring)?.title ?? rows.get(configuring)?.name ?? configuring,
            subtitle: rows.get(configuring)?.version,
            load: () => api.wizardFomod(configuring, fomod[configuring] ?? null),
            evaluate: (selection) => api.wizardFomodEval(configuring, selection),
            submit: async (selection) => {
              const choice = await api.wizardFomodChoice(configuring, selection);
              setFomod((f) => ({ ...f, [configuring]: choice }));
            },
            submitLabel: "Готово",
            closeTitle: "Закрыть без изменений",
          }}
        />
      )}

      <div className="absolute inset-0 flex flex-col">
        <div data-tauri-drag-region className="relative z-30 flex h-12 shrink-0 items-center gap-2 px-6">
          <AnimatePresence>
            {index > 0 && !busy && (
              <motion.button
                key="back"
                type="button"
                aria-label="Назад"
                onClick={() => setIndex(index - 1)}
                initial={{ opacity: 0, scale: 0.8 }}
                animate={{ opacity: 1, scale: 1 }}
                exit={{ opacity: 0, scale: 0.8 }}
                className="flex size-9 items-center justify-center rounded-full border border-line bg-surface/80 text-muted backdrop-blur-md transition-colors hover:text-fg"
              >
                <ArrowLeft size={16} />
              </motion.button>
            )}
          </AnimatePresence>
          <div data-tauri-drag-region className="h-full flex-1" />
          <div className="flex h-9 items-center rounded-lg border border-line bg-surface/80 px-1 backdrop-blur-md">
            <Button variant="ghost" size="sm" onClick={onClose} disabled={busy}>
              Закрыть
            </Button>
          </div>
          <WindowControls />
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto px-8 pb-6">
          <AnimatePresence mode="popLayout" initial={false}>
            <motion.div key={index} {...BLUR_SWAP} className="mx-auto flex max-w-[760px] flex-col pt-6">
              <h1 className="text-center text-[27px] leading-tight font-semibold tracking-tight">{content.title}</h1>
              {content.text && <p className="mx-auto mt-2 max-w-[560px] text-center text-[14px] leading-relaxed text-muted">{content.text}</p>}
              {content.body && <div className="mt-7">{content.body}</div>}
            </motion.div>
          </AnimatePresence>
        </div>

        <div className="relative z-20 shrink-0 bg-[linear-gradient(to_bottom,transparent,#000_40px)] px-8 pt-8 pb-7">
          <div className="mx-auto flex max-w-[600px] flex-col items-center text-center">
            <Dots count={steps.length} index={index} />
            {error && <ErrorBanner message={error} onDismiss={() => setError(null)} />}
            <Button variant="primary" className="mt-5 h-11 min-w-64 rounded-full px-8 text-[15px]" disabled={busy || !!problem} onClick={next}>
              <AnimatePresence mode="popLayout" initial={false}>
                <motion.span key={cta} {...BLUR_SWAP}>
                  {cta}
                </motion.span>
              </AnimatePresence>
            </Button>
            <div className="mt-2.5 h-5 text-[13px] text-faint">{problem}</div>
          </div>
        </div>
      </div>
    </div>
  );
}

function Presets({ build, picks, onPick }: { build: BuildInfo; picks: Set<string>; onPick: (mods: string[]) => void }) {
  const wizard = build.wizard!.wizard;
  const active = presetOf(wizard, picks);
  return (
    <div>
      <div className="mb-2.5 text-center text-[12px] font-medium tracking-wide text-faint uppercase">Готовые наборы</div>
      <div className="grid grid-cols-[repeat(auto-fit,minmax(200px,1fr))] gap-2.5">
        {wizard.presets!.map((p) => (
          <Tile key={p.name} active={active === p.name} round onClick={() => onPick(p.mods)}>
            <Sparkles size={16} className={active === p.name ? "text-accent" : "text-muted"} />
            <span className="mt-2 block text-[14px] font-medium">{p.name}</span>
            {p.description && <span className="mt-0.5 block text-[12px] text-faint">{p.description}</span>}
            <span className="mt-2 block font-mono text-[11px] text-muted">
              {p.mods.length} {plural(p.mods.length, "мод", "мода", "модов")}
            </span>
          </Tile>
        ))}
      </div>
      <p className="mt-3 text-center text-[12px] text-faint">{active ? "Набор можно поправить на следующих шагах." : "Свой выбор: настройте на следующих шагах."}</p>
    </div>
  );
}

function Item(props: {
  item: WizardItem;
  rows: Map<string, BuildMod>;
  picks: Set<string>;
  pending: string[];
  onPick: (id: string, on: boolean) => void;
  fomod: Set<string>;
  configure: Configure;
}) {
  const { item, rows, picks, pending, onPick, fomod, configure } = props;
  const card = (id: string, radio: boolean) => {
    const row = rows.get(id);
    if (!row) return null;
    const options = fomod.has(id) && configure ? () => configure(id) : undefined;
    return <ModCard key={id} row={row} rows={rows} radio={radio} picked={picks.has(id)} fresh={pending.includes(id)} onPick={(on) => onPick(id, on)} onOptions={options} />;
  };
  if (item.kind === "mod") return card(item.id, false);
  const radio = item.pick !== "any";
  return (
    <section className="rounded-2xl bg-white/[0.02] p-3 ring-1 ring-line backdrop-blur-md">
      <div className="mb-2.5 flex items-baseline gap-3 px-1">
        <Layers size={14} className="shrink-0 translate-y-0.5 text-muted" />
        <div className="min-w-0 flex-1">
          <div className="text-[14px] font-medium">{item.title}</div>
          {item.description && <div className="text-[12px] text-faint">{item.description}</div>}
        </div>
        <span className="shrink-0 text-[11px] text-muted">{PICK_HINT[item.pick]}</span>
      </div>
      <div className="grid grid-cols-[repeat(auto-fit,minmax(260px,1fr))] gap-2">{item.mods.map((id) => card(id, radio))}</div>
    </section>
  );
}

function ModCard(props: {
  row: BuildMod;
  rows: Map<string, BuildMod>;
  radio: boolean;
  picked: boolean;
  fresh: boolean;
  onPick: (on: boolean) => void;
  onOptions?: () => void;
}) {
  const { row, rows, radio, picked, fresh, onPick, onOptions } = props;
  const needs = row.requires.map((id) => rows.get(id)).filter((m): m is BuildMod => !!m);
  const meta = [row.author, row.version, formatBytes(row.size)].filter(Boolean).join(" · ");
  const card = (
    <Tile active={picked} round={false} onClick={() => onPick(!picked)} role={radio ? "radio" : "checkbox"}>
      <span className="flex items-start gap-3">
        <Mark radio={radio} on={picked} />
        <span className="min-w-0 flex-1">
          <span className="flex items-center gap-2">
            <span className="truncate text-[14px] font-medium">{row.title ?? row.name}</span>
            {fresh && <span className="shrink-0 rounded-full bg-accent/15 px-1.5 text-[10px] font-medium text-accent">новый</span>}
            {row.installed && <span className="shrink-0 text-[10px] text-faint">установлен</span>}
          </span>
          <span className="block truncate text-[12px] text-faint">{meta}</span>
          {row.description && <span className="mt-1.5 line-clamp-2 block text-[12px] leading-snug text-muted">{row.description}</span>}
          {needs.length > 0 && (
            <span className="mt-1.5 block truncate text-[11px] text-faint">Нужен: {needs.map((m) => m.title ?? m.name).join(", ")}</span>
          )}
          {onOptions && <span className="mt-2 block h-7" />}
        </span>
      </span>
    </Tile>
  );
  if (!onOptions) return card;
  return (
    <div className="relative">
      {card}
      <Button size="sm" variant="ghost" disabled={!picked} className="absolute bottom-2.5 left-10 h-7" onClick={onOptions}>
        <SlidersHorizontal size={13} />
        Варианты установки
      </Button>
    </div>
  );
}

function FomodRow({ row, chosen, configure }: { row: BuildMod; chosen: boolean; configure: Configure }) {
  return (
    <div className="flex items-center gap-3 rounded-xl bg-white/[0.035] px-3.5 py-2.5 ring-1 ring-line backdrop-blur-md">
      <SlidersHorizontal size={16} className="shrink-0 text-muted" />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[14px] font-medium">{row.title ?? row.name}</span>
        <span className="block truncate text-[12px] text-faint">{chosen ? "Ваш выбор" : "Как у автора сборки"}</span>
      </span>
      {configure && (
        <Button size="sm" onClick={() => configure(row.id)}>
          Выбрать варианты
        </Button>
      )}
    </div>
  );
}

function Summary({ asked, rows, picks, fomod }: { asked: string[]; rows: Map<string, BuildMod>; picks: Set<string>; fomod: number }) {
  const mods = asked.map((id) => rows.get(id)).filter((m): m is BuildMod => !!m);
  const on = mods.filter((m) => picks.has(m.id));
  const off = mods.filter((m) => !picks.has(m.id));
  const fresh = downloadSize(on, picks);
  return (
    <div className="mx-auto max-w-[560px] space-y-2">
      <SummaryRow icon={<Check size={16} />} title={`Будет включено ${on.length} из ${mods.length} ${plural(mods.length, "мода", "модов", "модов")} на выбор`} sub={on.map((m) => m.title ?? m.name).join(", ")} />
      {off.length > 0 && <SummaryRow icon={<X size={16} />} title={`Не будет: ${off.length}`} sub={off.map((m) => m.title ?? m.name).join(", ")} />}
      {fomod > 0 && <SummaryRow icon={<SlidersHorizontal size={16} />} title={`Свои варианты установки: ${fomod} ${plural(fomod, "мод", "мода", "модов")}`} />}
      <SummaryRow icon={<Sparkles size={16} />} title={fresh > 0 ? `Выбранные моды займут ${formatBytes(fresh)}` : "Новых модов скачивать не нужно"} />
    </div>
  );
}

function SummaryRow({ icon, title, sub }: { icon: ReactNode; title: string; sub?: string }) {
  return (
    <div className="flex items-start gap-3 rounded-xl bg-white/[0.035] px-3.5 py-2.5 ring-1 ring-line backdrop-blur-md">
      <span className="mt-0.5 shrink-0 text-muted">{icon}</span>
      <span className="min-w-0 flex-1">
        <span className="block text-[13px] font-medium">{title}</span>
        {sub && <span className="mt-0.5 line-clamp-2 block text-[12px] text-faint">{sub}</span>}
      </span>
    </div>
  );
}

function Tile(props: { active: boolean; round: boolean; onClick: () => void; role?: string; children: ReactNode }) {
  return (
    <button
      type="button"
      role={props.role}
      aria-checked={props.role ? props.active : undefined}
      onClick={props.onClick}
      className={`relative block w-full min-w-0 rounded-xl px-3.5 py-3 text-left ring-1 backdrop-blur-md transition-[background-color,box-shadow] ${
        props.active ? "bg-accent/8 ring-accent" : "bg-white/[0.035] ring-line hover:bg-white/[0.06]"
      } ${props.round ? "flex flex-col items-start" : ""}`}
    >
      {props.children}
    </button>
  );
}

function Mark({ radio, on }: { radio: boolean; on: boolean }) {
  return (
    <span
      className={`mt-0.5 flex size-4.5 shrink-0 items-center justify-center ${radio ? "rounded-full" : "rounded-[5px]"} ${
        on ? "bg-accent text-accent-fg" : "ring-1 ring-white/25 ring-inset"
      }`}
    >
      {on && (radio ? <span className="size-1.5 rounded-full bg-accent-fg" /> : <Check size={12} strokeWidth={3} />)}
    </span>
  );
}
