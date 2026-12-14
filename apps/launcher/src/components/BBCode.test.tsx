import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { BBCode } from "./BBCode";

const html = (text: string) => renderToStaticMarkup(<BBCode text={text} onLink={() => {}} />);

describe("BBCode description", () => {
  it("renders emphasis and keeps plain text", () => {
    expect(html("a [b]bold[/b] [i]it[/i] [u]u[/u] [s]s[/s] b")).toContain("a <strong>bold</strong> <em>it</em> <u>u</u> <s>s</s> b");
  });

  it("turns large sizes and headings into headings", () => {
    expect(html("[size=5]Features[/size]")).toMatch(/<span class="[^"]*text-\[17px\][^"]*">Features<\/span>/);
    expect(html("[heading]Install[/heading]")).toMatch(/<h3[^>]*>Install<\/h3>/);
  });

  it("renders lists without the line breaks around items", () => {
    expect(html("Intro\n[list]\n[*]one\n[*]two\n[/list]\nOutro")).toMatch(/Intro<ul[^>]*><li>one<\/li><li>two<\/li><\/ul>Outro/);
    expect(html("[list=1][*]a[*]b[/list]")).toMatch(/<ol[^>]*><li>a<\/li><li>b<\/li><\/ol>/);
  });

  it("links only to web addresses", () => {
    expect(html("[url=https://a.b/c]site[/url]")).toMatch(/<a href="https:\/\/a.b\/c"[^>]*>site<\/a>/);
    expect(html("[url]https://a.b/[/url]")).toMatch(/<a href="https:\/\/a.b\/"[^>]*>https:\/\/a.b\/<\/a>/);
    expect(html("[url=javascript:alert(1)]x[/url]")).not.toContain("<a");
  });

  it("shows images and YouTube videos", () => {
    expect(html("[img]https://x/y.png[/img]")).toMatch(/<img[^>]*src="https:\/\/x\/y.png"[^>]*decoding="async"/);
    expect(html("[IMG]https://x/z.png[/IMG]")).toMatch(/<img[^>]*src="https:\/\/x\/z.png"[^>]*decoding="async"/);
    expect(html("[img]javascript:x[/img]")).not.toContain("<img");
    expect(html("[youtube]dQw4w9WgXcQ[/youtube]")).toContain('href="https://www.youtube.com/watch?v=dQw4w9WgXcQ"');
    expect(html("[youtube]dQw4w9WgXcQ[/youtube]")).toContain('decoding="async"');
  });

  it("hides spoilers and sets off quotes and code", () => {
    const spoiler = html("[spoiler]secret[/spoiler]");
    expect(spoiler).toMatch(/<button[^>]*aria-expanded="false"[^>]*>.*?Спойлер<\/button>/);
    expect(spoiler).toMatch(/<div[^>]*\bhidden=""[^>]*><div[^>]*>secret<\/div>/);
    expect(html("[quote]said[/quote]")).toMatch(/<blockquote[^>]*>said<\/blockquote>/);
    expect(html("[code][b]raw[/b][/code]")).toMatch(/<pre[^>]*>\[b\]raw\[\/b\]<\/pre>/);
  });

  it("drops unknown tags, closes unclosed ones and keeps stray brackets", () => {
    expect(html("[font=Arial]a[/font] [color=#f00]c[/color] [not a tag")).toContain("a c [not a tag");
    expect(html("[b]open")).toContain("<strong>open</strong>");
    expect(html("x[/b]y")).toContain("xy");
  });
});
