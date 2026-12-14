import { Play } from "lucide-react";
import { memo, useMemo, type ReactNode } from "react";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "./Collapsible";

const RAW = ["img", "youtube", "code"] as const;
const INLINE = ["b", "i", "u", "s", "size", "url"] as const;
const BLOCK = ["list", "*", "quote", "spoiler", "center", "right", "heading"] as const;
const VOID = ["line", "hr"] as const;

type Raw = (typeof RAW)[number];
type Tag = Raw | (typeof INLINE)[number] | (typeof BLOCK)[number] | (typeof VOID)[number];
type Node = string | Element;
interface Element {
  tag: Tag | "root";
  arg: string;
  children: Node[];
}

const TOKEN = /\[(\/?)([a-z][a-z0-9]{0,9}|\*)(?:=([^\]\n]*))?\]/gi;
const TAGS: readonly string[] = [...RAW, ...INLINE, ...BLOCK, ...VOID];

const isTag = (name: string): name is Tag => TAGS.includes(name);
const isBlock = (tag: Tag) => (BLOCK as readonly string[]).includes(tag) || (VOID as readonly string[]).includes(tag) || tag === "code";
const isRaw = (tag: Tag): tag is Raw => (RAW as readonly string[]).includes(tag);

function append(parent: Element, node: Node) {
  const last = parent.children.at(-1);
  if (typeof node === "string" && typeof last === "string") parent.children[parent.children.length - 1] = last + node;
  else if (node !== "") parent.children.push(node);
}

function trimTrailingBreak(el: Element) {
  const last = el.children.at(-1);
  if (typeof last === "string" && last.endsWith("\n")) el.children[el.children.length - 1] = last.slice(0, -1);
}

function parse(src: string): Element {
  const root: Element = { tag: "root", arg: "", children: [] };
  const stack = [root];
  const top = () => stack[stack.length - 1];
  const openIndex = (tag: Tag) => {
    for (let i = stack.length - 1; i >= 0; i -= 1) {
      if (stack[i].tag === tag) return i;
    }
    return -1;
  };
  let lower: string | null = null;
  let at = 0;
  let afterBlock = false;
  const text = (s: string) => {
    append(top(), afterBlock && s.startsWith("\n") ? s.slice(1) : s);
    if (s) afterBlock = false;
  };
  const closeTo = (index: number) => {
    while (stack.length > index) {
      const el = stack.pop()!;
      if (isBlock(el.tag as Tag)) trimTrailingBreak(el);
    }
  };
  for (const m of src.matchAll(TOKEN)) {
    if (m.index < at) continue;
    text(src.slice(at, m.index));
    at = m.index + m[0].length;
    const name = m[2].toLowerCase();
    if (!isTag(name)) continue;
    const arg = (m[3] ?? "").trim();
    if (m[1]) {
      const index = openIndex(name);
      if (index > 0) closeTo(index);
      afterBlock ||= isBlock(name);
      continue;
    }
    if (isBlock(name)) trimTrailingBreak(top());
    if (isRaw(name)) {
      lower ??= src.toLowerCase();
      const end = lower.indexOf(`[/${name}]`, at);
      const content = src.slice(at, end < 0 ? src.length : end);
      at = end < 0 ? src.length : end + name.length + 3;
      append(top(), { tag: name, arg, children: [content] });
    } else if ((VOID as readonly string[]).includes(name)) {
      append(top(), { tag: name, arg, children: [] });
    } else {
      if (name === "*") {
        const list = openIndex("list");
        if (list < 0) {
          text("\n");
          continue;
        }
        closeTo(list + 1);
      }
      const el: Element = { tag: name, arg, children: [] };
      append(top(), el);
      stack.push(el);
    }
    afterBlock = isBlock(name);
  }
  text(src.slice(at));
  closeTo(1);
  return root;
}

function webUrl(s: string): string | null {
  try {
    const url = new URL(s.trim());
    return url.protocol === "https:" || url.protocol === "http:" ? url.href : null;
  } catch {
    return null;
  }
}

const textOf = (nodes: Node[]): string => nodes.map((n) => (typeof n === "string" ? n : textOf(n.children))).join("");

function youtubeId(s: string): string | null {
  const id = s.trim();
  if (/^[\w-]{6,}$/.test(id)) return id;
  return /(?:v=|youtu\.be\/|embed\/)([\w-]{6,})/.exec(id)?.[1] ?? null;
}

function sizeClass(size: number): string | undefined {
  if (size >= 5) return "text-[17px] font-semibold text-fg";
  if (size === 4) return "text-[15px] font-medium text-fg";
  if (size <= 2) return "text-[12px]";
  return undefined;
}

function render(nodes: Node[], onLink: (url: string) => void): ReactNode[] {
  return nodes.map((node, i) => (typeof node === "string" ? node : <Tagged key={i} el={node} onLink={onLink} />));
}

function Tagged({ el, onLink }: { el: Element; onLink: (url: string) => void }) {
  const kids = () => render(el.children, onLink);
  const link = (href: string, children: ReactNode, className = "text-accent hover:underline") => (
    <a
      href={href}
      className={className}
      onClick={(e) => {
        e.preventDefault();
        onLink(href);
      }}
    >
      {children}
    </a>
  );
  switch (el.tag) {
    case "b":
      return <strong>{kids()}</strong>;
    case "i":
      return <em>{kids()}</em>;
    case "u":
      return <u>{kids()}</u>;
    case "s":
      return <s>{kids()}</s>;
    case "size":
      return <span className={sizeClass(Number(el.arg))}>{kids()}</span>;
    case "url": {
      const href = webUrl(el.arg || textOf(el.children));
      return href ? link(href, kids()) : <>{kids()}</>;
    }
    case "heading":
      return <h3 className="text-[15px] font-semibold text-fg">{kids()}</h3>;
    case "list": {
      const items = render(el.children.filter((n) => typeof n !== "string" || n.trim()), onLink);
      return el.arg ? <ol className="list-decimal space-y-1 pl-6">{items}</ol> : <ul className="list-disc space-y-1 pl-6">{items}</ul>;
    }
    case "*":
      return <li>{render(el.children.map((n) => (typeof n === "string" ? n.trim() : n)), onLink)}</li>;
    case "quote":
      return <blockquote className="border-l-2 border-line pl-3 text-faint">{kids()}</blockquote>;
    case "spoiler":
      return (
        <Collapsible className="rounded-lg border border-line px-3 py-2">
          <CollapsibleTrigger className="text-fg">{el.arg || "Спойлер"}</CollapsibleTrigger>
          <CollapsiblePanel>
            <div className="pt-2">{kids()}</div>
          </CollapsiblePanel>
        </Collapsible>
      );
    case "center":
      return <div className="text-center">{kids()}</div>;
    case "right":
      return <div className="text-right">{kids()}</div>;
    case "line":
    case "hr":
      return <hr className="my-2 border-line" />;
    case "code":
      return <pre className="overflow-x-auto rounded-lg bg-raised px-3 py-2 font-mono text-[12px]">{textOf(el.children)}</pre>;
    case "img": {
      const src = webUrl(textOf(el.children));
      return src ? <img src={src} alt="" loading="lazy" decoding="async" className="inline-block max-w-full rounded-md" /> : null;
    }
    case "youtube": {
      const id = youtubeId(textOf(el.children));
      if (!id) return null;
      return link(
        `https://www.youtube.com/watch?v=${id}`,
        <>
          <img src={`https://img.youtube.com/vi/${id}/hqdefault.jpg`} alt="" loading="lazy" decoding="async" className="aspect-video w-full object-cover" />
          <span className="absolute inset-0 flex items-center justify-center bg-black/30 text-white">
            <Play size={40} fill="currentColor" />
          </span>
        </>,
        "relative block max-w-md overflow-hidden rounded-lg bg-raised",
      );
    }
    case "root":
      return <>{kids()}</>;
  }
}

export const BBCode = memo(function BBCode({ text, onLink }: { text: string; onLink: (url: string) => void }) {
  const tree = useMemo(() => parse(text), [text]);
  return <div className="text-[14px] leading-relaxed break-words whitespace-pre-wrap text-muted">{render(tree.children, onLink)}</div>;
});
