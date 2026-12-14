import { Check, ChevronDown, ImageIcon } from "lucide-react";
import { useState, type KeyboardEvent, type ReactNode } from "react";

/** The picture of a choice, or a placeholder with the title's first letter. */
export function Picture({ src, title, children }: { src?: string | null; title: string; children?: ReactNode }) {
  return (
    <div className="relative aspect-video w-full overflow-hidden bg-[radial-gradient(ellipse_at_30%_20%,rgb(255_255_255/0.09),transparent_60%),linear-gradient(135deg,rgb(255_255_255/0.04),rgb(0_0_0/0.4))]">
      {src ? (
        <img src={src} alt="" draggable={false} className="absolute inset-0 h-full w-full object-cover" />
      ) : (
        <span className="absolute inset-0 flex items-center justify-center text-[44px] font-semibold text-white/12">
          {title.trim()[0]?.toUpperCase() ?? <ImageIcon size={32} />}
        </span>
      )}
      {children}
    </div>
  );
}

/** A choice as the player sees it: a picture, a title, a description, what it installs. */
export function ChoiceCard(props: {
  title: string;
  description?: string;
  image?: string | null;
  radio: boolean;
  picked: boolean;
  disabled?: boolean;
  badge?: string | null;
  /** Names of the mods the choice turns on. */
  contents?: string[];
  onPick?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const { picked, radio, disabled } = props;
  const key = (e: KeyboardEvent) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      props.onPick?.();
    }
  };
  return (
    <div
      role={radio ? "radio" : "checkbox"}
      aria-checked={picked}
      aria-disabled={disabled}
      tabIndex={disabled ? -1 : 0}
      onClick={disabled ? undefined : props.onPick}
      onKeyDown={disabled ? undefined : key}
      className={`group relative flex min-w-0 flex-col overflow-hidden rounded-2xl bg-white/[0.035] text-left ring-1 backdrop-blur-md transition-[box-shadow,background-color,opacity] outline-none focus-visible:ring-2 focus-visible:ring-accent ${
        picked ? "bg-accent/8 ring-2 ring-accent" : "ring-line hover:bg-white/[0.06]"
      } ${disabled ? "opacity-45" : "cursor-pointer"}`}
    >
      <Picture src={props.image} title={props.title}>
        <span
          className={`absolute top-2.5 right-2.5 flex size-6 items-center justify-center ${radio ? "rounded-full" : "rounded-md"} shadow-lg ${
            picked ? "bg-accent text-accent-fg" : "bg-black/50 ring-1 ring-white/40 ring-inset"
          }`}
        >
          {picked && (radio ? <span className="size-2 rounded-full bg-accent-fg" /> : <Check size={14} strokeWidth={3} />)}
        </span>
        {props.badge && <span className="absolute top-2.5 left-2.5 rounded-full bg-black/60 px-2 py-0.5 text-[11px] font-medium text-ok backdrop-blur">{props.badge}</span>}
      </Picture>
      <div className="flex flex-1 flex-col p-3.5">
        <span className="text-[14px] font-semibold">{props.title}</span>
        {props.description && <span className="mt-1 line-clamp-3 text-[12px] leading-snug whitespace-pre-line text-muted">{props.description}</span>}
        {props.contents && props.contents.length > 0 && (
          <span className="mt-auto pt-2">
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                setOpen(!open);
              }}
              className="flex items-center gap-1 text-[11px] text-faint hover:text-fg"
            >
              Что входит: {props.contents.length}
              <ChevronDown size={12} className={open ? "rotate-180" : ""} />
            </button>
            {open && <span className="mt-1 block text-[11px] leading-snug text-muted">{props.contents.join(", ")}</span>}
          </span>
        )}
        {props.contents && props.contents.length === 0 && <span className="mt-auto pt-2 text-[11px] text-faint">Ничего не ставит</span>}
      </div>
    </div>
  );
}

export function QuestionHeader({ title, description, hint }: { title: string; description?: string; hint: string }) {
  return (
    <div className="mb-3 flex items-end gap-3">
      <div className="min-w-0 flex-1">
        <h2 className="text-[17px] font-semibold">{title}</h2>
        {description && <p className="mt-0.5 text-[13px] text-muted">{description}</p>}
      </div>
      <span className="shrink-0 text-[12px] text-faint">{hint}</span>
    </div>
  );
}

export const CARD_GRID = "grid grid-cols-[repeat(auto-fit,minmax(230px,300px))] justify-center gap-3";
