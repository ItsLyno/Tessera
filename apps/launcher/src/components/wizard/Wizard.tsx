import { ArrowLeft, Check, Download, SlidersHorizontal } from "lucide-react";
import { AnimatePresence, motion, MotionConfig } from "motion/react";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { useShallow } from "zustand/react/shallow";
import { api, type Answers, type BuildInfo, type FomodSelection, type FomodState, type FomodWizard, type Setup, type SetupAnswers, type SetupInfo, type SetupItem } from "../../api";
import city from "../../assets/background.webp";
import { formatBytes } from "../../format";
import { useApp, type WizardPreview } from "../../store";
import { Button } from "../Button";
import { BLUR_SWAP, Dots, ErrorBanner, Scene } from "../onboarding/parts";
import { WindowControls } from "../Topbar";
import { CARD_GRID, ChoiceCard, QuestionHeader } from "./ChoiceCard";
import { applyPreset, chosenMods, downloadSize, fomodClick, pagesFor, pick, presetOf, questions, resolve, type WizardMode } from "./model";

type ModInfo = { title: string; size: number; installed: boolean };
type Step = { kind: "intro" } | { kind: "page"; index: number } | { kind: "summary" };
type FomodPick = { selection: FomodSelection; valid: boolean };

const HINT = { one: "Выберите один вариант", many: "Можно выбрать несколько" };

export function InstallWizard() {
  const { build, mode, preview, close } = useApp(useShallow((s) => ({ build: s.build, mode: s.wizard, preview: s.wizardPreview, close: s.closeWizard })));
  const info: SetupInfo | null | undefined = preview ? previewInfo(preview) : build?.setup;
  if (!info || !mode) return null;
  return (
    <MotionConfig reducedMotion="user">
      <Flow key={mode} build={build} info={info} mode={mode} preview={preview} onClose={close} />
    </MotionConfig>
  );
}

function previewInfo(preview: WizardPreview): SetupInfo {
  return { setup: preview.setup, answers: { questions: resolve(preview.setup, {}) }, pending: [] };
}

function Flow(props: { build: BuildInfo | null; info: SetupInfo; mode: WizardMode; preview: WizardPreview | null; onClose: () => void }) {
  const { build, info, mode, preview, onClose } = props;
  const setup = info.setup;
  const applyWizard = useApp((s) => s.applyWizard);
  const mods = useMemo(() => {
    const out = new Map<string, ModInfo>();
    for (const m of build?.mods ?? []) if (m.kind === "mod") out.set(m.id, { title: m.title ?? m.name, size: m.size, installed: m.installed });
    for (const [id, title] of Object.entries(preview?.titles ?? {})) if (!out.has(id)) out.set(id, { title, size: 0, installed: false });
    return out;
  }, [build?.mods, preview]);
  const pending = mode === "pending" ? info.pending : [];
  const pages = useMemo(() => pagesFor(setup, pending), [setup, pending]);
  const steps: Step[] = [
    ...(mode === "full" && setup.presets?.length ? [{ kind: "intro" } as Step] : []),
    ...pages.map((_, index): Step => ({ kind: "page", index })),
    { kind: "summary" },
  ];
  const [at, setAt] = useState(0);
  const [answers, setAnswers] = useState<SetupAnswers>(() => resolve(setup, info.answers.questions));
  const [fomod, setFomod] = useState<Record<string, FomodPick>>({});
  const [images, setImages] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    (preview ? api.authorSetupImages() : api.setupImages()).then(setImages).catch((e) => setError(String(e)));
  }, []);

  const step = steps[at];
  const page = step.kind === "page" ? pages[step.index] : null;
  const fomodProblem = page?.items.some((i) => i.kind === "fomod" && fomod[i.modId]?.valid === false);
  const last = at === steps.length - 1;
  const firstInstall = build?.installedVersion == null;

  const finish = async () => {
    if (preview) return onClose();
    setBusy(true);
    setError(null);
    try {
      const fomodChoices = { ...info.answers.fomod };
      for (const [id, p] of Object.entries(fomod)) fomodChoices[id] = await api.wizardFomodChoice(id, p.selection);
      const result: Answers = { questions: answers, fomod: fomodChoices };
      await applyWizard(result);
    } catch (e) {
      setError(String(e));
      setBusy(false);
    }
  };

  const content: { title: string; text?: string; body: ReactNode } =
    step.kind === "intro"
      ? {
          title: `Установка ${build?.name ?? "сборки"}`,
          text: "Выберите готовый набор или настройте всё сами на следующих шагах. Выбор можно поменять потом: меню на странице модов → «Мастер установки».",
          body: <Presets setup={setup} answers={answers} images={images} onPick={setAnswers} />,
        }
      : page
        ? {
            title: page.title,
            text: page.description,
            body: (
              <div className="space-y-9">
                {page.items.map((item) =>
                  item.kind === "question" ? (
                    <QuestionView key={item.id} item={item} answers={answers} images={images} mods={mods} onPick={(c) => setAnswers(pick(setup, answers, item.id, c))} />
                  ) : (
                    <FomodSteps
                      key={item.modId}
                      modId={item.modId}
                      title={mods.get(item.modId)?.title ?? item.modId}
                      preview={!!preview}
                      choice={info.answers.fomod?.[item.modId] ?? null}
                      onChange={(p) => setFomod((f) => ({ ...f, [item.modId]: p }))}
                    />
                  ),
                )}
              </div>
            ),
          }
        : {
            title: preview ? "Так игрок закончит мастер" : firstInstall ? "Всё готово к установке" : "Применить выбор",
            text: firstInstall
              ? "Сначала скачается основа сборки, затем выбранное. Прогресс будет на главном экране."
              : "Выбранное скачается, остальное выключится. Вернуть можно этим же мастером.",
            body: <Summary setup={setup} answers={answers} mods={mods} fomod={Object.keys(fomod)} />,
          };

  const cta = !last ? "Далее" : preview ? "Закрыть предпросмотр" : firstInstall ? "Установить сборку" : "Применить";

  return (
    <div className="fixed inset-0 z-50 overflow-hidden bg-bg text-fg select-none">
      <Scene picture={city} hidden={false} />
      <div className="pointer-events-none absolute inset-0 bg-black/70 backdrop-blur-[3px]" />

      <div className="absolute inset-0 flex flex-col">
        <div data-tauri-drag-region className="relative z-30 flex h-12 shrink-0 items-center gap-2 px-6">
          <AnimatePresence>
            {at > 0 && !busy && (
              <motion.button
                key="back"
                type="button"
                aria-label="Назад"
                onClick={() => setAt(at - 1)}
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
              {preview ? "Закрыть предпросмотр" : "Закрыть"}
            </Button>
          </div>
          <WindowControls />
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto px-8 pb-6">
          <AnimatePresence mode="popLayout" initial={false}>
            <motion.div key={at} {...BLUR_SWAP} className="mx-auto flex max-w-[1040px] flex-col pt-4">
              <h1 className="text-center text-[28px] leading-tight font-semibold tracking-tight">{content.title}</h1>
              {content.text && <p className="mx-auto mt-2 max-w-[620px] text-center text-[14px] leading-relaxed text-muted">{content.text}</p>}
              <div className="mt-8">{content.body}</div>
            </motion.div>
          </AnimatePresence>
        </div>

        <div className="relative z-20 shrink-0 bg-[linear-gradient(to_bottom,transparent,#000_40px)] px-8 pt-8 pb-7">
          <div className="mx-auto flex max-w-[600px] flex-col items-center text-center">
            <Dots count={steps.length} index={at} />
            {error && <ErrorBanner message={error} onDismiss={() => setError(null)} />}
            <Button
              variant="primary"
              className="mt-5 h-11 min-w-64 rounded-full px-8 text-[15px]"
              disabled={busy || !!fomodProblem}
              onClick={() => (last ? void finish() : setAt(at + 1))}
            >
              <AnimatePresence mode="popLayout" initial={false}>
                <motion.span key={cta} {...BLUR_SWAP}>
                  {cta}
                </motion.span>
              </AnimatePresence>
            </Button>
            <div className="mt-2.5 h-5 text-[13px] text-faint">{fomodProblem && "Выберите варианты в установщике мода"}</div>
          </div>
        </div>
      </div>
    </div>
  );
}

function Presets({ setup, answers, images, onPick }: { setup: Setup; answers: SetupAnswers; images: Record<string, string>; onPick: (a: SetupAnswers) => void }) {
  const active = presetOf(setup, answers);
  return (
    <div className={CARD_GRID}>
      {setup.presets!.map((p) => (
        <ChoiceCard
          key={p.name}
          title={p.name}
          description={p.description}
          image={p.image ? images[p.image] : null}
          radio
          picked={active === p.name}
          onPick={() => onPick(applyPreset(setup, answers, p))}
        />
      ))}
    </div>
  );
}

function QuestionView(props: {
  item: Extract<SetupItem, { kind: "question" }>;
  answers: SetupAnswers;
  images: Record<string, string>;
  mods: Map<string, ModInfo>;
  onPick: (choice: string) => void;
}) {
  const { item, answers, images, mods } = props;
  return (
    <section>
      <QuestionHeader title={item.title} description={item.description} hint={HINT[item.pick]} />
      <div className={CARD_GRID}>
        {item.choices.map((c) => (
          <ChoiceCard
            key={c.id}
            title={c.title}
            description={c.description}
            image={c.image ? images[c.image] : null}
            radio={item.pick === "one"}
            picked={answers[item.id]?.includes(c.id) ?? false}
            contents={c.mods.map((m) => mods.get(m)?.title ?? m)}
            onPick={() => props.onPick(c.id)}
          />
        ))}
      </div>
    </section>
  );
}

/** A FOMOD mod's installer steps as questions; every click is evaluated by the launcher. */
function FomodSteps(props: { modId: string; title: string; preview: boolean; choice: string | null; onChange: (p: FomodPick) => void }) {
  const [wizard, setWizard] = useState<FomodWizard | null>(null);
  const [state, setState] = useState<FomodState | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (props.preview) return;
    api
      .wizardFomod(props.modId, props.choice)
      .then((w) => {
        setWizard(w);
        setState(w.state);
      })
      .catch((e) => setError(String(e)));
  }, [props.modId]);

  if (props.preview) {
    return (
      <section className="rounded-2xl p-5 text-[13px] text-muted ring-1 ring-line">
        <SlidersHorizontal size={16} className="mb-2 text-faint" />
        Здесь игрок увидит шаги установщика «{props.title}» с картинками из него. Установщик доедет до игроков с выпуском.
      </section>
    );
  }
  if (error) return <p className="text-[13px] text-bad">{error}</p>;
  if (!wizard || !state) return <p className="text-[13px] text-muted">Загружаю установщик «{props.title}»…</p>;

  const click = async (step: number, group: number, plugin: number) => {
    const kind = state.kinds[step][group][plugin];
    const picks = fomodClick(wizard.outline.steps[step].groups[group].kind, kind, state.selection[step][group], plugin);
    if (!picks) return;
    const selection: FomodSelection = state.selection.map((sel, i) => (state.visible[i] ? sel : null));
    selection[step] = state.selection[step].map((g, i) => (i === group ? picks : g));
    try {
      const next = await api.wizardFomodEval(props.modId, selection);
      setState(next);
      props.onChange({ selection: next.selection.map((sel, i) => (next.visible[i] ? sel : null)), valid: next.valid.every(Boolean) });
    } catch (e) {
      setError(String(e));
    }
  };

  return (
    <div className="space-y-9">
      {wizard.outline.steps.map((s, si) =>
        !state.visible[si]
          ? null
          : s.groups.map((g, gi) => (
              <section key={`${si}-${gi}`}>
                <QuestionHeader
                  title={g.name || s.name}
                  description={`${props.title}${s.name && g.name ? ` · ${s.name}` : ""}`}
                  hint={g.kind === "exactlyOne" ? HINT.one : g.kind === "atMostOne" ? "Не больше одного" : g.kind === "all" ? "Ставится всё" : HINT.many}
                />
                <div className={CARD_GRID}>
                  {g.plugins.map((p, pi) => {
                    const kind = state.kinds[si][gi][pi];
                    return (
                      <ChoiceCard
                        key={pi}
                        title={p.name}
                        description={p.description}
                        image={p.image ? wizard.images[p.image] : null}
                        radio={g.kind === "exactlyOne" || g.kind === "atMostOne"}
                        picked={state.selection[si][gi].includes(pi)}
                        disabled={kind === "notUsable"}
                        badge={kind === "recommended" ? "Рекомендуется" : kind === "required" ? "Обязательно" : null}
                        onPick={() => void click(si, gi, pi)}
                      />
                    );
                  })}
                </div>
              </section>
            )),
      )}
    </div>
  );
}

function Summary({ setup, answers, mods, fomod }: { setup: Setup; answers: SetupAnswers; mods: Map<string, ModInfo>; fomod: string[] }) {
  const size = downloadSize([...mods].map(([id, m]) => ({ id, ...m })), chosenMods(setup, answers));
  return (
    <div className="mx-auto max-w-[620px] space-y-2">
      {questions(setup).map((q) => {
        const picked = q.choices.filter((c) => answers[q.id]?.includes(c.id)).map((c) => c.title);
        return <SummaryRow key={q.id} icon={<Check size={16} />} title={q.title} sub={picked.length ? picked.join(", ") : "Ничего"} />;
      })}
      {fomod.map((id) => (
        <SummaryRow key={id} icon={<SlidersHorizontal size={16} />} title={mods.get(id)?.title ?? id} sub="Свои варианты установки" />
      ))}
      <SummaryRow icon={<Download size={16} />} title={size > 0 ? `Выбранные моды займут ${formatBytes(size)}` : "Новых модов из мастера скачивать не нужно"} />
    </div>
  );
}

function SummaryRow({ icon, title, sub }: { icon: ReactNode; title: string; sub?: string }) {
  return (
    <div className="flex items-start gap-3 rounded-xl bg-white/[0.035] px-3.5 py-2.5 ring-1 ring-line backdrop-blur-md">
      <span className="mt-0.5 shrink-0 text-muted">{icon}</span>
      <span className="min-w-0 flex-1">
        <span className="block text-[13px] font-medium">{title}</span>
        {sub && <span className="mt-0.5 block text-[12px] text-muted">{sub}</span>}
      </span>
    </div>
  );
}
