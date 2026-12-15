import type { LibraryBuild } from "./api";

export function filterBuilds<T extends LibraryBuild>(builds: T[], text: string, adult: boolean): T[] {
  const needle = text.trim().toLowerCase();
  return builds.filter(
    (b) => (adult || !b.adult) && [b.name, b.author, b.summary, ...b.tags].some((field) => field.toLowerCase().includes(needle)),
  );
}

export function gameVersionLabel(version: string | null): string | null {
  if (!version) return null;
  const parts = version.split(".");
  while (parts.length > 2 && parts[parts.length - 1] === "0") parts.pop();
  return parts.join(".");
}
