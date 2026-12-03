import { describe, expect, it } from "vitest";
import { parseBlocks } from "./Markdown.tsx";

describe("assistant formatting", () => {
  it("splits paragraphs, bullets and numbered lists, even without blank lines between them", () => {
    const blocks = parseBlocks("**Yes, it's real.**\nFewer people consider you.\n\n- one\n- two\n1. first\n2. second\n\nNext step.");
    expect(blocks.map((b) => b.kind)).toEqual(["p", "ul", "ol", "p"]);
    expect(blocks[1]).toEqual({ kind: "ul", items: ["one", "two"] });
    expect(blocks[0]).toEqual({ kind: "p", lines: ["**Yes, it's real.**", "Fewer people consider you."] });
  });
  it("shows headings as their text", () => {
    expect(parseBlocks("## Why")).toEqual([{ kind: "h", text: "Why" }]);
  });
});
