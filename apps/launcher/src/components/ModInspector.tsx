import { ExternalLink, FolderOpen, Layers, MoreHorizontal, X } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import type { CatalogDetails, Need } from "../api";
import { nexusModRef } from "../catalog";
import type { ModView, Tone } from "../modInspector";
import { cachedNexusDetails, loadNexusDetails } from "../nexusDetails";
import { Button } from "./Button";
import { Skeleton } from "./Skeleton";

const NEXUS_DELAY_MS = 250;

const toneClass: Record<Tone, string> = { ok: "text-ok", warn: "text-warn", muted: "text-muted" };

export function ModInspector(props: {
  view: ModView;
  installed: boolean;
  needs: Need[];
  onClose: () => void;
  onMenu: (x: number, y: number) => void;
  onFolder: () => void;
  onConflicts: () => void;
  onOpenUrl: (url: string) => void;
}) {
  const { view } = props;
  const nexus = nexusModRef(view.nexusUrl);
  const details = useNexusDetails(nexus);
  const info = details === "failed" ? null : details?.modInfo ?? null;
  const author = view.author ?? info?.author ?? null;
  const description = view.description ?? info?.summary ?? null;

  return (
    <aside aria-label="О моде" className="flex w-[22rem] shrink-0 flex-col border-t border-l border-line bg-bg">
      <div className="flex h-9 shrink-0 items-center justify-between border-b border-line pr-2 pl-5">
        <span className="label">О моде</span>
        <div className="flex items-center gap-0.5">
          <Button
            variant="ghost"
            size="icon-sm"
            title="Действия с модом"
            aria-haspopup="menu"
            onClick={(e) => {
              const r = e.currentTarget.getBoundingClientRect();
              props.onMenu(r.right, r.bottom + 4);
            }}
          >
            <MoreHorizontal size={16} />
          </Button>
          <Button variant="ghost" size="icon-sm" title="Закрыть (Esc)" aria-label="Закрыть" onClick={props.onClose}>
            <X size={16} />
          </Button>
        </div>
      </div>

      <div className="min-h-0 flex-1 space-y-5 overflow-y-auto px-5 py-4">
        {nexus &&
          (info?.picture ? (
            <img src={info.picture} alt="" decoding="async" className="aspect-video w-full rounded-lg border border-line bg-raised object-cover" />
          ) : details === null ? (
            <Skeleton shape="card" className="aspect-video w-full" />
          ) : null)}

        <div>
          <h2 className="text-[17px] leading-snug font-semibold break-words">{view.title}</h2>
          {(author || nexus) && (
            <p className="mt-1 text-[12px] text-muted">
              {[author, nexus && `Nexus #${nexus.modId}`].filter(Boolean).join(" · ")}
            </p>
          )}
        </div>

        <dl className="grid grid-cols-[6.5rem_minmax(0,1fr)] gap-x-3 gap-y-2 text-[13px]">
          {view.facts.map((f) => (
            <FactRow key={f.label} label={f.label} value={f.value} tone={f.tone} />
          ))}
        </dl>

        {view.requires.length > 0 && (
          <Group title="Требует">
            {view.requires.map((r) => (
              <Line key={r.title} ok={r.ok} note={r.ok ? null : "не включён"}>
                {r.title}
              </Line>
            ))}
          </Group>
        )}

        {props.needs.length > 0 && (
          <Group title="Требования на Nexus">
            {props.needs.map((n) => (
              <Line key={n.url} ok={false} note={n.disabled ? "выключен" : "не установлен"}>
                <button type="button" title={n.notes || n.url} onClick={() => props.onOpenUrl(n.url)} className="truncate hover:text-accent hover:underline">
                  {n.name}
                </button>
              </Line>
            ))}
          </Group>
        )}

        {view.requiredBy.length > 0 && (
          <Group title="Нужен модам">
            <p className="text-[13px] text-fg">{view.requiredBy.join(", ")}</p>
          </Group>
        )}

        {description && (
          <Group title="Описание">
            <p className="text-[13px] leading-relaxed whitespace-pre-line text-muted">{description}</p>
          </Group>
        )}
      </div>

      <div className="flex shrink-0 items-center gap-2 border-t border-line px-4 py-3">
        <Button size="sm" disabled={!props.installed} onClick={props.onFolder}>
          <FolderOpen size={14} />
          Папка
        </Button>
        {view.nexusUrl && (
          <Button size="sm" onClick={() => props.onOpenUrl(view.nexusUrl!)}>
            <ExternalLink size={14} />
            Nexus
          </Button>
        )}
        <Button size="sm" variant="ghost" disabled={!props.installed} onClick={props.onConflicts} title="Какие файлы этого мода заменяют другие моды и наоборот">
          <Layers size={14} />
          Конфликты
        </Button>
      </div>
    </aside>
  );
}

function useNexusDetails(ref: { game: string; modId: number } | null): CatalogDetails | "failed" | null {
  const key = ref ? `${ref.game}:${ref.modId}` : null;
  const [state, setState] = useState<{ key: string | null; details: CatalogDetails | "failed" | null }>(() => ({
    key,
    details: ref ? cachedNexusDetails(ref.game, ref.modId) : null,
  }));

  useEffect(() => {
    if (!ref) return;
    const cached = cachedNexusDetails(ref.game, ref.modId);
    if (cached) {
      setState({ key, details: cached });
      return;
    }
    setState({ key, details: null });
    let cancelled = false;
    const timer = setTimeout(() => {
      loadNexusDetails(ref.game, ref.modId).then(
        (details) => !cancelled && setState({ key, details }),
        () => !cancelled && setState({ key, details: "failed" }),
      );
    }, NEXUS_DELAY_MS);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [key]);

  return state.key === key ? state.details : null;
}

function FactRow({ label, value, tone }: { label: string; value: string; tone?: Tone }) {
  return (
    <>
      <dt className="text-muted">{label}</dt>
      <dd className={`min-w-0 break-words ${tone ? toneClass[tone] : "text-fg"}`}>{value}</dd>
    </>
  );
}

function Group({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="space-y-2">
      <h3 className="text-[12px] font-medium text-faint">{title}</h3>
      {children}
    </section>
  );
}

function Line({ ok, note, children }: { ok: boolean; note: string | null; children: ReactNode }) {
  return (
    <div className="flex min-w-0 items-center gap-2 text-[13px]">
      <span className={`size-1.5 shrink-0 rounded-full ${ok ? "bg-ok" : "bg-warn"}`} />
      <span className="min-w-0 truncate">{children}</span>
      {note && <span className="shrink-0 text-[12px] text-warn">{note}</span>}
    </div>
  );
}
