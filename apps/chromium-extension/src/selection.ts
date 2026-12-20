import type { PageMark } from "@marginalia/capture/contract";
import type { SelectionQuote } from "./protocol";

export type Passage = { range: Range; quote: SelectionQuote };
export type SelectionRead =
  | { kind: "none" }
  | { kind: "too_large" }
  | ({ kind: "ok" } & Passage);

const excluded =
  "script, style, noscript, template, svg, canvas, iframe, input, textarea, select, button, [hidden], [inert], [aria-hidden=true], [role=textbox], [contenteditable]:not([contenteditable=false])";
const block =
  "p,li,h1,h2,h3,h4,h5,h6,blockquote,pre,figcaption,td,th,div,section,article,header,footer,aside,main,dt,dd,figure";
const normalize = (value: string) => value.replace(/\s+/g, " ").trim();

type Piece = {
  node: Text;
  offset: number;
  start: number;
  end: number;
  paragraph: number;
};
type Paragraph = { start: number; end: number; hash?: Promise<string> };

function lowerBound(
  pieces: readonly Piece[],
  before: (piece: Piece) => boolean,
) {
  let lo = 0;
  let hi = pieces.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    const piece = pieces[mid];
    if (piece && before(piece)) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

async function hash(text: string) {
  const bytes = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(text),
  );
  return Array.from(new Uint8Array(bytes), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
}

export class PageText {
  private readonly text: string;
  private readonly pieces: Piece[] = [];
  private readonly paragraphs: Paragraph[] = [];

  constructor(root: HTMLElement) {
    let text = "";
    let previous: Element | null = null;
    let gap = false;
    const walker = document.createTreeWalker(
      root,
      NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT,
      {
        acceptNode(node) {
          if (node instanceof Element) {
            if (node.matches(excluded)) return NodeFilter.FILTER_REJECT;
            if (node.tagName === "BR") gap = true;
            return NodeFilter.FILTER_SKIP;
          }
          return NodeFilter.FILTER_ACCEPT;
        },
      },
    );
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (!(node instanceof Text) || !node.parentElement) continue;
      if (
        node.parentElement.checkVisibility &&
        !node.parentElement.checkVisibility({ checkVisibilityCSS: true })
      )
        continue;
      const current = node.parentElement.closest(block) ?? root;
      let cursor = 0;
      for (const found of node.data.matchAll(/\S+/g)) {
        const offset = found.index;
        if (text && (gap || offset > cursor || current !== previous))
          text += " ";
        if (previous !== current)
          this.paragraphs.push({ start: text.length, end: text.length });
        const start = text.length;
        text += found[0];
        const paragraph = this.paragraphs.length - 1;
        const record = this.paragraphs[paragraph];
        if (record) record.end = text.length;
        this.pieces.push({ node, offset, start, end: text.length, paragraph });
        previous = current;
        cursor = offset + found[0].length;
        gap = false;
      }
      if (cursor < node.length) gap = true;
    }
    this.text = text;
  }

  private quote(start: number, end: number): SelectionQuote {
    const text = this.text.slice(start, end);
    const prefix = this.text
      .slice(Math.max(0, start - 161), start)
      .trimEnd()
      .slice(-160)
      .replace(/^[\uDC00-\uDFFF]/, "");
    const suffix = this.text
      .slice(end, end + 161)
      .trimStart()
      .slice(0, 160)
      .replace(/[\uD800-\uDBFF]$/, "");
    return { text, prefix, suffix };
  }

  read(range: Range): SelectionRead {
    if (range.collapsed || !range.commonAncestorContainer.isConnected)
      return { kind: "none" };
    const first =
      this.pieces[
        lowerBound(
          this.pieces,
          (p) => range.comparePoint(p.node, p.offset + p.end - p.start - 1) < 0,
        )
      ];
    const last =
      this.pieces[
        lowerBound(
          this.pieces,
          (p) => range.comparePoint(p.node, p.offset + 1) <= 0,
        ) - 1
      ];
    if (!first || !last) return { kind: "none" };
    const start =
      first.start +
      (range.startContainer === first.node
        ? Math.max(0, range.startOffset - first.offset)
        : 0);
    const end =
      range.endContainer === last.node
        ? Math.min(last.end, last.start + range.endOffset - last.offset)
        : last.end;
    if (end <= start) return { kind: "none" };
    if (end - start > 32_000) return { kind: "too_large" };
    const quote = this.quote(start, end);
    if (new TextEncoder().encode(quote.text).byteLength > 32_000)
      return { kind: "too_large" };
    return { kind: "ok", quote, range: range.cloneRange() };
  }

  private match(start: number, end: number): Passage | null {
    const first = this.pieces[lowerBound(this.pieces, (p) => p.end <= start)];
    const last = this.pieces[lowerBound(this.pieces, (p) => p.end < end)];
    if (!first?.node.isConnected || !last?.node.isConnected) return null;
    const range = document.createRange();
    range.setStart(first.node, first.offset + start - first.start);
    range.setEnd(last.node, last.offset + end - last.start);
    return { range, quote: this.quote(start, end) };
  }

  async locate(mark: PageMark): Promise<Passage | null> {
    const quote = normalize(mark.text);
    if (!quote) return null;
    const start = this.text.indexOf(quote);
    if (start < 0) return null;
    const unique = this.text.indexOf(quote, start + 1) < 0;
    if (unique && !mark.occurrence && quote.length >= 12)
      return this.match(start, start + quote.length);
    if (!mark.paragraphHash || !crypto.subtle) return null;
    let winner: number | undefined;
    let paragraph = -1;
    let occurrence = 0;
    for (
      let from = start;
      from >= 0;
      from = this.text.indexOf(quote, from + 1)
    ) {
      const index =
        this.pieces[lowerBound(this.pieces, (p) => p.end <= from)]?.paragraph;
      if (index === undefined) return null;
      if (paragraph !== index) {
        paragraph = index;
        occurrence = 0;
      }
      if (mark.occurrence != null && occurrence++ !== mark.occurrence) continue;
      const item = this.paragraphs[index];
      if (!item) continue;
      item.hash ??= hash(this.text.slice(item.start, item.end));
      if ((await item.hash) !== mark.paragraphHash) continue;
      if (winner !== undefined) return null;
      winner = from;
    }
    return winner === undefined
      ? null
      : this.match(winner, winner + quote.length);
  }
}

export function readSelection(): SelectionRead {
  const selection = window.getSelection();
  const root = document.body;
  if (
    !root ||
    !selection ||
    selection.rangeCount !== 1 ||
    selection.isCollapsed ||
    document.activeElement?.closest(excluded)
  )
    return { kind: "none" };
  const range = selection.getRangeAt(0);
  if (
    !root.contains(range.commonAncestorContainer) ||
    range.startContainer.parentElement?.closest(excluded) ||
    range.endContainer.parentElement?.closest(excluded)
  )
    return { kind: "none" };
  return new PageText(root).read(range);
}
