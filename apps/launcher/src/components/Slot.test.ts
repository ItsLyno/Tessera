import { describe, expect, it } from "vitest";
import { slotRef } from "./Slot";

describe("slotRef", () => {
  it("returns a stable callback reference per slot name", () => {
    expect(slotRef("title")).toBe(slotRef("title"));
    expect(slotRef("categories")).toBe(slotRef("categories"));
    expect(slotRef("title")).not.toBe(slotRef("categories"));
  });
});
