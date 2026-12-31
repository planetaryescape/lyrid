import type { SelectionQuote } from "./protocol";
import { matches } from "./reading/matches";
import { articleRoot } from "./reading/page-theme";

export type Passage = { range: Range; quote: SelectionQuote };
export type SelectionRead =
  | { kind: "none" }
  | { kind: "too_large" }
  | ({ kind: "ok" } & Passage);

const excluded =
  "nav, aside, footer, [role=complementary], [class~=sidebar], script, sup:has(a[href*=footnote]), sup:has(a[href*=fn]), [role=doc-noteref], style, noscript, template, svg, canvas, iframe, input, textarea, select, button, [hidden], [inert], [aria-hidden=true], [role=textbox], [contenteditable]:not([contenteditable=false])";
const block =
  "p,li,h1,h2,h3,h4,h5,h6,blockquote,pre,figcaption,td,th,div,section,article,header,footer,aside,main,dt,dd,figure";

type Locator = {
  text: string;
  occurrence?: number | null;
  paragraphHash?: string | null;
  paragraphIndex?: number | null;
};
function fold(value: string, offsets?: number[], keepCase = false) {
  let result = "";
  let gap = false;
  for (let i = 0; i < value.length; i++) {
    let char = value.charAt(i);
    if (char === "\u00ad" || char === "\u200b") continue;
    if (char === "[") {
      const marker = value.slice(i, i + 10).match(/^\[\d{1,5}\]/);
      if (marker) {
        i += marker[0].length - 1;
        continue;
      }
    }
    if (/\s/.test(char)) {
      gap = true;
      continue;
    }
    if (gap && result) {
      result += " ";
      offsets?.push(i - 1);
    }
    gap = false;
    if (char === "“" || char === "”") char = '"';
    if (char === "‘" || char === "’") char = "'";
    if ("‐‑‒–—−".includes(char)) char = "-";
    const lower = keepCase ? char : char.toLowerCase();
    result += lower.length === 1 ? lower : char;
    offsets?.push(i);
  }
  return result;
}

const visible = (element: Element) =>
  element.checkVisibility({ checkVisibilityCSS: true });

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

function surrounded(index: number, known: ReadonlyMap<number, number | null>) {
  if (known.has(index)) return known.get(index);
  let lo = index - 1;
  let hi = index + 1;
  while (lo >= 0 && !known.has(lo) && index - lo <= 8) lo--;
  while (!known.has(hi) && hi - index <= 8) hi++;
  const previous = known.get(lo);
  const next = known.get(hi);
  return previous != null && next != null && next - previous === hi - lo
    ? previous + index - lo
    : null;
}

export class PageText {
  private readonly text: string;
  private readonly folded: string;
  private readonly offsets: number[] = [];
  private readonly pieces: Piece[] = [];
  private readonly paragraphs: Paragraph[] = [];
  private readonly unseen = new Set<Element>();

  constructor(private readonly root: Element) {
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
            if (
              node.tagName === "SUP" &&
              /^\[?\d+\]?$/.test(node.textContent ?? "")
            )
              return NodeFilter.FILTER_REJECT;
            return NodeFilter.FILTER_SKIP;
          }
          return NodeFilter.FILTER_ACCEPT;
        },
      },
    );
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (!(node instanceof Text) || !node.parentElement) continue;
      if (!visible(node.parentElement)) {
        this.unseen.add(node.parentElement);
        continue;
      }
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
    this.folded = fold(text, this.offsets);
  }

  stale() {
    if (this.root !== articleRoot()) return true;
    for (const element of this.unseen) if (visible(element)) return true;
    return false;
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

  private corrected(
    index: number,
    quote: string,
    known: Map<number, number | null>,
  ) {
    const previous = known.get(index - 1);
    const next = known.get(index + 1);
    if (
      previous == null ||
      next == null ||
      next !== previous + 2 ||
      quote.length < 24
    )
      return null;
    const paragraph = this.paragraphs[previous + 1];
    if (!paragraph) return null;
    const positions: number[] = [];
    const text = fold(
      this.text.slice(paragraph.start, paragraph.end),
      positions,
    );
    const start = text.indexOf(quote.slice(0, 9));
    const end = text.indexOf(quote.slice(-9), start + 9) + 9;
    if (
      start < 0 ||
      Math.abs(end - start - quote.length) > 1 ||
      text.indexOf(quote.slice(0, 9), start + 1) !== -1 ||
      text.indexOf(quote.slice(-9), end - 8) !== -1
    )
      return null;
    const live = text.slice(start, end);
    let offset = 0;
    while (offset < quote.length && quote[offset] === live[offset]) offset++;
    if (
      live.slice(offset + Number(live.length >= quote.length)) !==
      quote.slice(offset + Number(live.length <= quote.length))
    )
      return null;
    if (!/[a-z]/.test(live[offset] ?? "") || !/[a-z]/.test(quote[offset] ?? ""))
      return null;
    return this.match(
      paragraph.start + positions[start]!,
      paragraph.start + positions[end - 1]! + 1,
    );
  }
  async locateAll(anchors: readonly Locator[]): Promise<(Passage | null)[]> {
    const quotes = anchors.map((anchor) => fold(anchor.text));
    const hits = matches(this.folded, quotes);
    const indices = new Map<string, Set<number>>();
    anchors.forEach(({ paragraphIndex }, i) => {
      if (paragraphIndex == null) return;
      const quote = quotes[i]!;
      if (!indices.has(quote)) indices.set(quote, new Set());
      indices.get(quote)!.add(paragraphIndex);
    });
    const known = new Map<number, number | null>();
    const candidates = await Promise.all(
      anchors.map(async (anchor, index) => {
        const quote = quotes[index] ?? "";
        const starts = hits.get(quote) ?? [];
        const printed = (start: number) =>
          this.text.slice(
            this.offsets[start],
            this.offsets[start + quote.length - 1]! + 1,
          );
        const exact = starts.filter((start) => printed(start) === anchor.text);
        const sure =
          starts.length === 1 &&
          (quote.length >= 24 ||
            fold(printed(starts[0]!), undefined, true) ===
              fold(anchor.text, undefined, true));
        const positions = indices.get(quote);
        if (positions && starts.length < positions.size) return [];
        const choices: { start: number; paragraph: number }[] = [];
        let previous = -1;
        let occurrence = 0;
        for (const start of exact.length ? exact : starts) {
          const raw = this.offsets[start]!;
          const paragraph =
            this.pieces[lowerBound(this.pieces, (p) => p.end <= raw)]
              ?.paragraph;
          if (paragraph === undefined) continue;
          occurrence = previous === paragraph ? occurrence + 1 : 0;
          previous = paragraph;
          if (anchor.occurrence != null && anchor.occurrence !== occurrence)
            continue;
          const record = this.paragraphs[paragraph];
          if (!record) continue;
          if (!sure) {
            if (!anchor.paragraphHash || !crypto.subtle) continue;
            record.hash ??= hash(this.text.slice(record.start, record.end));
          }
          choices.push({ start, paragraph });
        }
        const options = sure
          ? choices
          : (
              await Promise.all(
                choices.map(async (choice) =>
                  (await this.paragraphs[choice.paragraph]?.hash) ===
                  anchor.paragraphHash
                    ? choice
                    : null,
                ),
              )
            ).filter((c) => c !== null);
        if (options.length === 1 && anchor.paragraphIndex != null) {
          const old = known.get(anchor.paragraphIndex);
          const position = options[0]!.paragraph;
          known.set(
            anchor.paragraphIndex,
            old === undefined || old === position ? position : null,
          );
        }
        return options;
      }),
    );
    return candidates.map((options, i) => {
      const index = anchors[i]?.paragraphIndex;
      if (
        index != null &&
        !hits.get(quotes[i]!)?.length &&
        !anchors[i]?.occurrence
      )
        return this.corrected(index, quotes[i]!, known);
      let expected = index == null ? null : surrounded(index, known);
      if (index != null && expected == null && options.length > 1) {
        const sequence = [...(indices.get(quotes[i]!) ?? [])].sort(
          (a, b) => a - b,
        );
        if (sequence.length === options.length) {
          const delta = options[0]!.paragraph - sequence[0]!;
          if (
            sequence.every(
              (position, n) => options[n]!.paragraph === position + delta,
            )
          )
            expected = index + delta;
        }
      }
      const winners =
        options.length > 1
          ? options.filter((option) => option.paragraph === expected)
          : options;
      if (winners.length !== 1) return null;
      const start = winners[0]!.start;
      return this.match(
        this.offsets[start]!,
        this.offsets[start + quotes[i]!.length - 1]! + 1,
      );
    });
  }
}

let cached: PageText | undefined;
let observer: MutationObserver | undefined;
let dirty: (() => void) | undefined;

export function watchText(changed: () => void) {
  const invalidate = () => {
    cached = undefined;
    changed();
  };
  dirty = invalidate;
  observer = new MutationObserver(invalidate);
  observer.observe(document.body, {
    childList: true,
    characterData: true,
    subtree: true,
    attributes: true,
    attributeFilter: ["hidden", "inert", "aria-hidden", "contenteditable"],
  });
  return () => {
    observer?.disconnect();
    observer = undefined;
    cached = undefined;
    dirty = undefined;
  };
}

export function pageText() {
  if (!observer) return new PageText(articleRoot());
  if (observer.takeRecords().length) {
    cached = undefined;
    dirty?.();
  }
  cached ??= new PageText(articleRoot());
  return cached;
}

export function textRevealed() {
  if (!cached?.stale()) return false;
  cached = undefined;
  return true;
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
  return pageText().read(range);
}
