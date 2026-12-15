// Dither technique after Synara's EmptyChatBackdrop (MIT, © T3 Tools Inc.).
import { convertFileSrc } from "@tauri-apps/api/core";
import { useEffect, useRef, useState } from "react";
import { create } from "zustand";
import { persist } from "zustand/middleware";
import { accentRgb, useAccent, type Rgb } from "./accent";
import { api } from "./api";
import defaultImage from "./assets/background.webp";

export interface Background {
  source: "waves" | "default" | "custom" | "none";
  /** The player's file for `custom`; read through the asset protocol, never copied. */
  path: string | null;
  intensity: number;
  glass: boolean;
}

export const useBackground = create<Background>()(
  persist(() => ({ source: "default", path: null, intensity: 45, glass: true }) as Background, {
    name: "lyno-background",
    version: 2,
    migrate: (old) => {
      const prev = old as { source?: string; path?: string | null };
      const source = prev.source === "custom" ? "custom" : prev.source === "none" ? "none" : "default";
      return { source, path: prev.path ?? null, intensity: 45, glass: true };
    },
  }),
);

const CELL_PX = 2;
const DOT_RADIUS_PX = 0.8;
const WAVE_FRAME_MS = 1000 / 15;
const RIPPLE_FRAME_MS = 1000 / 40;
const RIPPLE_SPEED_PX_PER_MS = 0.5;
const RIPPLE_BAND_PX = 26;
const RIPPLE_LIFETIME_MS = 2400;
const RIPPLE_REACH_PX = RIPPLE_BAND_PX * 3 + 30;
const MAX_RIPPLES = 4;
const INTERACTIVE = "a,button,input,textarea,select,label,table,[role],[contenteditable='true'],.panel";
const BAYER_8 = Uint8Array.from(
  [
    0, 32, 8, 40, 2, 34, 10, 42, 48, 16, 56, 24, 50, 18, 58, 26, 12, 44, 4, 36, 14, 46, 6, 38, 60, 28, 52, 20, 62, 30, 54,
    22, 3, 35, 11, 43, 1, 33, 9, 41, 51, 19, 59, 27, 49, 17, 57, 25, 15, 47, 7, 39, 13, 45, 5, 37, 63, 31, 55, 23, 61, 29,
    53, 21,
  ],
  (v) => Math.round(((v + 0.5) / 64) * 255),
);

interface Ripple {
  x: number;
  y: number;
  start: number;
  phase: number;
}

interface Field {
  cols: number;
  rows: number;
  density: Float32Array;
  rowFade: Float32Array;
  image: ImageData;
}

function smoothstep(edge0: number, edge1: number, value: number): number {
  const t = Math.min(1, Math.max(0, (value - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

function hash2(x: number, y: number): number {
  let h = (Math.imul(x, 374761393) + Math.imul(y, 668265263) + 17) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

function valueNoise(x: number, y: number): number {
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const fx = smoothstep(0, 1, x - x0);
  const fy = smoothstep(0, 1, y - y0);
  const top = hash2(x0, y0) + (hash2(x0 + 1, y0) - hash2(x0, y0)) * fx;
  const bottom = hash2(x0, y0 + 1) + (hash2(x0 + 1, y0 + 1) - hash2(x0, y0 + 1)) * fx;
  return top + (bottom - top) * fy;
}

const BLOBS = [
  { x: 0.25, y: -0.1, radius: 0.4, strength: 0.7 },
  { x: 0.75, y: -0.05, radius: 0.35, strength: 0.6 },
  { x: 1.05, y: 1.05, radius: 0.4, strength: 0.65 },
];
const LATTICE = 6;
const WAVE_MAX = 0.45;
const MIN_DOT_OPACITY = 0.2;

function glowAt(x: number, y: number, width: number, height: number): number {
  const diagonal = width * width + height * height;
  let glow = 0;
  for (const b of BLOBS) {
    const dx = x - b.x * width;
    const dy = y - b.y * height;
    glow += b.strength * Math.exp((-1.6 * (dx * dx + dy * dy)) / (b.radius * b.radius * diagonal));
  }
  return Math.min(1, glow);
}

function waveMotion(x: number, y: number, seconds: number): number {
  const u = x * Math.cos(0.6) - y * Math.sin(0.6);
  const v = x * Math.sin(0.6) + y * Math.cos(0.6);
  const noise =
    0.65 * valueNoise(u / 260 + seconds * 0.035, v / 260 - seconds * 0.02) +
    0.35 * valueNoise(u / 110 + 31 - seconds * 0.06, v / 110 + 7 + seconds * 0.03);
  const patch = 0.15 + 0.85 * smoothstep(0.3, 0.72, noise);
  const band = 0.5 + 0.5 * Math.sin(u / 95 - seconds * 0.55 + noise * 4);
  return patch * (0.62 + 0.38 * band);
}

function writeWaves(field: Field, seconds: number) {
  const { cols, rows, density } = field;
  const width = cols * CELL_PX;
  const height = rows * CELL_PX;
  const lc = Math.ceil(cols / LATTICE) + 1;
  const lr = Math.ceil(rows / LATTICE) + 1;
  const lattice = new Float32Array(lc * lr);
  for (let ly = 0; ly < lr; ly += 1) {
    for (let lx = 0; lx < lc; lx += 1) {
      const x = lx * LATTICE * CELL_PX;
      const y = ly * LATTICE * CELL_PX;
      lattice[ly * lc + lx] = glowAt(x, y, width, height) * waveMotion(x, y, seconds) * WAVE_MAX;
    }
  }
  for (let row = 0; row < rows; row += 1) {
    const ly = Math.floor(row / LATTICE);
    const fy = (row - ly * LATTICE) / LATTICE;
    const top = ly * lc;
    const bottom = Math.min(ly + 1, lr - 1) * lc;
    for (let col = 0; col < cols; col += 1) {
      const lx = Math.floor(col / LATTICE);
      const fx = (col - lx * LATTICE) / LATTICE;
      const lx1 = Math.min(lx + 1, lc - 1);
      const upper = lattice[top + lx] + (lattice[top + lx1] - lattice[top + lx]) * fx;
      const lower = lattice[bottom + lx] + (lattice[bottom + lx1] - lattice[bottom + lx]) * fx;
      density[row * cols + col] = upper + (lower - upper) * fy;
    }
  }
}

function writeImage(field: Field, picture: HTMLImageElement): boolean {
  const { cols, rows, density } = field;
  const canvas = document.createElement("canvas");
  canvas.width = cols;
  canvas.height = rows;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) return false;
  const scale = Math.max(cols / picture.naturalWidth, rows / picture.naturalHeight);
  const w = picture.naturalWidth * scale;
  const h = picture.naturalHeight * scale;
  ctx.filter = "blur(0.6px)";
  ctx.drawImage(picture, (cols - w) / 2, (rows - h) / 2, w, h);
  let pixels: Uint8ClampedArray;
  try {
    pixels = ctx.getImageData(0, 0, cols, rows).data;
  } catch {
    return false;
  }
  const count = cols * rows;
  const luminance = new Uint8Array(count);
  const histogram = new Uint32Array(256);
  for (let i = 0; i < count; i += 1) {
    const l = Math.round(0.2126 * pixels[i * 4] + 0.7152 * pixels[i * 4 + 1] + 0.0722 * pixels[i * 4 + 2]);
    luminance[i] = l;
    histogram[l] += 1;
  }
  const [low, high] = percentiles(histogram, count, 0.05, 0.98);
  for (let i = 0; i < count; i += 1) {
    density[i] = 0.85 * smoothstep(0.2, 0.95, (luminance[i] - low) / Math.max(1, high - low));
  }
  return true;
}

function percentiles(histogram: Uint32Array, count: number, from: number, to: number): [number, number] {
  let seen = 0;
  let low = 0;
  let high = 255;
  for (let l = 0; l < 256; l += 1) {
    const before = seen;
    seen += histogram[l];
    if (before < count * from && seen >= count * from) low = l;
    if (before < count * to && seen >= count * to) high = l;
  }
  return [low, high];
}

function rippleShift(ripples: Ripple[], x: number, y: number, now: number): [number, number] {
  let shift = 0;
  let crest = 0;
  for (const r of ripples) {
    const age = now - r.start;
    const radius = age * RIPPLE_SPEED_PX_PER_MS;
    const dx = x - r.x;
    const dy = y - r.y;
    const distance = Math.sqrt(dx * dx + dy * dy);
    if (Math.abs(distance - radius) > RIPPLE_REACH_PX) continue;
    const angle = Math.atan2(dy, dx);
    const wobble = 22 * (0.6 * Math.sin(angle * 3 + r.phase + age / 400) + 0.4 * Math.sin(angle * 5 - r.phase));
    const offset = (distance + wobble - radius) / RIPPLE_BAND_PX;
    const trough = offset + 30 / RIPPLE_BAND_PX;
    const life = (1 - age / RIPPLE_LIFETIME_MS) ** 2;
    const ring = Math.exp(-offset * offset) * life;
    crest += ring;
    shift += 0.7 * ring - 0.6 * Math.exp(-trough * trough) * life;
  }
  return [shift, crest];
}

function paint(field: Field, ripples: Ripple[], now: number, accent: Rgb) {
  const { cols, rows, density, image } = field;
  const bytes = image.data;
  const lit: Rgb = [accent[0] + (255 - accent[0]) * 0.6, accent[1] + (255 - accent[1]) * 0.6, accent[2] + (255 - accent[2]) * 0.6];
  for (let row = 0; row < rows; row += 1) {
    for (let col = 0; col < cols; col += 1) {
      const index = row * cols + col;
      let value = density[index] * field.rowFade[row];
      let glow = 0;
      if (ripples.length > 0) {
        const [shift, crest] = rippleShift(ripples, col * CELL_PX, row * CELL_PX, now);
        value += shift;
        glow = Math.min(1, crest * 1.4);
      }
      const base = index * 4;
      bytes[base] = accent[0] + (lit[0] - accent[0]) * glow;
      bytes[base + 1] = accent[1] + (lit[1] - accent[1]) * glow;
      bytes[base + 2] = accent[2] + (lit[2] - accent[2]) * glow;
      const opacity = MIN_DOT_OPACITY + (1 - MIN_DOT_OPACITY) * Math.min(1, density[index] / WAVE_MAX);
      bytes[base + 3] = value * 255 > BAYER_8[(row & 7) * 8 + (col & 7)] ? Math.round(255 * Math.max(opacity, glow)) : 0;
    }
  }
}

function loadPicture(src: string): Promise<HTMLImageElement | null> {
  const picture = new Image();
  picture.crossOrigin = "anonymous";
  picture.src = src;
  return picture.decode().then(
    () => picture,
    () => null,
  );
}

function usePictureSrc(source: Background["source"], path: string | null): string | null {
  const [allowed, setAllowed] = useState<string | null>(null);
  useEffect(() => {
    if (source === "custom" && path) api.allowBackground(path).then(() => setAllowed(path), () => setAllowed(null));
  }, [source, path]);
  if (source === "default") return defaultImage;
  return source === "custom" && path && allowed === path ? convertFileSrc(path) : null;
}

export function BackgroundLayer({ className, fade = false }: { className: string; fade?: boolean }) {
  const { source, path, intensity } = useBackground();
  const picture = usePictureSrc(source, path);
  if (source === "none" || (source !== "waves" && !picture)) return null;
  return <DitherLayer picture={source === "waves" ? "waves" : picture!} className={className} fade={fade} opacity={intensity / 100} />;
}

export function DitherLayer(props: { picture: string; className: string; fade?: boolean; opacity: number; ripples?: boolean }) {
  const { picture, className, fade = false, opacity, ripples: withRipples = true } = props;
  const hostRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [ready, setReady] = useState(false);
  const accent = useAccent();

  useEffect(() => {
    const rgb = accentRgb(accent);
    const host = hostRef.current;
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext("2d");
    if (!host || !canvas || !ctx) return;
    const reduceMotion = matchMedia("(prefers-reduced-motion: reduce)").matches;
    const start = performance.now();
    let field: Field | null = null;
    let animate = false;
    let ripples: Ripple[] = [];
    let timer = 0;
    let frame = 0;
    let disposed = false;

    const draw = (now: number) => {
      if (!field) return;
      ripples = ripples.filter((r) => now - r.start < RIPPLE_LIFETIME_MS);
      if (animate) writeWaves(field, (now - start) / 1000);
      paint(field, ripples, now, rgb);
      ctx.putImageData(field.image, 0, 0);
    };
    const schedule = () => {
      if (disposed || timer || frame || document.hidden || (!animate && ripples.length === 0)) return;
      timer = window.setTimeout(() => {
        timer = 0;
        frame = requestAnimationFrame((now) => {
          frame = 0;
          draw(now);
          schedule();
        });
      }, ripples.length > 0 ? RIPPLE_FRAME_MS : WAVE_FRAME_MS);
    };

    const build = async () => {
      const cols = Math.ceil(host.clientWidth / CELL_PX);
      const rows = Math.ceil(host.clientHeight / CELL_PX);
      if (cols === 0 || rows === 0) return;
      const rowFade = Float32Array.from({ length: rows }, (_, row) => (fade ? 1 - smoothstep(0.15, 0.95, row / rows) : 1));
      const next: Field = { cols, rows, density: new Float32Array(cols * rows), rowFade, image: new ImageData(cols, rows) };
      const loaded = picture === "waves" ? null : await loadPicture(picture);
      if (disposed) return;
      animate = !(loaded && writeImage(next, loaded)) && !reduceMotion;
      if (!animate && !loaded) writeWaves(next, 0);
      canvas.width = cols;
      canvas.height = rows;
      canvas.style.width = `${cols * CELL_PX}px`;
      canvas.style.height = `${rows * CELL_PX}px`;
      field = next;
      draw(performance.now());
      setReady(true);
      schedule();
    };

    let resizeTimer = 0;
    const onResize = () => {
      clearTimeout(resizeTimer);
      resizeTimer = window.setTimeout(() => void build(), 150);
    };
    const onPress = (e: PointerEvent) => {
      if (!withRipples || e.button !== 0 || reduceMotion || (e.target instanceof Element && e.target.closest(INTERACTIVE))) return;
      const box = host.getBoundingClientRect();
      if (e.clientX < box.left || e.clientX > box.right || e.clientY < box.top || e.clientY > box.bottom) return;
      const ripple = { x: e.clientX - box.left, y: e.clientY - box.top, start: performance.now(), phase: Math.random() * 6.28 };
      ripples = [...ripples.slice(1 - MAX_RIPPLES), ripple];
      clearTimeout(timer);
      timer = 0;
      schedule();
    };
    const onVisibility = () => schedule();

    void build();
    const resize = new ResizeObserver(onResize);
    resize.observe(host);
    window.addEventListener("pointerdown", onPress, { passive: true });
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      disposed = true;
      clearTimeout(timer);
      clearTimeout(resizeTimer);
      cancelAnimationFrame(frame);
      resize.disconnect();
      window.removeEventListener("pointerdown", onPress);
      document.removeEventListener("visibilitychange", onVisibility);
      setReady(false);
    };
  }, [picture, fade, withRipples, accent]);

  const dot = `radial-gradient(circle at center, #000 ${DOT_RADIUS_PX}px, transparent ${DOT_RADIUS_PX + 0.4}px)`;
  return (
    <div
      ref={hostRef}
      aria-hidden
      className={`pointer-events-none overflow-hidden transition-opacity duration-700 ease-out forced-colors:hidden ${className}`}
      style={{ opacity: ready ? opacity : 0 }}
    >
      <canvas
        ref={canvasRef}
        className="absolute top-0 left-0 [image-rendering:pixelated]"
        style={{ maskImage: dot, maskSize: `${CELL_PX}px ${CELL_PX}px`, maskRepeat: "repeat" }}
      />
    </div>
  );
}
