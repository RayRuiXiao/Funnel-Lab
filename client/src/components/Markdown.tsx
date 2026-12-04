// Renders the small subset of Markdown the assistant uses: paragraphs, "- " and "1. " lists,
// **bold**, *italic* and `code`. It builds React elements (never HTML strings), so a model reply
// can't inject markup. Headings are shown as bold lines; anything else stays plain text.
import { Fragment, type ReactNode } from "react";

// Links first ([title](https://…), web sources), then bold, italics and code.
const INLINE = /(\[[^\]]+\]\(https?:\/\/[^)\s]+\)|\*\*[^*]+\*\*|__[^_]+__|\*[^*\s][^*]*\*|_[^_\s][^_]*_|`[^`]+`)/g;
const LINK = /^\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)$/;

export function inline(text: string): ReactNode[] {
  return text.split(INLINE).map((part, i) => {
    const link = LINK.exec(part);
    if (link) {
      return (
        <a key={i} href={link[2]} target="_blank" rel="noopener noreferrer nofollow" className="text-lavender-700 underline decoration-lavender-300 underline-offset-2 hover:decoration-lavender-700">
          {link[1]}
        </a>
      );
    }
    if (/^(\*\*|__).+\1$/.test(part)) return <strong key={i} className="font-semibold">{part.slice(2, -2)}</strong>;
    if (/^[*_].+[*_]$/.test(part)) return <em key={i}>{part.slice(1, -1)}</em>;
    if (/^`.+`$/.test(part)) return <code key={i} className="rounded bg-lavender-50 px-1 text-[0.9em]">{part.slice(1, -1)}</code>;
    return <Fragment key={i}>{part}</Fragment>;
  });
}

type Block = { kind: "p"; lines: string[] } | { kind: "ul"; items: string[] } | { kind: "ol"; items: string[] } | { kind: "h"; text: string };

export function parseBlocks(src: string): Block[] {
  const blocks: Block[] = [];
  for (const raw of src.replace(/\r/g, "").split("\n")) {
    const line = raw.trim();
    const last = blocks.at(-1);
    const bullet = /^[-*•]\s+(.*)$/.exec(line);
    const numbered = /^\d+[.)]\s+(.*)$/.exec(line);
    const heading = /^#{1,6}\s+(.*)$/.exec(line);
    if (!line) blocks.push({ kind: "p", lines: [] });
    else if (bullet) last?.kind === "ul" ? last.items.push(bullet[1]) : blocks.push({ kind: "ul", items: [bullet[1]] });
    else if (numbered) last?.kind === "ol" ? last.items.push(numbered[1]) : blocks.push({ kind: "ol", items: [numbered[1]] });
    else if (heading) blocks.push({ kind: "h", text: heading[1] });
    else if (last?.kind === "p") last.lines.push(line);
    else blocks.push({ kind: "p", lines: [line] });
  }
  return blocks.filter((b) => b.kind !== "p" || b.lines.length > 0);
}

export function Markdown({ text }: { text: string }) {
  return (
    <div className="space-y-2 leading-relaxed">
      {parseBlocks(text).map((b, i) => {
        if (b.kind === "h") return <p key={i} className="font-semibold">{inline(b.text)}</p>;
        if (b.kind === "ul")
          return <ul key={i} className="list-disc space-y-1 pl-5 marker:text-lavender-500">{b.items.map((t, j) => <li key={j}>{inline(t)}</li>)}</ul>;
        if (b.kind === "ol")
          return <ol key={i} className="list-decimal space-y-1 pl-5 marker:text-lavender-500">{b.items.map((t, j) => <li key={j}>{inline(t)}</li>)}</ol>;
        return <p key={i}>{b.lines.map((l, j) => <Fragment key={j}>{j > 0 && <br />}{inline(l)}</Fragment>)}</p>;
      })}
    </div>
  );
}
