import { describe, expect, it } from "vitest";
import { cameraAt, fitCamera, focusFor, poseOf, stepsFor } from "./flow";

describe("cameraAt", () => {
  const view = { x: 0, y: 0, w: 1000, h: 500 };
  const from = poseOf({ x: 0, y: 0, w: 1000, h: 1000 }, view, 3);
  const to = poseOf({ x: 600, y: 600, w: 200, h: 100 }, view, 3);

  it("starts and ends on the two poses", () => {
    expect(cameraAt(from, to, 0, 0.2)).toEqual(fitCamera({ x: 0, y: 0, w: 1000, h: 1000 }, view, 3));
    expect(cameraAt(from, to, 1, 0.2)).toEqual(fitCamera({ x: 600, y: 600, w: 200, h: 100 }, view, 3));
  });

  it("pulls back mid-flight by the dip", () => {
    const mid = cameraAt(from, to, 0.5, 0.2);
    expect(mid.scale).toBeLessThan(Math.sqrt(from.scale * to.scale));
    expect(cameraAt(from, to, 0.5, 0).scale).toBeCloseTo(Math.sqrt(from.scale * to.scale));
  });
});

describe("stepsFor", () => {
  it("tours the build before a mode is picked when the game has a modpack", () => {
    expect(stepsFor({ mode: null, modpack: true, skipTour: false })).toEqual([
      "welcome",
      "game",
      "mode",
      "build",
      "updates",
      "own",
      "nexus",
      "diagnose",
      "almost",
      "done",
    ]);
  });

  it("includes build selection and tour when build mode is chosen for any game", () => {
    expect(stepsFor({ mode: "build", modpack: false, skipTour: false })).toEqual([
      "welcome",
      "game",
      "mode",
      "build",
      "updates",
      "own",
      "nexus",
      "diagnose",
      "almost",
      "done",
    ]);
  });

  it("leaves out the build's steps for a player's own MO2", () => {
    expect(stepsFor({ mode: "mo2", modpack: true, skipTour: false })).toEqual([
      "welcome",
      "game",
      "mode",
      "nexus",
      "diagnose",
      "almost",
      "done",
    ]);
    expect(stepsFor({ mode: null, modpack: false, skipTour: false })).not.toContain("build");
    expect(stepsFor({ mode: null, modpack: false, skipTour: false })).not.toContain("updates");
  });

  it("keeps only the steps that set something up when the tour is skipped", () => {
    expect(stepsFor({ mode: "build", modpack: true, skipTour: true })).toEqual(["welcome", "game", "mode", "build", "almost", "done"]);
    expect(stepsFor({ mode: "mo2", modpack: true, skipTour: true })).toEqual(["welcome", "game", "mode", "almost", "done"]);
  });
});

describe("fitCamera", () => {
  it("centres the focus in the view, as large as fits", () => {
    const camera = fitCamera({ x: 0, y: 0, w: 1280, h: 760 }, { x: 0, y: 48, w: 1280, h: 380 }, 3);
    expect(camera.scale).toBeCloseTo(0.5);
    expect(camera.x + camera.scale * 640).toBeCloseTo(640);
    expect(camera.y + camera.scale * 380).toBeCloseTo(48 + 190);
  });

  it("stops zooming at the limit", () => {
    const camera = fitCamera({ x: 100, y: 100, w: 50, h: 50 }, { x: 0, y: 0, w: 1000, h: 500 }, 2);
    expect(camera).toEqual({ scale: 2, x: 500 - 2 * 125, y: 250 - 2 * 125 });
  });

  it("puts the mock exactly over the window when both are the window", () => {
    const window = { x: 0, y: 0, w: 1280, h: 760 };
    expect(fitCamera(window, window, 3)).toEqual({ scale: 1, x: 0, y: 0 });
  });
});

describe("sidebar tour", () => {
  it("shows the top bar update action and the downloads panel at the top left", () => {
    const updates = focusFor("updates", 1280, 760);
    expect(updates.y).toBe(0);
    expect(updates.x + updates.w).toBeGreaterThan(1000);
    const downloads = focusFor("nexus", 1280, 760);
    expect(downloads.x).toBe(0);
    expect(downloads.y).toBe(0);
    expect(downloads.h).toBeGreaterThanOrEqual(360);
  });
});
