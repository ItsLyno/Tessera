import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { BetaBadge } from "./BetaBadge";
import { Chip } from "./Chip";
import { Switch } from "./Switch";
import { segmentedGroupClassName, segmentedItemClassName } from "./SegmentedControl";

describe("T3 Code controls in the launcher", () => {
  it("uses the shared badge for the catalog beta label", () => {
    expect(renderToStaticMarkup(<BetaBadge />)).toContain('data-slot="badge"');
  });

  it("paints an enabled mod switch green", () => {
    const html = renderToStaticMarkup(<Switch checked title="Выключить" onChange={() => undefined} />);
    expect(html).toContain("data-checked:bg-emerald-500");
  });

  it("renders a selected filter as a segmented toggle and keeps its count", () => {
    const html = renderToStaticMarkup(<Chip active onClick={() => undefined} count={0}>Моды</Chip>);
    expect(html).toContain('aria-pressed="true"');
    expect(html).toContain('data-pressed=""');
    expect(html).toContain('data-slot="badge"');
    expect(html).toContain('>0</span>');
  });

  it("gives segmented tabs an opaque surface and border so the backdrop does not bleed through", () => {
    expect(segmentedGroupClassName).toContain("bg-surface");
    expect(segmentedGroupClassName).toContain("border-input");
    expect(segmentedGroupClassName).not.toMatch(/bg-input\//);
    expect(segmentedItemClassName).not.toMatch(/data-pressed:bg-input\//);
  });
});
