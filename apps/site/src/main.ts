import "@fontsource-variable/inter";
import "@fontsource-variable/tektur";
import "./style.css";
import logo from "../../launcher/src/assets/tessera-logo.svg?raw";
import { mountDither } from "./dither";

const ACCENT: [number, number, number] = [0xf3, 0xe6, 0x00];
const BACKDROP = `${import.meta.env.BASE_URL}backdrop.webp`;
const LATEST = "https://raw.githubusercontent.com/ItsLyno/Tessera/main/launcher/latest.json";

interface LauncherRelease {
  version: string;
  platforms: Record<string, { url: string } | undefined>;
}

function focusOf(value: string | undefined): [number, number] {
  const [x = 0.5, y = 0.5] = (value ?? "").split(",").map(Number);
  return [x, y];
}

for (const slot of document.querySelectorAll<HTMLElement>("[data-logo]")) slot.innerHTML = logo;

for (const host of document.querySelectorAll<HTMLElement>("[data-dither]")) {
  mountDither(host, {
    picture: host.dataset.dither === "waves" ? "waves" : BACKDROP,
    accent: ACCENT,
    fade: "fade" in host.dataset,
    zoom: Number(host.dataset.zoom ?? 1),
    focus: focusOf(host.dataset.focus),
  });
}

const reveal = new IntersectionObserver(
  (entries) => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      entry.target.setAttribute("data-shown", "");
      reveal.unobserve(entry.target);
    }
  },
  { rootMargin: "0px 0px -12% 0px" },
);
for (const el of document.querySelectorAll("[data-reveal]")) reveal.observe(el);

const navLinks = [...document.querySelectorAll<HTMLAnchorElement>("nav a[href^='#']:not([href='#top'])")];
const spy = new IntersectionObserver(
  (entries) => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      for (const link of navLinks) link.setAttribute("aria-current", String(link.hash === `#${entry.target.id}`));
    }
  },
  { rootMargin: "-45% 0px -50% 0px" },
);
for (const section of document.querySelectorAll("main > section")) spy.observe(section);

for (const group of document.querySelectorAll<HTMLElement>("[data-tabs]")) {
  const tabs = [...group.querySelectorAll<HTMLButtonElement>("[role=tab]")];
  const panes = [...group.querySelectorAll<HTMLElement>("[role=tabpanel]")];
  const captions = [...group.querySelectorAll<HTMLElement>("[data-caption]")];
  const select = (index: number) => {
    tabs.forEach((tab, i) => tab.setAttribute("aria-selected", String(i === index)));
    panes.forEach((pane, i) => (pane.hidden = i !== index));
    captions.forEach((caption, i) => (caption.hidden = i !== index));
  };
  tabs.forEach((tab, i) => tab.addEventListener("click", () => select(i)));
  select(0);
}

for (const carousel of document.querySelectorAll<HTMLElement>("[data-carousel]")) {
  const track = carousel.querySelector<HTMLElement>("[data-track]")!;
  const slides = [...track.children] as HTMLElement[];
  const dots = [...carousel.querySelectorAll<HTMLButtonElement>("[data-dot]")];
  const offset = (slide: HTMLElement) =>
    slide.getBoundingClientRect().left - track.getBoundingClientRect().left - parseFloat(getComputedStyle(track).paddingLeft);
  const current = () => slides.reduce((best, slide, i) => (Math.abs(offset(slide)) < Math.abs(offset(slides[best])) ? i : best), 0);
  const go = (index: number) => {
    const target = slides[Math.max(0, Math.min(slides.length - 1, index))];
    track.scrollBy({ left: offset(target), behavior: "smooth" });
  };
  const sync = () => dots.forEach((dot, i) => dot.setAttribute("aria-current", String(i === current())));
  track.addEventListener("scroll", sync, { passive: true });
  dots.forEach((dot, i) => dot.addEventListener("click", () => go(i)));
  carousel.querySelector("[data-prev]")?.addEventListener("click", () => go(current() - 1));
  carousel.querySelector("[data-next]")?.addEventListener("click", () => go(current() + 1));
  sync();
}

async function showLatestRelease() {
  const response = await fetch(LATEST, { cache: "no-cache" });
  if (!response.ok) return;
  const release = (await response.json()) as LauncherRelease;
  const installer = release.platforms["windows-x86_64"]?.url;
  if (installer) for (const link of document.querySelectorAll<HTMLAnchorElement>("[data-download]")) link.href = installer;
  for (const label of document.querySelectorAll("[data-version]")) label.textContent = `версия ${release.version}`;
}
void showLatestRelease().catch(() => {});
