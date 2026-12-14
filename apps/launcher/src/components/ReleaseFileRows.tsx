import { TriangleAlert } from "lucide-react";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "./Collapsible";
import { summarizeFileGroups, type FileGroup, type FileGroupKind } from "./releaseReview";

const TOKEN_TONE: Record<FileGroupKind, string> = {
  changed: "text-muted",
  added: "text-ok/90",
  missing: "text-bad/90",
  settings: "text-warn",
};

const GROUP_LABEL_TONE: Record<FileGroupKind, string> = {
  changed: "text-muted",
  added: "text-ok",
  missing: "text-bad",
  settings: "text-warn",
};

export function FileSummaryInline({ groups }: { groups: FileGroup[] }) {
  const tokens = summarizeFileGroups(groups);
  if (tokens.length === 0) return null;
  return (
    <span className="flex shrink-0 items-center gap-2 font-mono text-[11.5px] tabular-nums">
      {tokens.map((t) => (
        <span key={t.kind} className={TOKEN_TONE[t.kind]}>
          {t.text}
        </span>
      ))}
    </span>
  );
}

export function FileDetailsPanel({ groups, note }: { groups: FileGroup[]; note?: string }) {
  return (
    <div className="space-y-2.5 border-t border-line/50 bg-surface/40 px-4 py-3 pl-9">
      {note && <p className="text-[12.5px] text-muted">{note}</p>}
      {groups.map((group) => (
        <div key={group.kind} className="space-y-1">
          <div className="flex items-center gap-1.5 text-[11.5px] font-medium">
            <span className={GROUP_LABEL_TONE[group.kind]}>{group.label}</span>
            <span className="font-mono text-faint tabular-nums">{group.count}</span>
          </div>
          <ul className="space-y-0.5 font-mono text-[12px] text-muted">
            {group.files.map((file, idx) => (
              <li key={`${file.path}-${idx}`} className="truncate" title={file.path}>
                {file.name}
              </li>
            ))}
          </ul>
          {group.more > 0 && <div className="font-mono text-[11.5px] text-faint">и ещё {group.more}</div>}
        </div>
      ))}
    </div>
  );
}

export function ReleaseWarnings({ items }: { items: string[] }) {
  if (items.length === 0) return null;
  return (
    <div role="alert" className="rounded-xl bg-warn/12 px-3.5 py-2.5 text-[13px] text-warn">
      <Collapsible defaultOpen={items.length <= 2}>
        <CollapsibleTrigger className="min-h-6 gap-2 text-[13px] font-medium text-warn">
          <TriangleAlert size={14} className="shrink-0" />
          <span>Предупреждения</span>
          <span className="font-mono text-xs opacity-80 tabular-nums">{items.length}</span>
        </CollapsibleTrigger>
        <CollapsiblePanel>
          <ul className="mt-2 space-y-1.5 border-t border-warn/20 pt-2 text-[12.5px] text-warn/90">
            {items.map((w, idx) => (
              <li key={`${w}-${idx}`} className="break-words pl-5">
                {w}
              </li>
            ))}
          </ul>
        </CollapsiblePanel>
      </Collapsible>
    </div>
  );
}
