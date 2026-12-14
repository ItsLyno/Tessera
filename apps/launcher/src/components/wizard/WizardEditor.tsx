import { ArrowDown, ArrowUp, Eye, Layers, Plus, Save, Sparkles, Trash2, X } from "lucide-react";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { api, type InstallWizard, type WizardItem, type WizardPage, type WizardPick, type WizardPreset } from "../../api";
import { plural } from "../../format";
import { useApp } from "../../store";
import { Button } from "../Button";
import { Checkbox } from "../Checkbox";
import { SegmentedGroup, SegmentedItem } from "../SegmentedControl";
import { draftProblems, unassigned, wizardMods } from "./model";

const EMPTY: InstallWizard = { pages: [], presets: [] };
const INPUT = "w-full rounded-control border border-input bg-input/32 px-3 py-1.5 text-[13px] outline-none focus:border-accent/64 focus:ring-2 focus:ring-accent/16";
const PICKS: [WizardPick, string][] = [
  ["any", "Любые"],
  ["one", "Ровно один"],
  ["atMostOne", "Не больше одного"],
];

type Mod = { id: string; title: string; folder: string };

export function WizardEditor() {
  const { build, userMods, run, previewWizard } = useApp();
  const [mods, setMods] = useState<Mod[]>([]);
  const [all, setAll] = useState<Mod[]>([]);
  const [fomodFolders, setFomodFolders] = useState<string[] | null>(null);
  const [saved, setSaved] = useState<InstallWizard | null>(null);
  const [draft, setDraft] = useState<InstallWizard>(EMPTY);

  useEffect(() => {
    void run(async () => {
      const [rows, loaded] = await Promise.all([api.authorMetadata(), api.authorWizard()]);
      const list = rows.map((r) => ({ id: r.metadata.id, title: r.metadata.title || r.folder, folder: r.folder }));
      setAll(list);
      setMods(list.filter((_, i) => !rows[i].metadata.core));
      setSaved(loaded ?? EMPTY);
      setDraft(loaded ?? EMPTY);
    });
    void run(async () => setFomodFolders(await api.authorFomodMods()));
  }, []);

  const titles = useMemo(() => new Map(mods.map((m) => [m.id, m.title])), [mods]);
  const free = unassigned(draft, mods.map((m) => m.id));
  const problems = draftProblems(draft);
  const dirty = saved !== null && JSON.stringify(saved) !== JSON.stringify(draft);
  const enabled = () => {
    const asked = new Set(wizardMods(draft));
    if (build) {
      return build.mods.flatMap((m) => (m.kind === "mod" && m.enabled && asked.has(m.id) ? [m.id] : []));
    }
    const byFolder = new Map(mods.map((m) => [m.folder, m.id]));
    return (userMods ?? []).flatMap((r) => {
      if (r.kind !== "mod" || !r.enabled) return [];
      const id = byFolder.get(r.name);
      return id && asked.has(id) ? [id] : [];
    });
  };

  const setPages = (pages: WizardPage[]) => setDraft({ ...draft, pages });
  const setPage = (i: number, page: WizardPage) => setPages(draft.pages.map((p, j) => (j === i ? page : p)));
  const movePage = (i: number, to: number) => {
    const pages = [...draft.pages];
    [pages[i], pages[to]] = [pages[to], pages[i]];
    setPages(pages);
  };
  const setPresets = (presets: WizardPreset[]) => setDraft({ ...draft, presets });
  const setFomod = (id: string, on: boolean) => {
    const rest = (draft.fomod ?? []).filter((m) => m !== id);
    setDraft({ ...draft, fomod: on ? [...rest, id] : rest });
  };
  const save = () =>
    run(async () => {
      await api.authorSaveWizard(draft);
      setSaved(draft);
    });

  if (saved === null) return null;

  return (
    <div className="space-y-4 px-5 pb-5">
      <p className="text-[13px] text-muted">
        Игрок проходит мастер перед установкой: выбирает необязательные моды, варианты из групп и готовые наборы. Невыбранные
        моды не скачиваются. Обязательные моды ставятся всегда и в мастер не попадают. Мастер уходит игрокам со следующим
        выпуском.
      </p>

      {draft.pages.map((page, i) => (
        <PageEditor
          key={i}
          index={i}
          page={page}
          titles={titles}
          free={free}
          onChange={(p) => setPage(i, p)}
          onMove={(to) => movePage(i, to)}
          last={i === draft.pages.length - 1}
          onRemove={() => setPages(draft.pages.filter((_, j) => j !== i))}
        />
      ))}
      <Button variant="ghost" onClick={() => setPages([...draft.pages, { title: "", items: [] }])}>
        <Plus size={15} />
        Страница
      </Button>

      <div className="space-y-2 border-t border-line pt-4">
        <div className="text-[13px] font-medium">Готовые наборы</div>
        <p className="text-[12px] text-faint">Набор запоминает, какие моды мастера сейчас включены у вас в MO2.</p>
        {(draft.presets ?? []).map((preset, i) => (
          <div key={i} className="flex items-center gap-2">
            <Sparkles size={14} className="shrink-0 text-muted" />
            <input aria-label="Название набора" className={`${INPUT} w-48`} value={preset.name} onChange={(e) => setPresets(draft.presets!.map((p, j) => (j === i ? { ...p, name: e.target.value } : p)))} />
            <input aria-label="Описание набора" placeholder="Описание" className={INPUT} value={preset.description ?? ""} onChange={(e) => setPresets(draft.presets!.map((p, j) => (j === i ? { ...p, description: e.target.value } : p)))} />
            <span className="shrink-0 font-mono text-[11px] text-muted">{preset.mods.length} {plural(preset.mods.length, "мод", "мода", "модов")}</span>
            <Button size="sm" variant="ghost" title="Записать моды мастера, включённые сейчас" onClick={() => setPresets(draft.presets!.map((p, j) => (j === i ? { ...p, mods: enabled() } : p)))}>
              Взять текущие
            </Button>
            <Button size="icon-sm" variant="ghost" aria-label="Удалить набор" onClick={() => setPresets(draft.presets!.filter((_, j) => j !== i))}>
              <Trash2 size={14} />
            </Button>
          </div>
        ))}
        <Button variant="ghost" disabled={draft.pages.length === 0} onClick={() => setPresets([...(draft.presets ?? []), { name: `Набор ${(draft.presets?.length ?? 0) + 1}`, mods: enabled() }])}>
          <Plus size={15} />
          Набор из включённых сейчас
        </Button>
      </div>

      <div className="space-y-2 border-t border-line pt-4">
        <div className="text-[13px] font-medium">Варианты FOMOD</div>
        <p className="text-[12px] text-faint">
          Отмеченный мод уйдёт игрокам архивом из downloads/, и игрок сам выберет варианты в его установщике. Ваш выбор
          будет выбором по умолчанию. Такой выпуск прочитают только лаунчеры с поддержкой этого.
        </p>
        {fomodFolders === null ? (
          <p className="text-[12px] text-faint">Ищу моды с установщиком…</p>
        ) : fomodFolders.length === 0 ? (
          <p className="text-[12px] text-faint">Ни один мод не установлен из архива с установщиком FOMOD.</p>
        ) : (
          all
            .filter((m) => fomodFolders.includes(m.folder))
            .map((m) => (
              <label key={m.id} className="flex items-center gap-2.5 text-[13px]">
                <Checkbox checked={draft.fomod?.includes(m.id) ?? false} onChange={(on) => setFomod(m.id, on)} />
                {m.title}
              </label>
            ))
        )}
      </div>

      {problems.length > 0 && (
        <ul className="space-y-0.5 text-[12px] text-warn">
          {problems.map((p) => (
            <li key={p}>{p}</li>
          ))}
        </ul>
      )}

      <div className="flex justify-end gap-2 border-t border-line pt-4">
        <Button disabled={draft.pages.length === 0 && !draft.fomod?.length} onClick={() => previewWizard(draft)}>
          <Eye size={15} />
          Посмотреть как игрок
        </Button>
        <Button variant="primary" disabled={!dirty} onClick={save}>
          <Save size={15} />
          {dirty ? "Сохранить" : "Сохранено"}
        </Button>
      </div>
    </div>
  );
}

function PageEditor(props: {
  index: number;
  page: WizardPage;
  titles: Map<string, string>;
  free: string[];
  last: boolean;
  onChange: (page: WizardPage) => void;
  onMove: (to: number) => void;
  onRemove: () => void;
}) {
  const { index, page, titles, free, onChange } = props;
  const setItems = (items: WizardItem[]) => onChange({ ...page, items });
  const setItem = (i: number, item: WizardItem) => setItems(page.items.map((it, j) => (j === i ? item : it)));
  return (
    <div className="space-y-2 rounded-xl bg-raised/40 p-3 ring-1 ring-line">
      <div className="flex items-center gap-2">
        <span className="w-5 shrink-0 text-center font-mono text-[12px] text-faint">{index + 1}</span>
        <input aria-label="Название страницы" placeholder="Название страницы, например «Графика»" className={INPUT} value={page.title} onChange={(e) => onChange({ ...page, title: e.target.value })} />
        <Button size="icon-sm" variant="ghost" aria-label="Выше" disabled={index === 0} onClick={() => props.onMove(index - 1)}>
          <ArrowUp size={14} />
        </Button>
        <Button size="icon-sm" variant="ghost" aria-label="Ниже" disabled={props.last} onClick={() => props.onMove(index + 1)}>
          <ArrowDown size={14} />
        </Button>
        <Button size="icon-sm" variant="ghost" aria-label="Удалить страницу" onClick={props.onRemove}>
          <Trash2 size={14} />
        </Button>
      </div>
      <div className="ml-7">
        <input aria-label="Описание страницы" placeholder="Пояснение для игрока (необязательно)" className={INPUT} value={page.description ?? ""} onChange={(e) => onChange({ ...page, description: e.target.value })} />
      </div>
      <div className="ml-7 space-y-1.5">
        {page.items.map((item, i) =>
          item.kind === "mod" ? (
            <Line key={i} onRemove={() => setItems(page.items.filter((_, j) => j !== i))}>
              {titles.get(item.id) ?? item.id}
            </Line>
          ) : (
            <GroupEditor key={i} group={item} titles={titles} free={free} onChange={(g) => setItem(i, g)} onRemove={() => setItems(page.items.filter((_, j) => j !== i))} />
          ),
        )}
        <div className="flex items-center gap-2 pt-1">
          <AddMod free={free} titles={titles} label="+ мод" onAdd={(id) => setItems([...page.items, { kind: "mod", id }])} />
          <Button size="sm" variant="ghost" onClick={() => setItems([...page.items, { kind: "group", title: "Новая группа", pick: "one", mods: [] }])}>
            <Layers size={14} />
            Группа
          </Button>
        </div>
      </div>
    </div>
  );
}

function GroupEditor(props: { group: Extract<WizardItem, { kind: "group" }>; titles: Map<string, string>; free: string[]; onChange: (g: Extract<WizardItem, { kind: "group" }>) => void; onRemove: () => void }) {
  const { group, titles, free, onChange } = props;
  return (
    <div className="space-y-2 rounded-lg bg-white/[0.02] p-2.5 ring-1 ring-line">
      <div className="flex items-center gap-2">
        <Layers size={14} className="shrink-0 text-muted" />
        <input aria-label="Название группы" className={INPUT} value={group.title} onChange={(e) => onChange({ ...group, title: e.target.value })} />
        <SegmentedGroup value={[group.pick]} onValueChange={(v) => v[0] && onChange({ ...group, pick: v[0] as WizardPick })} className="shrink-0">
          {PICKS.map(([value, label]) => (
            <SegmentedItem key={value} value={value}>
              {label}
            </SegmentedItem>
          ))}
        </SegmentedGroup>
        <Button size="icon-sm" variant="ghost" aria-label="Удалить группу" onClick={props.onRemove}>
          <Trash2 size={14} />
        </Button>
      </div>
      <input aria-label="Описание группы" placeholder="Пояснение (необязательно)" className={INPUT} value={group.description ?? ""} onChange={(e) => onChange({ ...group, description: e.target.value })} />
      <div className="flex flex-wrap items-center gap-1.5">
        {group.mods.map((id) => (
          <span key={id} className="inline-flex items-center gap-1 rounded-full bg-raised py-0.5 pr-1 pl-2.5 text-[12px]">
            {titles.get(id) ?? id}
            <button type="button" aria-label="Убрать из группы" className="rounded-full p-0.5 text-muted hover:text-fg" onClick={() => onChange({ ...group, mods: group.mods.filter((m) => m !== id) })}>
              <X size={12} />
            </button>
          </span>
        ))}
        <AddMod free={free} titles={titles} label="+ вариант" onAdd={(id) => onChange({ ...group, mods: [...group.mods, id] })} />
      </div>
    </div>
  );
}

function AddMod(props: { free: string[]; titles: Map<string, string>; label: string; onAdd: (id: string) => void }) {
  return (
    <select
      aria-label="Добавить мод"
      value=""
      disabled={props.free.length === 0}
      onChange={(e) => e.target.value && props.onAdd(e.target.value)}
      className="h-7 max-w-64 rounded-control border border-input bg-input/32 px-2 text-[12px] text-muted outline-none focus:border-accent/64 disabled:opacity-50"
    >
      <option value="">{props.free.length === 0 ? "Все моды уже в мастере" : props.label}</option>
      {props.free.map((id) => (
        <option key={id} value={id}>
          {props.titles.get(id) ?? id}
        </option>
      ))}
    </select>
  );
}

function Line({ children, onRemove }: { children: ReactNode; onRemove: () => void }) {
  return (
    <div className="flex items-center gap-2 rounded-lg px-2.5 py-1.5 text-[13px] ring-1 ring-line">
      <span className="min-w-0 flex-1 truncate">{children}</span>
      <button type="button" aria-label="Убрать" className="text-muted hover:text-fg" onClick={onRemove}>
        <X size={14} />
      </button>
    </div>
  );
}
