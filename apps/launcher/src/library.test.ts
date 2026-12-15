import { describe, expect, it } from "vitest";
import type { LibraryBuild } from "./api";
import { filterBuilds, gameVersionLabel } from "./library";

const build = (name: string, extra: Partial<LibraryBuild> = {}): LibraryBuild => ({
  id: name,
  name,
  author: "author",
  summary: "",
  image: null,
  version: null,
  gameVersion: null,
  mods: null,
  size: null,
  adult: false,
  endorsements: null,
  downloads: null,
  updatedAt: "",
  url: "https://example.com",
  tags: [],
  ...extra,
});

describe("filterBuilds", () => {
  const builds = [
    build("PunkCity", { summary: "Night City doesn't respect you" }),
    build("Ultraviolence", { adult: true, tags: ["Hardcore"] }),
    build("Neon Nights", { author: "Apodeictic" }),
  ];

  it("finds builds by name, author, summary or tag, ignoring case and spaces", () => {
    expect(filterBuilds(builds, "  night ", true).map((b) => b.name)).toEqual(["PunkCity", "Neon Nights"]);
    expect(filterBuilds(builds, "apodeictic", true).map((b) => b.name)).toEqual(["Neon Nights"]);
    expect(filterBuilds(builds, "hardcore", true).map((b) => b.name)).toEqual(["Ultraviolence"]);
  });

  it("hides adult builds unless asked", () => {
    expect(filterBuilds(builds, "", false).map((b) => b.name)).toEqual(["PunkCity", "Neon Nights"]);
    expect(filterBuilds(builds, "", true)).toHaveLength(3);
  });
});

describe("gameVersionLabel", () => {
  it("drops trailing zero parts of a Nexus game version", () => {
    expect(gameVersionLabel("2.5.0.0")).toBe("2.5");
    expect(gameVersionLabel("2.3.1.0")).toBe("2.3.1");
    expect(gameVersionLabel("2.0")).toBe("2.0");
    expect(gameVersionLabel(null)).toBeNull();
  });
});
