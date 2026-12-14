import { ArrowDown, ArrowUp, Check, Eye, Globe, ImagePlus, Lock, Pencil, Plus, Save, Search, SlidersHorizontal, Sparkles, Trash2, X } from "lucide-react";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { api, type Setup, type SetupChoice, type SetupItem, type SetupPage, type SetupPreset } from "../../api";
import { plural } from "../../format";
import { useApp } from "../../store";
import { Button } from "../Button";
import { SegmentedGroup, SegmentedItem } from "../SegmentedControl";
import { WindowControls } from "../Topbar";
import { CARD_GRID, Picture } from "./ChoiceCard";
import { shrinkImage } from "./image";
import { draftProblems, modUsage, nexusOf, pick, questions, resolve } from "./model";

type Question = Extract<SetupItem, { kind: "question" }>;
type Mod = { id: string; title: string; core: boolean; folder: string; nexus: { game: string; modId: number } | null };
type Section = { title: string; mods: Mod[] };
type Selected = { kind: "page"; page: number } | { kind: "preset"; preset: number };
type Target = { question: string; choice: string } | null;

const EMPTY: Setup = { pages: [], presets: [] };
const newId = (prefix: string) => `${prefix}-${Math.random().toString(36).slice(2, 8)}`;
const BARE = "w-full rounded-lg bg-transparent px-2 py-1 outline-none ring-1 ring-transparent hover:ring-line focus:bg-input/32 focus:ring-accent/50 placeholder:text-faint";

/** The section on the release page: what the draft has and the way into the editor. */
export function WizardEditor() {
  const { run } = useApp();
  const [draft, setDraft] = useState<Setup | null>(null);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    void run(async () => setDraft((await api.authorWizard()) ?? EMPTY));
  }, [open]);
  if (!draft) return null;
  const count = questions(draft).length;
  const fomod = draft.pages.flatMap((p) => p.items).filter((i) => i.kind === "fomod").length;
  const problems = draftProblems(draft);
  return (
    <div className="space-y-3 px-5 pb-5">
      <p className="text-[13px] text-muted">
        Игрок проходит мастер перед установкой: отвечает на вопросы («Погода», «Тело персонажа»), выбирая варианты с картинками.
        Вариант включает свои моды, невыбранные не скачиваются. Шаги установщиков FOMOD тоже можно показать вопросами.
        Мастер уходит игрокам со следующим выпуском.
      </p>
      <div className="flex items-center gap-3">
        <span className="flex-1 text-[13px]">
          {draft.pages.length === 0
            ? "Мастера пока нет."
            : `${draft.pages.length} ${plural(draft.pages.length, "страница", "страницы", "страниц")}, ${count} ${plural(count, "вопрос", "вопроса", "вопросов")}${fomod ? `, ${fomod} FOMOD` : ""}, ${draft.presets?.length ?? 0} ${plural(draft.presets?.length ?? 0, "набор", "набора", "наборов")}`}
          {problems.length > 0 && <span className="ml-2 text-warn">· {problems.length} {plural(problems.length, "замечание", "замечания", "замечаний")}</span>}
        </span>
        <Button variant="primary" onClick={() => setOpen(true)}>
          <Pencil size={15} />
          {draft.pages.length === 0 ? "Создать мастер" : "Открыть редактор"}
        </Button>
      </div>
      {open && createPortal(<SetupEditor onClose={() => setOpen(false)} />, document.body)}
    </div>
  );
}

function useBuildMods(): { sections: Section[]; byId: Map<string, Mod>; fomod: Mod[] } {
  const { build, userMods, run } = useApp();
  const [rows, setRows] = useState<Awaited<ReturnType<typeof api.authorMetadata>>>([]);
  const [fomodFolders, setFomodFolders] = useState<string[]>([]);
  useEffect(() => {
    void run(async () => setRows(await api.authorMetadata()));
    void run(async () => setFomodFolders(await api.authorFomodMods()));
  }, []);
  return useMemo(() => {
    const byFolder = new Map(rows.map((r) => [r.folder, r]));
    const mod = (folder: string, url: string | null): Mod | null => {
      const r = byFolder.get(folder);
      return r ? { id: r.metadata.id, title: r.metadata.title || folder, core: r.metadata.core, folder, nexus: nexusOf(url) } : null;
    };
    const sections: Section[] = [];
    const add = (m: Mod | null) => {
      if (!m) return;
      if (sections.length === 0) sections.push({ title: "Без раздела", mods: [] });
      sections[sections.length - 1].mods.push(m);
    };
    if (build) {
      for (const r of build.mods) r.kind === "separator" ? sections.push({ title: r.title, mods: [] }) : add(mod(r.name, r.nexusUrl));
    } else {
      for (const r of userMods ?? []) r.kind === "separator" ? sections.push({ title: r.title, mods: [] }) : add(mod(r.name, r.nexusUrl));
    }
    const all = sections.flatMap((s) => s.mods);
    return { sections: sections.filter((s) => s.mods.length > 0), byId: new Map(all.map((m) => [m.id, m])), fomod: all.filter((m) => fomodFolders.includes(m.folder)) };
  }, [rows, build, userMods, fomodFolders]);
}

/** The editor: the player's wizard with everything editable in place, the build's mods on the right. */
function SetupEditor({ onClose }: { onClose: () => void }) {
  const { run, previewWizard } = useApp();
  const mods = useBuildMods();
  const [saved, setSaved] = useState<Setup | null>(null);
  const [draft, setDraft] = useState<Setup>(EMPTY);
  const [images, setImages] = useState<Record<string, string>>({});
  const [selected, setSelected] = useState<Selected>({ kind: "page", page: 0 });
  const [target, setTarget] = useState<Target>(null);

  useEffect(() => {
    void run(async () => {
      const [loaded, pictures] = await Promise.all([api.authorWizard(), api.authorSetupImages()]);
      setSaved(loaded ?? EMPTY);
      setDraft(loaded ?? EMPTY);
      setImages(pictures);
    });
  }, []);

  const dirty = saved !== null && JSON.stringify(saved) !== JSON.stringify(draft);
  const problems = draftProblems(draft);
  const setPages = (pages: SetupPage[]) => setDraft((d) => ({ ...d, pages }));
  const setPresets = (presets: SetupPreset[]) => setDraft((d) => ({ ...d, presets }));
  const save = () =>
    run(async () => {
      await api.authorSaveWizard(draft);
      setSaved(draft);
    });
  const addImage = async (from: "file" | { game: string; modId: number }): Promise<string | null> => {
    let source: string;
    if (from === "file") {
      const path = await api.pickImage();
      if (!path) return null;
      source = await api.authorSetupReadImage(path);
    } else {
      source = await api.authorSetupNexusImage(from.game, from.modId);
    }
    const small = await shrinkImage(source);
    const name = await api.authorSetupSaveImage(small);
    setImages((i) => ({ ...i, [name]: small }));
    return name;
  };
  const picture: PictureTools = {
    images,
    add: async (from) => {
      try {
        return (await addImage(from)) ?? undefined;
      } catch (e) {
        useApp.setState({ error: String(e) });
      }
    },
  };

  const page = selected.kind === "page" ? draft.pages[selected.page] : undefined;
  const preset = selected.kind === "preset" ? draft.presets?.[selected.preset] : undefined;
  const editQuestion = (id: string, f: (q: Question) => Question) =>
    setPages(draft.pages.map((p) => ({ ...p, items: p.items.map((i) => (i.kind === "question" && i.id === id ? f(i) : i)) })));
  const targetChoice = target && questions(draft).find((q) => q.id === target.question)?.choices.find((c) => c.id === target.choice);
  const toggleMod = (id: string) => {
    if (!target || !targetChoice) return;
    editQuestion(target.question, (q) => ({
      ...q,
      choices: q.choices.map((c) => (c.id !== target.choice ? c : { ...c, mods: c.mods.includes(id) ? c.mods.filter((m) => m !== id) : [...c.mods, id] })),
    }));
  };
  const preview = () => previewWizard({ setup: draft, titles: Object.fromEntries([...mods.byId].map(([id, m]) => [id, m.title])) });

  return (
    <div className="fixed inset-0 z-40 flex flex-col bg-bg text-fg">
      <div data-tauri-drag-region className="flex h-12 shrink-0 items-center gap-2 border-b border-line px-4">
        <SlidersHorizontal size={16} className="text-muted" />
        <span className="text-[14px] font-semibold">Мастер установки</span>
        {problems.length > 0 && (
          <span title={problems.join("\n")} className="rounded-full bg-warn/15 px-2 py-0.5 text-[11px] text-warn">
            {problems.length} {plural(problems.length, "замечание", "замечания", "замечаний")}
          </span>
        )}
        <div data-tauri-drag-region className="h-full flex-1" />
        <Button variant="ghost" disabled={draft.pages.length === 0} onClick={preview}>
          <Eye size={15} />
          Как увидит игрок
        </Button>
        <Button variant="primary" disabled={!dirty} onClick={save}>
          <Save size={15} />
          {dirty ? "Сохранить" : "Сохранено"}
        </Button>
        <Button variant="ghost" onClick={onClose}>
          {dirty ? "Закрыть без сохранения" : "Закрыть"}
        </Button>
        <WindowControls />
      </div>

      <div className="flex min-h-0 flex-1">
        <aside className="w-56 shrink-0 space-y-5 overflow-y-auto border-r border-line p-3">
          <Nav
            title="Страницы"
            items={draft.pages.map((p, i) => p.title || `Страница ${i + 1}`)}
            active={selected.kind === "page" ? selected.page : -1}
            onSelect={(i) => setSelected({ kind: "page", page: i })}
            addLabel="Страница"
            onAdd={() => {
              setPages([...draft.pages, { title: "", items: [] }]);
              setSelected({ kind: "page", page: draft.pages.length });
            }}
          />
          <Nav
            title="Готовые наборы"
            items={(draft.presets ?? []).map((p) => p.name)}
            active={selected.kind === "preset" ? selected.preset : -1}
            onSelect={(i) => setSelected({ kind: "preset", preset: i })}
            addLabel="Набор"
            onAdd={() => {
              setPresets([...(draft.presets ?? []), { name: `Набор ${(draft.presets?.length ?? 0) + 1}`, answers: resolve(draft, {}) }]);
              setSelected({ kind: "preset", preset: draft.presets?.length ?? 0 });
            }}
          />
        </aside>

        <main className="min-w-0 flex-1 overflow-y-auto px-8 py-6">
          <div className="mx-auto max-w-[980px]">
            {page && (
              <PageEditor
                key={selected.kind === "page" ? selected.page : -1}
                page={page}
                mods={mods}
                target={target}
                picture={picture}
                onTarget={setTarget}
                onChange={(p) => setPages(draft.pages.map((x, i) => (selected.kind === "page" && i === selected.page ? p : x)))}
                onMove={(d) => {
                  if (selected.kind !== "page") return;
                  const to = selected.page + d;
                  if (to < 0 || to >= draft.pages.length) return;
                  const pages = [...draft.pages];
                  [pages[selected.page], pages[to]] = [pages[to], pages[selected.page]];
                  setPages(pages);
                  setSelected({ kind: "page", page: to });
                }}
                onRemove={() => {
                  setPages(draft.pages.filter((_, i) => selected.kind !== "page" || i !== selected.page));
                  setSelected({ kind: "page", page: 0 });
                }}
              />
            )}
            {preset && (
              <PresetEditor
                setup={draft}
                preset={preset}
                picture={picture}
                onChange={(p) => setPresets(draft.presets!.map((x, i) => (selected.kind === "preset" && i === selected.preset ? p : x)))}
                onRemove={() => {
                  setPresets(draft.presets!.filter((_, i) => selected.kind !== "preset" || i !== selected.preset));
                  setSelected({ kind: "page", page: 0 });
                }}
              />
            )}
            {!page && !preset && (
              <div className="py-24 text-center text-[14px] text-muted">
                Начните со страницы: «+ Страница» слева. На странице задайте вопросы, например «Погода», и варианты ответа с картинками.
              </div>
            )}
          </div>
        </main>

        <ModsPanel mods={mods} setup={draft} target={targetChoice ? { ...target!, title: targetChoice.title, picked: targetChoice.mods } : null} onToggle={toggleMod} />
      </div>
    </div>
  );
}

type PictureTools = { images: Record<string, string>; add: (from: "file" | { game: string; modId: number }) => Promise<string | undefined> };

function Nav(props: { title: string; items: string[]; active: number; onSelect: (i: number) => void; addLabel: string; onAdd: () => void }) {
  return (
    <div>
      <div className="mb-1.5 px-2 text-[11px] font-medium tracking-wide text-faint uppercase">{props.title}</div>
      {props.items.map((title, i) => (
        <button
          key={i}
          type="button"
          onClick={() => props.onSelect(i)}
          className={`block w-full truncate rounded-lg px-2 py-1.5 text-left text-[13px] ${i === props.active ? "bg-raised text-fg" : "text-muted hover:bg-raised/60 hover:text-fg"}`}
        >
          {title}
        </button>
      ))}
      <button type="button" onClick={props.onAdd} className="mt-1 flex items-center gap-1.5 rounded-lg px-2 py-1.5 text-[13px] text-faint hover:text-fg">
        <Plus size={14} />
        {props.addLabel}
      </button>
    </div>
  );
}

function PageEditor(props: {
  page: SetupPage;
  mods: ReturnType<typeof useBuildMods>;
  target: Target;
  picture: PictureTools;
  onTarget: (t: Target) => void;
  onChange: (p: SetupPage) => void;
  onMove: (delta: number) => void;
  onRemove: () => void;
}) {
  const { page, mods, onChange } = props;
  const setItems = (items: SetupItem[]) => onChange({ ...page, items });
  const moveItem = (i: number, d: number) => {
    const to = i + d;
    if (to < 0 || to >= page.items.length) return;
    const items = [...page.items];
    [items[i], items[to]] = [items[to], items[i]];
    setItems(items);
  };
  const onPage = new Set(page.items.flatMap((i) => (i.kind === "fomod" ? [i.modId] : [])));
  return (
    <div>
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1">
          <input value={page.title} placeholder="Название страницы, например «Графика»" onChange={(e) => onChange({ ...page, title: e.target.value })} className={`${BARE} text-[26px] font-semibold`} />
          <input value={page.description ?? ""} placeholder="Пояснение для игрока (необязательно)" onChange={(e) => onChange({ ...page, description: e.target.value })} className={`${BARE} mt-1 text-[14px] text-muted`} />
        </div>
        <IconButton label="Страницу выше" onClick={() => props.onMove(-1)}><ArrowUp size={15} /></IconButton>
        <IconButton label="Страницу ниже" onClick={() => props.onMove(1)}><ArrowDown size={15} /></IconButton>
        <IconButton label="Удалить страницу" onClick={props.onRemove}><Trash2 size={15} /></IconButton>
      </div>

      <div className="mt-8 space-y-10">
        {page.items.map((item, i) => (
          <div key={item.kind === "question" ? item.id : item.modId} className="group/item relative">
            <div className="absolute top-0 -right-1 z-10 flex gap-0.5">
              <IconButton label="Выше" onClick={() => moveItem(i, -1)}><ArrowUp size={14} /></IconButton>
              <IconButton label="Ниже" onClick={() => moveItem(i, 1)}><ArrowDown size={14} /></IconButton>
              <IconButton label="Удалить" onClick={() => setItems(page.items.filter((_, j) => j !== i))}><Trash2 size={14} /></IconButton>
            </div>
            {item.kind === "question" ? (
              <QuestionEditor
                question={item}
                mods={mods}
                target={props.target}
                picture={props.picture}
                onTarget={props.onTarget}
                onChange={(q) => setItems(page.items.map((x, j) => (j === i ? q : x)))}
              />
            ) : (
              <div className="rounded-2xl p-5 ring-1 ring-line">
                <div className="flex items-center gap-2 text-[15px] font-semibold">
                  <SlidersHorizontal size={16} className="text-muted" />
                  Шаги установщика «{mods.byId.get(item.modId)?.title ?? item.modId}»
                </div>
                <p className="mt-1 pr-24 text-[13px] text-muted">
                  Игрок увидит шаги FOMOD этого мода вопросами с картинками из установщика. Ваш выбор при установке — выбор по умолчанию.
                  Мод уйдёт игрокам архивом из downloads/.
                </p>
              </div>
            )}
          </div>
        ))}
      </div>

      <div className="mt-8 flex flex-wrap items-center gap-2 border-t border-line pt-5">
        <Button
          onClick={() => {
            const q: Question = {
              kind: "question",
              id: newId("q"),
              title: "Новый вопрос",
              pick: "one",
              choices: [
                { id: newId("c"), title: "Вариант 1", mods: [], default: true },
                { id: newId("c"), title: "Вариант 2", mods: [] },
              ],
            };
            setItems([...page.items, q]);
            props.onTarget({ question: q.id, choice: q.choices[0].id });
          }}
        >
          <Plus size={15} />
          Вопрос
        </Button>
        <select
          value=""
          aria-label="Шаги установщика мода"
          disabled={mods.fomod.length === 0}
          onChange={(e) => e.target.value && setItems([...page.items, { kind: "fomod", modId: e.target.value }])}
          className="h-8 rounded-control border border-input bg-input/32 px-2 text-[13px] text-muted outline-none disabled:opacity-50"
        >
          <option value="">{mods.fomod.length === 0 ? "Нет модов с установщиком FOMOD" : "+ Шаги установщика мода…"}</option>
          {mods.fomod.filter((m) => !onPage.has(m.id)).map((m) => (
            <option key={m.id} value={m.id}>
              {m.title}
            </option>
          ))}
        </select>
      </div>
    </div>
  );
}

function QuestionEditor(props: {
  question: Question;
  mods: ReturnType<typeof useBuildMods>;
  target: Target;
  picture: PictureTools;
  onTarget: (t: Target) => void;
  onChange: (q: Question) => void;
}) {
  const { question: q, mods, target, onChange } = props;
  const setChoice = (id: string, c: SetupChoice) => onChange({ ...q, choices: q.choices.map((x) => (x.id === id ? c : x)) });
  return (
    <section>
      <div className="flex items-start gap-3 pr-24">
        <div className="min-w-0 flex-1">
          <input value={q.title} placeholder="Вопрос, например «Погода»" onChange={(e) => onChange({ ...q, title: e.target.value })} className={`${BARE} text-[17px] font-semibold`} />
          <input value={q.description ?? ""} placeholder="Пояснение (необязательно)" onChange={(e) => onChange({ ...q, description: e.target.value })} className={`${BARE} text-[13px] text-muted`} />
        </div>
        <SegmentedGroup value={[q.pick]} onValueChange={(v) => v[0] && onChange({ ...q, pick: v[0] as Question["pick"] })} className="mt-1 shrink-0">
          <SegmentedItem value="one">Один вариант</SegmentedItem>
          <SegmentedItem value="many">Несколько</SegmentedItem>
        </SegmentedGroup>
      </div>
      <div className={`mt-3 ${CARD_GRID}`}>
        {q.choices.map((c) => (
          <ChoiceEditor
            key={c.id}
            choice={c}
            radio={q.pick === "one"}
            mods={mods}
            picture={props.picture}
            active={target?.question === q.id && target.choice === c.id}
            onSelect={() => props.onTarget({ question: q.id, choice: c.id })}
            onChange={(next) =>
              q.pick === "one" && next.default && !c.default
                ? onChange({ ...q, choices: q.choices.map((x) => (x.id === c.id ? next : { ...x, default: false })) })
                : setChoice(c.id, next)
            }
            onRemove={() => onChange({ ...q, choices: q.choices.filter((x) => x.id !== c.id) })}
          />
        ))}
        <button
          type="button"
          onClick={() => {
            const id = newId("c");
            onChange({ ...q, choices: [...q.choices, { id, title: `Вариант ${q.choices.length + 1}`, mods: [] }] });
            props.onTarget({ question: q.id, choice: id });
          }}
          className="flex min-h-48 flex-col items-center justify-center gap-2 rounded-2xl text-[13px] text-faint ring-1 ring-line ring-inset hover:bg-white/[0.03] hover:text-fg"
        >
          <Plus size={20} />
          Вариант
        </button>
      </div>
    </section>
  );
}

function ChoiceEditor(props: {
  choice: SetupChoice;
  radio: boolean;
  mods: ReturnType<typeof useBuildMods>;
  picture: PictureTools;
  active: boolean;
  onSelect: () => void;
  onChange: (c: SetupChoice) => void;
  onRemove: () => void;
}) {
  const { choice: c, mods, picture, active, onChange } = props;
  const nexus = c.mods.map((id) => mods.byId.get(id)).find((m) => m?.nexus);
  const setImage = async (from: "file" | { game: string; modId: number }) => {
    const name = await picture.add(from);
    if (name) onChange({ ...c, image: name });
  };
  return (
    <div
      onClick={props.onSelect}
      className={`relative flex min-w-0 flex-col overflow-hidden rounded-2xl bg-white/[0.035] ring-1 transition-shadow ${active ? "ring-2 ring-accent" : "ring-line hover:ring-white/25"}`}
    >
      <Picture src={c.image ? picture.images[c.image] : null} title={c.title}>
        <div className="absolute inset-x-0 bottom-0 flex flex-wrap gap-1.5 bg-gradient-to-t from-black/80 to-transparent p-2 pt-6">
          <Button size="sm" onClick={() => void setImage("file")}>
            <ImagePlus size={13} />
            Картинка
          </Button>
          {nexus?.nexus && (
            <Button size="sm" title={`Главная картинка «${nexus.title}» с Nexus`} onClick={() => void setImage(nexus.nexus!)}>
              <Globe size={13} />
              С Nexus
            </Button>
          )}
          {c.image && (
            <Button size="icon-sm" aria-label="Убрать картинку" onClick={() => onChange({ ...c, image: null })}>
              <X size={13} />
            </Button>
          )}
        </div>
      </Picture>
      <div className="flex flex-1 flex-col gap-1 p-2">
        <input value={c.title} placeholder="Название варианта" onChange={(e) => onChange({ ...c, title: e.target.value })} className={`${BARE} text-[14px] font-semibold`} />
        <textarea
          value={c.description ?? ""}
          rows={2}
          placeholder="Что даёт этот вариант"
          onChange={(e) => onChange({ ...c, description: e.target.value })}
          className={`${BARE} resize-none text-[12px] text-muted`}
        />
        <div className="flex flex-wrap gap-1 px-1">
          {c.mods.length === 0 && <span className="text-[11px] text-faint">{active ? "Щёлкайте моды справа, чтобы добавить" : "Ничего не ставит"}</span>}
          {c.mods.map((id) => (
            <span key={id} className="inline-flex max-w-full items-center gap-1 rounded-full bg-raised py-0.5 pr-1 pl-2 text-[11px]">
              <span className="truncate">{mods.byId.get(id)?.title ?? id}</span>
              <button type="button" aria-label="Убрать мод" className="text-muted hover:text-fg" onClick={() => onChange({ ...c, mods: c.mods.filter((m) => m !== id) })}>
                <X size={11} />
              </button>
            </span>
          ))}
        </div>
        <div className="mt-auto flex items-center gap-2 px-1 pt-1">
          <label className="flex flex-1 items-center gap-1.5 text-[11px] text-muted" onClick={(e) => e.stopPropagation()}>
            <input type="checkbox" checked={!!c.default} onChange={(e) => onChange({ ...c, default: e.target.checked })} className="accent-[var(--color-accent)]" />
            По умолчанию
          </label>
          <IconButton label="Удалить вариант" onClick={props.onRemove}><Trash2 size={13} /></IconButton>
        </div>
      </div>
    </div>
  );
}

function PresetEditor(props: { setup: Setup; preset: SetupPreset; picture: PictureTools; onChange: (p: SetupPreset) => void; onRemove: () => void }) {
  const { setup, preset, picture, onChange } = props;
  const answers = resolve(setup, preset.answers);
  const setImage = async () => {
    const name = await picture.add("file");
    if (name) onChange({ ...preset, image: name });
  };
  return (
    <div>
      <div className="flex items-start gap-4">
        <div className="w-72 shrink-0 overflow-hidden rounded-2xl ring-1 ring-line">
          <Picture src={preset.image ? picture.images[preset.image] : null} title={preset.name}>
            <div className="absolute inset-x-0 bottom-0 flex gap-1.5 bg-gradient-to-t from-black/80 to-transparent p-2 pt-6">
              <Button size="sm" onClick={() => void setImage()}>
                <ImagePlus size={13} />
                Картинка
              </Button>
            </div>
          </Picture>
        </div>
        <div className="min-w-0 flex-1">
          <input value={preset.name} placeholder="Название набора" onChange={(e) => onChange({ ...preset, name: e.target.value })} className={`${BARE} text-[24px] font-semibold`} />
          <input value={preset.description ?? ""} placeholder="Для кого этот набор" onChange={(e) => onChange({ ...preset, description: e.target.value })} className={`${BARE} mt-1 text-[14px] text-muted`} />
          <p className="mt-3 px-2 text-[12px] text-faint">
            <Sparkles size={12} className="mr-1 inline" />
            Игрок выбирает набор на первом шаге мастера, дальше может поправить ответы.
          </p>
        </div>
        <IconButton label="Удалить набор" onClick={props.onRemove}><Trash2 size={15} /></IconButton>
      </div>
      <div className="mt-8 space-y-5">
        {questions(setup).map((q) => (
          <div key={q.id}>
            <div className="mb-2 text-[14px] font-medium">{q.title}</div>
            <div className="flex flex-wrap gap-1.5">
              {q.choices.map((c) => {
                const on = answers[q.id]?.includes(c.id);
                return (
                  <button
                    key={c.id}
                    type="button"
                    onClick={() => onChange({ ...preset, answers: pick(setup, answers, q.id, c.id) })}
                    className={`flex items-center gap-1.5 rounded-full px-3 py-1 text-[13px] ring-1 ${on ? "bg-accent/12 text-fg ring-accent" : "text-muted ring-line hover:text-fg"}`}
                  >
                    {on && <Check size={13} />}
                    {c.title}
                  </button>
                );
              })}
            </div>
          </div>
        ))}
        {questions(setup).length === 0 && <p className="text-[13px] text-muted">Сначала добавьте вопросы на страницы.</p>}
      </div>
    </div>
  );
}

function ModsPanel(props: {
  mods: ReturnType<typeof useBuildMods>;
  setup: Setup;
  target: { title: string; picked: string[] } | null;
  onToggle: (id: string) => void;
}) {
  const { mods, target } = props;
  const [query, setQuery] = useState("");
  const usage = modUsage(props.setup);
  const q = query.trim().toLowerCase();
  return (
    <aside className="flex w-80 shrink-0 flex-col border-l border-line">
      <div className="space-y-2 border-b border-line p-3">
        <div className="text-[13px]">
          {target ? (
            <>
              Моды варианта <span className="font-semibold">«{target.title}»</span>
              <div className="text-[11px] text-faint">Щёлкните мод, чтобы добавить или убрать</div>
            </>
          ) : (
            <span className="text-muted">Выберите вариант слева, чтобы добавлять в него моды</span>
          )}
        </div>
        <label className="relative block">
          <Search size={14} className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-faint" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Поиск мода"
            className="h-8 w-full rounded-control border border-input bg-input/32 pr-2 pl-8 text-[13px] outline-none focus:border-accent/64"
          />
        </label>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto p-2">
        {mods.sections.map((s) => {
          const shown = s.mods.filter((m) => !q || m.title.toLowerCase().includes(q));
          if (shown.length === 0) return null;
          return (
            <div key={s.title} className="mb-3">
              <div className="px-2 pb-1 text-[11px] font-medium tracking-wide text-faint uppercase">{s.title}</div>
              {shown.map((m) => {
                const on = target?.picked.includes(m.id) ?? false;
                const used = usage.get(m.id);
                return (
                  <button
                    key={m.id}
                    type="button"
                    disabled={!target || m.core}
                    title={m.core ? "Обязательный мод: ставится всегда" : used?.join("\n")}
                    onClick={() => props.onToggle(m.id)}
                    className={`flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-[13px] ${on ? "bg-accent/12" : "hover:bg-raised/60"} disabled:cursor-default disabled:hover:bg-transparent`}
                  >
                    <span className={`flex size-4 shrink-0 items-center justify-center rounded ${on ? "bg-accent text-accent-fg" : "ring-1 ring-line"}`}>
                      {m.core ? <Lock size={10} className="text-faint" /> : on && <Check size={11} strokeWidth={3} />}
                    </span>
                    <span className={`min-w-0 flex-1 truncate ${m.core ? "text-faint" : ""}`}>{m.title}</span>
                    {used && !on && <span className="shrink-0 text-[10px] text-faint">в мастере</span>}
                  </button>
                );
              })}
            </div>
          );
        })}
      </div>
    </aside>
  );
}

function IconButton({ label, onClick, children }: { label: string; onClick: () => void; children: ReactNode }) {
  return (
    <Button
      size="icon-sm"
      variant="ghost"
      aria-label={label}
      title={label}
      onClick={(e) => {
        e.stopPropagation();
        onClick();
      }}
    >
      {children}
    </Button>
  );
}

