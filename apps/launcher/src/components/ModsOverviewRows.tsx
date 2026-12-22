import { ChevronRight, CircleArrowUp, Lock } from "lucide-react";
import type { MouseEvent } from "react";
import type { ModCard } from "../api";
import { CORE_KEY, type OverviewSectionRow, type RowStatus } from "../modsOverview";
import { Badge } from "./Badge";
import { MenuButton } from "./MenuButton";
import { Switch } from "./Switch";

export function OverviewSectionHeader({ section, healthy, onToggle }: { section: OverviewSectionRow; healthy: boolean; onToggle: () => void }) {
  const isCore = section.key === CORE_KEY;
  const allOn = section.enabled === section.count;
  return (
    <button
      type="button"
      onClick={onToggle}
      aria-expanded={section.open}
      className="group/sec flex h-11 w-full items-center gap-2.5 border-b border-line bg-bg pr-5 pl-5 text-left hover:bg-raised"
    >
      <ChevronRight size={14} className={`shrink-0 text-muted transition-transform ${section.open ? "rotate-90" : ""}`} />
      {isCore ? (
        <Lock size={13} className="shrink-0 text-muted" />
      ) : (
        <span className="size-2 shrink-0 rounded-full" style={{ background: section.color ?? "var(--color-faint)" }} />
      )}
      <span className="truncate text-sm font-semibold">{section.title}</span>
      {section.area && <span className="shrink-0 text-xs text-faint">{section.area}</span>}
      <span className="ml-auto shrink-0 text-xs text-muted tabular-nums">
        {!allOn ? (
          <span className={isCore ? "text-warn" : undefined}>{`${section.enabled} из ${section.count} включено`}</span>
        ) : isCore && healthy ? (
          `${section.count} · всё в порядке`
        ) : (
          section.count
        )}
      </span>
    </button>
  );
}

export type OverviewControl =
  | { kind: "switch"; checked: boolean; disabled: boolean; title: string; onChange: (on: boolean) => void }
  | { kind: "lock"; title: string }
  | null;

export function OverviewModRow(props: {
  folder: string;
  title: string;
  summary: string | null;
  card: ModCard | null;
  color: string | null;
  on: boolean;
  status: RowStatus | null;
  update: { version: string | null; onClick: () => void } | null;
  control: OverviewControl;
  tone: string;
  onSelect: (e: MouseEvent, folder: string) => void;
  onContext: (e: MouseEvent, folder: string) => void;
  onMenu: (folder: string, x: number, y: number) => void;
}) {
  const { control, folder } = props;
  return (
    <div
      data-row={folder}
      onClick={(e) => props.onSelect(e, folder)}
      onContextMenu={(e) => props.onContext(e, folder)}
      className={`group/row flex h-16 cursor-pointer items-center gap-3.5 border-b border-line/60 pr-5 pl-5 ${props.tone}`}
    >
      <Thumbnail title={props.title} src={props.card?.cover ?? null} color={props.color} on={props.on} />
      <div className="min-w-0 flex-1">
        <div className="flex min-w-0 items-center gap-2">
          <span className={`truncate text-sm font-medium ${props.on ? "" : "text-muted"}`}>{props.title}</span>
          {props.status && (
            <Badge variant={props.status.tone} title={props.status.title}>
              {props.status.label}
            </Badge>
          )}
        </div>
        {props.summary && (
          <p className="mt-0.5 truncate text-[13px] text-muted" title={props.summary}>
            {props.summary}
          </p>
        )}
      </div>
      <div className="flex shrink-0 items-center gap-1" onClick={(e) => e.stopPropagation()}>
        {props.update && (
          <Badge render={<button type="button" />} variant="warning" className="mr-2" title="Новая версия на Nexus" onClick={props.update.onClick}>
            <CircleArrowUp />
            {props.update.version ?? "Обновить"}
          </Badge>
        )}
        {control?.kind === "switch" && (
          <Switch checked={control.checked} disabled={control.disabled} title={control.title} onChange={control.onChange} />
        )}
        {control?.kind === "lock" && (
          <span className="mr-1 inline-flex h-[18px] w-8 items-center justify-center text-faint" title={control.title}>
            <Lock size={14} />
          </span>
        )}
        <MenuButton onOpen={(x, y) => props.onMenu(folder, x, y)} />
      </div>
    </div>
  );
}

function Thumbnail({ title, src, color, on }: { title: string; src: string | null; color: string | null; on: boolean }) {
  const tint = color ?? "var(--color-faint)";
  return (
    <div
      aria-hidden
      className={`relative flex h-[45px] w-20 shrink-0 items-center justify-center overflow-hidden rounded-md text-sm font-semibold ${on ? "" : "opacity-50 grayscale"}`}
      style={{ background: `color-mix(in srgb, ${tint} 16%, var(--color-raised))`, color: `color-mix(in srgb, ${tint} 70%, var(--color-fg))` }}
    >
      {title.slice(0, 2)}
      {src && <img key={src} src={src} alt="" loading="lazy" decoding="async" draggable={false} onError={(e) => (e.currentTarget.hidden = true)} className="absolute inset-0 size-full object-cover" />}
    </div>
  );
}
