import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { MockSidebar } from "./LauncherMock";

const baseProps = {
  step: "game" as const,
  scene: "waves",
  width: 1280,
  height: 760,
  gameFound: "Найдена · патч 2.31",
  version: "1.4.0",
};

describe("MockSidebar game highlight", () => {
  it("applies the found highlight to the unified sidebar card without a nested bordered rounded-lg box", () => {
    const html = renderToStaticMarkup(<MockSidebar {...baseProps} phase={1} />);
    expect(html).toContain("Найдена · патч 2.31");
    expect(html).toMatch(/overflow-hidden rounded-lg bg-surface ring-1[^"]*ring-accent\/60 shadow-\[0_0_24px_-4px_var\(--color-accent\)\]/);
    expect(html).not.toContain("border-accent/60");
    expect(html).not.toMatch(/overflow-hidden rounded-lg border/);
  });

  it("keeps the sidebar card borderless during scanning to match the real sidebar", () => {
    const html = renderToStaticMarkup(<MockSidebar {...baseProps} phase={0} />);
    expect(html).toContain("Поиск игры…");
    expect(html).not.toContain("ring-accent/60");
    expect(html).not.toMatch(/overflow-hidden rounded-lg border/);
  });
});
