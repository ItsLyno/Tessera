import { Popover } from "@base-ui/react/popover";
import { ChevronDown, Ellipsis, Layers, Plus } from "lucide-react";
import { useState } from "react";
import { api, type InstanceProfiles, type OwnInstance, type ProfileRow } from "../api";
import { profileActions } from "../profiles";
import { useApp } from "../store";
import { Badge } from "./Badge";
import { ProfileDialog, type ProfileEdit } from "./ProfileDialog";
import { Skeleton } from "./Skeleton";

const rowClass = "flex h-8 min-w-0 items-center gap-2 rounded-md px-2 text-left text-[13px] text-muted hover:bg-raised hover:text-fg disabled:opacity-50";

export function ProfilePicker({ onSelect }: { onSelect: () => void }) {
  const { profileTree, settings, openSettings, progress, switchInstance, setPage } = useApp();
  const [open, setOpen] = useState(false);
  const [edit, setEdit] = useState<{ edit: ProfileEdit; instance: string } | null>(null);
  const current = profileTree.find((i) => i.active);
  const selected = current?.kind === "own" ? current.profiles.find((p) => p.active) : undefined;
  const label = current?.kind === "build" ? current.name : selected?.name ?? current?.name ?? "Выбрать профиль";
  const builds = profileTree.filter((i) => i.kind === "build");
  const owns = profileTree.filter((i) => i.kind === "own");
  const select = async (instance: InstanceProfiles, row?: ProfileRow) => {
    setOpen(false);
    if (!(row ? row.active : instance.active)) {
      const ok = await switchInstance(() => row ? api.profileSelect(instance.dir, row.name) : api.instanceSelect(instance.dir));
      if (!ok) return;
    }
    onSelect();
    setPage("mods");
  };
  const change = (instance: OwnInstance, edit: ProfileEdit) => {
    setOpen(false);
    setEdit({ instance: instance.name, edit });
  };

  if (!settings) return <div className="p-2"><Skeleton shape="pill" className="h-3 w-24" /></div>;
  if (!profileTree.length) {
    return <button className={`${rowClass} w-full`} onClick={() => openSettings("game")}><Plus size={14} />Настроить MO2</button>;
  }
  return (
    <>
      <Popover.Root open={open} onOpenChange={setOpen}>
        <Popover.Trigger
          aria-label={current?.kind === "build" ? `Сборка: ${label}` : `Профиль: ${label}`}
          title={current && current.name !== label ? `${current.name} · ${label}` : label}
          className="flex h-8 w-full items-center gap-2 rounded-b-lg border-t border-line pr-3 pl-3.5 text-[13px] text-muted hover:bg-raised hover:text-fg"
        >
          {current?.kind === "build" ? <Layers size={15} className="shrink-0 text-accent" /> : <ProfileMark active={!!selected} />}
          <span className="min-w-0 flex-1 truncate text-left">{label}</span>
          <ChevronDown size={14} className="text-faint" />
        </Popover.Trigger>
        <Popover.Portal>
          <Popover.Positioner align="start" sideOffset={5} className="z-50">
            <Popover.Popup aria-label="Сборки и профили" className="popover max-h-[min(420px,var(--available-height))] w-(--anchor-width) min-w-64 overflow-y-auto p-1 shadow-xl">
              {builds.length > 0 && <div className="px-2 pt-2 pb-1 text-[11px] text-faint">Сборки</div>}
              {builds.map((build) => (
                <button key={build.dir} title={build.dir} disabled={!!progress && !build.active} onClick={() => void select(build)}
                  className={`${rowClass} w-full ${build.active ? "bg-raised text-fg" : ""}`}>
                  <Layers size={15} className={`shrink-0 ${build.active ? "text-accent" : "text-faint"}`} />
                  <span className="min-w-0 flex-1 truncate">{build.name}</span>
                  {!build.installed && <Badge variant="outline" size="sm">не установлена</Badge>}
                </button>
              ))}
              {owns.map((instance) => (
                <div key={instance.dir}>
                  <div className="truncate px-2 pt-2 pb-1 text-[11px] text-faint" title={instance.dir}>{instance.name}</div>
                  {instance.profiles.map((row) => (
                    <ProfileOption key={row.name} instance={instance} row={row} disabled={!!progress && !row.active}
                      onSelect={() => void select(instance, row)} onEdit={(edit) => change(instance, edit)} />
                  ))}
                  {instance.active && (
                    <button className={`${rowClass} w-full`} disabled={!!progress}
                      onClick={() => change(instance, { kind: "create", from: selected?.name ?? "Default" })}>
                      <Plus size={15} />Новый профиль
                    </button>
                  )}
                </div>
              ))}
            </Popover.Popup>
          </Popover.Positioner>
        </Popover.Portal>
      </Popover.Root>
      {edit && <ProfileDialog edit={edit.edit} instance={edit.instance} onClose={() => setEdit(null)} />}
    </>
  );
}

function ProfileOption({ instance, row, disabled, onSelect, onEdit }: {
  instance: OwnInstance; row: ProfileRow; disabled: boolean; onSelect: () => void; onEdit: (edit: ProfileEdit) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const actions = profileActions(instance, row);
  const editable = actions.includes("rename");
  return (
    <div onContextMenu={editable ? (e) => { e.preventDefault(); setExpanded(true); } : undefined}>
      <div className="flex items-center">
        <button disabled={disabled} onClick={onSelect} className={`${rowClass} flex-1 ${row.active ? "bg-raised text-fg" : ""}`} title={row.name}>
          <ProfileMark active={row.active} />
          <span className="min-w-0 flex-1 truncate">{row.name}</span>
        </button>
        {editable && (
          <button aria-label={`Действия с профилем ${row.name}`} aria-expanded={expanded} className={rowClass} onClick={() => setExpanded(!expanded)}>
            <Ellipsis size={15} />
          </button>
        )}
      </div>
      {expanded && editable && (
        <div className="ml-6 border-l border-line pl-1">
          <button className={`${rowClass} w-full`} onClick={() => onEdit({ kind: "rename", name: row.name })}>Переименовать…</button>
          <button className={`${rowClass} w-full`} onClick={() => onEdit({ kind: "create", from: row.name })}>Копировать…</button>
          {actions.includes("delete") && (
            <button className={`${rowClass} w-full text-bad`} onClick={() => onEdit({ kind: "delete", name: row.name })}>Удалить…</button>
          )}
        </div>
      )}
    </div>
  );
}

function ProfileMark({ active }: { active: boolean }) {
  return <span className={`mx-1 size-2 shrink-0 rounded-full ${active ? "bg-accent" : "bg-faint/60"}`} />;
}
