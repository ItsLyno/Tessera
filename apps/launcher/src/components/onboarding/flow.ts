export type StepId = "welcome" | "game" | "mode" | "build" | "updates" | "own" | "nexus" | "diagnose" | "almost" | "done";
export type Mode = "build" | "mo2" | "existing";

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface Camera {
  x: number;
  y: number;
  scale: number;
}

type Kind = "setup" | "build-setup" | "tour" | "build-tour";

const STEPS: [StepId, Kind][] = [
  ["welcome", "setup"],
  ["game", "setup"],
  ["mode", "setup"],
  ["build", "build-setup"],
  ["updates", "build-tour"],
  ["own", "build-tour"],
  ["nexus", "tour"],
  ["diagnose", "tour"],
  ["almost", "setup"],
  ["done", "setup"],
];

export function stepsFor(opts: { mode: Mode | null; modpack: boolean; skipTour: boolean }): StepId[] {
  const build = (opts.mode ?? (opts.modpack ? "build" : null)) === "build";
  return STEPS.filter(([, kind]) => {
    if (kind === "setup") return true;
    if (kind === "build-setup") return build;
    return !opts.skipTour && (kind === "tour" || build);
  }).map(([id]) => id);
}

export interface Pose {
  focusX: number;
  focusY: number;
  viewX: number;
  viewY: number;
  scale: number;
}

export function poseOf(focus: Rect, view: Rect, maxScale: number): Pose {
  return {
    focusX: focus.x + focus.w / 2,
    focusY: focus.y + focus.h / 2,
    viewX: view.x + view.w / 2,
    viewY: view.y + view.h / 2,
    scale: Math.min(view.w / focus.w, view.h / focus.h, maxScale),
  };
}

export function cameraOf(p: Pose): Camera {
  return { scale: p.scale, x: p.viewX - p.scale * p.focusX, y: p.viewY - p.scale * p.focusY };
}

export function fitCamera(focus: Rect, view: Rect, maxScale: number): Camera {
  return cameraOf(poseOf(focus, view, maxScale));
}

export function poseAt(a: Pose, b: Pose, t: number, dip: number): Pose {
  const mix = (from: number, to: number) => from + (to - from) * t;
  return {
    focusX: mix(a.focusX, b.focusX),
    focusY: mix(a.focusY, b.focusY),
    viewX: mix(a.viewX, b.viewX),
    viewY: mix(a.viewY, b.viewY),
    scale: Math.exp(mix(Math.log(a.scale), Math.log(b.scale))) * (1 - dip * Math.sin(Math.PI * t)),
  };
}

export function cameraAt(a: Pose, b: Pose, t: number, dip: number): Camera {
  if (t <= 0) return cameraOf(a);
  if (t >= 1) return cameraOf(b);
  return cameraOf(poseAt(a, b, t, dip));
}

export const SIDEBAR_W = 272;

export function focusFor(step: StepId, w: number, h: number): Rect {
  switch (step) {
    case "game":
      return { x: 0, y: 0, w: SIDEBAR_W + 40, h: 170 };
    case "mode":
      return { x: 0, y: 0, w: w * 0.72, h: h * 0.62 };
    case "updates":
      return { x: SIDEBAR_W, y: 0, w: w - SIDEBAR_W, h: 360 };
    case "own":
      return { x: SIDEBAR_W, y: h - 330, w: w - SIDEBAR_W, h: 330 };
    case "nexus":
      return { x: 0, y: 0, w: SIDEBAR_W + 240, h: 400 };
    case "diagnose":
      return { x: w - 900, y: 0, w: 900, h: 340 };
    default:
      return { x: 0, y: 0, w, h };
  }
}
