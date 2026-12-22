export type ModsHotkeyAction =
  | "undo"
  | "redo"
  | "search"
  | "reload"
  | "selectAll"
  | "rename"
  | "toggleSelected"
  | "deleteSelected"
  | "clearSelection";

export interface ModsKeyInput {
  key: string;
  code: string;
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
  repeat?: boolean;
}

export interface ModsKeyContext {
  inEditable: boolean;
  inInteractive: boolean;
  modalOpen: boolean;
  hasSelection: boolean;
}

const EDITABLE_SELECTOR = "input, textarea, select, [contenteditable=true]";
const INTERACTIVE_SELECTOR = "button, a[href], [role=button], [role=switch], [role=checkbox]";
const MODAL_SELECTOR = "[aria-modal=true], [role=dialog], [role=menu]";

export function readModsKeyContext(target: EventTarget | null, hasSelection: boolean): ModsKeyContext {
  const el = target instanceof HTMLElement ? target : null;
  return {
    inEditable: !!el?.closest(EDITABLE_SELECTOR),
    inInteractive: !!el?.closest(INTERACTIVE_SELECTOR),
    modalOpen: !!document.querySelector(MODAL_SELECTOR),
    hasSelection,
  };
}

export function resolveModsHotkey(e: ModsKeyInput, ctx: ModsKeyContext): ModsHotkeyAction | null {
  if (ctx.modalOpen) return null;
  const mod = e.ctrlKey || e.metaKey;
  if (mod && !e.altKey && !e.shiftKey && e.code === "KeyF") return "search";
  if (!mod && !e.altKey && !e.shiftKey && (e.key === "F5" || e.code === "F5")) return "reload";
  if (ctx.inEditable) return null;
  if (mod && !e.altKey) {
    if (e.code === "KeyZ") {
      if (e.repeat) return null;
      return e.shiftKey ? "redo" : "undo";
    }
    if (!e.shiftKey && e.code === "KeyY") return e.repeat ? null : "redo";
    if (!e.shiftKey && e.code === "KeyA") return "selectAll";
    return null;
  }
  if (e.altKey || e.shiftKey || !ctx.hasSelection) return null;
  if (e.key === "Escape") return "clearSelection";
  if (e.repeat) return null;
  if (e.key === "F2" || e.code === "F2") return "rename";
  if (e.key === "Delete" || e.code === "Delete") return "deleteSelected";
  if ((e.key === " " || e.code === "Space") && !ctx.inInteractive) return "toggleSelected";
  return null;
}
