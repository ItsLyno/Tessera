import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { RunProblems } from "./RunProblems";

vi.mock("../store", () => ({ useApp: () => ({}) }));
vi.mock("./Dialog", () => ({
  Dialog: ({ children }: { children: ReactNode }) => children,
  DialogClose: () => null,
}));

it("keeps extra log entries collapsed under a disclosure button", () => {
  const html = renderToStaticMarkup(
    <RunProblems
      onClose={() => {}}
      report={{
        scriptsFailed: false,
        problems: [{
          severity: "error",
          title: "First entry",
          hint: null,
          source: "redscript",
          log: "redscript.log",
          modFolder: null,
          samples: ["First entry", "Extra entry"],
          count: 2,
          key: "redscript",
        }],
      }}
    />,
  );
  expect(html).toMatch(/<button[^>]*aria-expanded="false"[^>]*>.*?Ещё записи из лога \(1\)<\/button>/);
  expect(html).toMatch(/<div[^>]*\bhidden=""[^>]*><pre[^>]*>Extra entry<\/pre>/);
});
