import type { ReactNode } from "react";
import { createPortal } from "react-dom";
import { create } from "zustand";

type SlotName = "title" | "toolbar" | "categories" | "catalogFilters";

const useSlots = create<Partial<Record<SlotName, HTMLElement | null>>>(() => ({}));
const refCache = new Map<SlotName, (el: HTMLElement | null) => void>();

export function slotRef(name: SlotName) {
  let cb = refCache.get(name);
  if (!cb) {
    cb = (el: HTMLElement | null) => {
      if (useSlots.getState()[name] !== el) useSlots.setState({ [name]: el });
    };
    refCache.set(name, cb);
  }
  return cb;
}

export function Slot({ name, children }: { name: SlotName; children: ReactNode }) {
  const el = useSlots((s) => s[name]);
  return el ? createPortal(children, el) : null;
}
