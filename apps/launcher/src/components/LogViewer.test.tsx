import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { LogLines, parseLogLines } from "./LogViewer";

describe("LogViewer virtualization", () => {
  it("renders only the visible slice of a 5000-line log", () => {
    const raw = Array.from({ length: 5000 }, (_, i) =>
      i % 50 === 0 ? `[ERROR] line ${i}` : i % 30 === 0 ? `[WARN] line ${i}` : `info line ${i}`,
    ).join("\n");
    const lines = parseLogLines(raw);
    expect(lines.length).toBe(5000);

    const html = renderToStaticMarkup(<LogLines lines={lines} scrollTop={0} viewportHeight={400} />);
    const rendered = (html.match(/data-log-line="/g) ?? []).length;
    expect(rendered).toBeGreaterThan(15);
    expect(rendered).toBeLessThan(80);
    expect(html).toContain('data-log-line="1"');
    expect(html).not.toContain('data-log-line="4999"');
  });
});
