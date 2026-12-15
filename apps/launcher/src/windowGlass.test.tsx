import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const native = vi.hoisted(() => ({ supported: true, fails: false, calls: [] as boolean[] }));

vi.mock("./api", () => ({
  api: {
    setWindowGlass: async (enabled: boolean) => {
      native.calls.push(enabled);
      if (native.fails) throw new Error("no window");
      return enabled && native.supported;
    },
  },
}));

const { applyWindowGlass, useWindowGlass } = await import("./windowGlass");
const { WindowGlassOption } = await import("./components/WindowGlassOption");

function fakeRoot() {
  const attrs = new Set<string>();
  return {
    attrs,
    toggleAttribute: (name: string, force?: boolean) => {
      if (force) attrs.add(name);
      else attrs.delete(name);
      return !!force;
    },
  };
}

describe("window glass", () => {
  beforeEach(() => {
    native.supported = true;
    native.fails = false;
    native.calls = [];
    useWindowGlass.setState({ active: null });
  });

  it("marks the page as glass only once Windows confirms the backdrop", async () => {
    const root = fakeRoot();
    expect(await applyWindowGlass(true, root)).toBe(true);
    expect(root.attrs.has("data-glass")).toBe(true);
    expect(useWindowGlass.getState().active).toBe(true);

    expect(await applyWindowGlass(false, root)).toBe(false);
    expect(root.attrs.has("data-glass")).toBe(false);
    expect(native.calls).toEqual([true, false]);
  });

  it("keeps the page opaque where the backdrop is unavailable, so the bare desktop never shows through", async () => {
    native.supported = false;
    const root = fakeRoot();
    expect(await applyWindowGlass(true, root)).toBe(false);
    expect(root.attrs.has("data-glass")).toBe(false);
    expect(useWindowGlass.getState().active).toBe(false);

    native.fails = true;
    expect(await applyWindowGlass(true, root)).toBe(false);
    expect(root.attrs.has("data-glass")).toBe(false);
  });

  it("offers the option in settings and says when this Windows can't do it", () => {
    const option = (wanted: boolean, active: boolean | null) =>
      renderToStaticMarkup(<WindowGlassOption wanted={wanted} active={active} onChange={() => undefined} />);
    expect(option(true, null)).toContain("Прозрачная боковая панель");
    expect(option(true, true)).not.toContain("Windows 11");
    expect(option(true, false)).toContain("нужна Windows 11");
    expect(option(false, false)).not.toContain("нужна Windows 11");
  });
});
