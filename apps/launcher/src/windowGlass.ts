import { useEffect } from "react";
import { create } from "zustand";
import { api } from "./api";
import { useBackground } from "./background";

export const useWindowGlass = create<{ active: boolean | null }>(() => ({ active: null }));

export async function applyWindowGlass(wanted: boolean, root: Pick<Element, "toggleAttribute">): Promise<boolean> {
  const active = await api.setWindowGlass(wanted).catch(() => false);
  root.toggleAttribute("data-glass", active);
  useWindowGlass.setState({ active });
  return active;
}

export function useApplyWindowGlass() {
  const wanted = useBackground((s) => s.glass);
  useEffect(() => {
    void applyWindowGlass(wanted, document.documentElement);
  }, [wanted]);
}
