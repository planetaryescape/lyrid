import { decodeHTML } from "entities";

const BLOCK_TAGS = new Set([
  "p",
  "li",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "blockquote",
  "pre",
  "figcaption",
]);

const VOID_TAGS = new Set([
  "area",
  "base",
  "br",
  "col",
  "embed",
  "hr",
  "img",
  "input",
  "link",
  "meta",
  "param",
  "source",
  "track",
  "wbr",
]);

const SKIP_TAGS = new Set(["script", "style", "noscript", "template"]);

const P_CLOSING_TAGS = new Set([
  "address",
  "article",
  "aside",
  "blockquote",
  "details",
  "div",
  "dl",
  "fieldset",
  "figcaption",
  "figure",
  "footer",
  "form",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "header",
  "hgroup",
  "hr",
  "main",
  "menu",
  "nav",
  "ol",
  "p",
  "pre",
  "section",
  "table",
  "ul",
]);

interface Frame {
  tag: string;
  isBlock: boolean;
  hasChildBlock: boolean;
  chunks: string[];
}

export interface AnchoredQuote {
  text: string;
  paragraphIndex: number;
  occurrence?: number;
}

export function normalizeQuoteText(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

export function extractParagraphs(html: string): string[] {
  const stack: Frame[] = [];
  const blocks: Frame[] = [];
  let skipDepth = 0;

  const closeTop = () => {
    const popped = stack.pop();
    if (!popped) return;
    if (SKIP_TAGS.has(popped.tag)) skipDepth = Math.max(0, skipDepth - 1);
  };

  const closeTag = (tag: string) => {
    for (let i = stack.length - 1; i >= 0; i--) {
      if (stack[i].tag === tag) {
        while (stack.length > i) closeTop();
        return;
      }
    }
  };

  const token =
    /<!--[\s\S]*?-->|<\/?([a-z][a-z0-9:-]*)(?:\s[^<>]*?)?\/?>|[^<]+/gi;
  for (const match of html.matchAll(token)) {
    const raw = match[0];
    if (raw.startsWith("<!--")) continue;
    if (!raw.startsWith("<")) {
      if (skipDepth > 0) continue;
      const decoded = decodeHTML(raw);
      for (const frame of stack) {
        if (frame.isBlock) frame.chunks.push(decoded);
      }
      continue;
    }
    const tag = match[1]?.toLowerCase();
    if (!tag) continue;
    if (raw.startsWith("</")) {
      closeTag(tag);
      continue;
    }
    const selfClosing = raw.endsWith("/>") || VOID_TAGS.has(tag);
    if (skipDepth === 0) {
      if (P_CLOSING_TAGS.has(tag)) {
        for (let i = stack.length - 1; i >= 0; i--) {
          if (stack[i].tag === "p") {
            while (stack.length > i) closeTop();
            break;
          }
          if (
            stack[i].tag === "ul" ||
            stack[i].tag === "ol" ||
            stack[i].tag === "table"
          )
            break;
        }
      }
      if (tag === "li") {
        for (let i = stack.length - 1; i >= 0; i--) {
          if (stack[i].tag === "li") {
            while (stack.length > i) closeTop();
            break;
          }
          if (stack[i].tag === "ul" || stack[i].tag === "ol") break;
        }
      }
    }
    if (selfClosing) continue;
    const isBlock = skipDepth === 0 && BLOCK_TAGS.has(tag);
    if (isBlock) {
      for (const ancestor of stack) {
        if (ancestor.isBlock) ancestor.hasChildBlock = true;
      }
    }
    const frame: Frame = {
      tag,
      isBlock,
      hasChildBlock: false,
      chunks: [],
    };
    stack.push(frame);
    if (isBlock) blocks.push(frame);
    if (SKIP_TAGS.has(tag)) skipDepth += 1;
  }

  return blocks
    .filter((frame) => !frame.hasChildBlock)
    .map((frame) => normalizeQuoteText(frame.chunks.join("")))
    .filter((text) => text.length > 0);
}

function commonSuffixLength(a: string, b: string): number {
  let matched = 0;
  let ia = a.length - 1;
  let ib = b.length - 1;
  while (ia >= 0 && ib >= 0 && a[ia] === b[ib]) {
    matched += 1;
    ia -= 1;
    ib -= 1;
  }
  return matched;
}

function commonPrefixLength(a: string, b: string): number {
  let matched = 0;
  const limit = Math.min(a.length, b.length);
  while (matched < limit && a[matched] === b[matched]) matched += 1;
  return matched;
}

function contextScore(
  before: string,
  after: string,
  prefix: string,
  suffix: string,
): number {
  const pre = prefix ? commonSuffixLength(before, prefix) : 0;
  const suf = suffix ? commonPrefixLength(after, suffix) : 0;
  return pre + suf;
}

function sliceBefore(
  paragraphs: readonly string[],
  index: number,
  offset: number,
  maxChars: number,
): string {
  if (maxChars <= 0) return "";
  const inPara = paragraphs[index]
    .slice(Math.max(0, offset - maxChars), offset)
    .trimEnd();
  if (inPara.length >= maxChars || index === 0) return inPara.slice(-maxChars);
  const prev = paragraphs[index - 1];
  const need = maxChars - inPara.length - (inPara.length > 0 ? 1 : 0);
  if (need <= 0) return inPara;
  const tail = prev.slice(Math.max(0, prev.length - need));
  return inPara.length > 0 ? `${tail} ${inPara}` : tail;
}

function sliceAfter(
  paragraphs: readonly string[],
  index: number,
  endOffset: number,
  maxChars: number,
): string {
  if (maxChars <= 0) return "";
  const para = paragraphs[index];
  const inPara = para.slice(endOffset, endOffset + maxChars).trimStart();
  if (inPara.length >= maxChars || index + 1 >= paragraphs.length)
    return inPara.slice(0, maxChars);
  const next = paragraphs[index + 1];
  const need = maxChars - inPara.length - (inPara.length > 0 ? 1 : 0);
  if (need <= 0) return inPara;
  const head = next.slice(0, need);
  return inPara.length > 0 ? `${inPara} ${head}` : head;
}

export function anchorQuoteInHtml(
  html: string,
  quote: string,
  options: { prefix?: string; suffix?: string; requireUnique?: boolean } = {},
): AnchoredQuote | null {
  return anchorQuoteInParagraphs(extractParagraphs(html), quote, options);
}

export function anchorQuoteInParagraphs(
  paragraphs: readonly string[],
  quote: string,
  options: {
    prefix?: string;
    suffix?: string;
    requireUnique?: boolean;
    minContext?: number;
  } = {},
): AnchoredQuote | null {
  const target = normalizeQuoteText(quote);
  if (!target) return null;
  if (paragraphs.length === 0) return null;

  const prefix = normalizeQuoteText(options.prefix ?? "");
  const suffix = normalizeQuoteText(options.suffix ?? "");
  const hasHints = Boolean(prefix || suffix);

  let best: AnchoredQuote | null = null;
  let bestScore =
    Math.min(options.minContext ?? 0, prefix.length + suffix.length) - 1;
  let tied = false;

  for (let i = 0; i < paragraphs.length; i++) {
    const paragraph = paragraphs[i];
    let from = 0;
    let occurrence = 0;
    while (from <= paragraph.length - target.length) {
      const start = paragraph.indexOf(target, from);
      if (start < 0) break;
      if (!hasHints && !options.requireUnique) {
        return { text: target, paragraphIndex: i, occurrence };
      }
      const before = sliceBefore(paragraphs, i, start, prefix.length);
      const after = sliceAfter(
        paragraphs,
        i,
        start + target.length,
        suffix.length,
      );
      const score = contextScore(before, after, prefix, suffix);
      if (score === bestScore) tied = true;
      if (score > bestScore) {
        tied = false;
        bestScore = score;
        best = { text: target, paragraphIndex: i, occurrence };
      }
      occurrence += 1;
      from = start + 1;
    }
  }

  const spans: { start: number; end: number; index: number }[] = [];
  let offset = 0;
  for (let i = 0; i < paragraphs.length; i++) {
    if (i > 0) offset += 1;
    const start = offset;
    offset += paragraphs[i].length;
    spans.push({ start, end: offset, index: i });
  }
  const joined = paragraphs.join(" ");

  let from = 0;
  let spanCursor = 0;
  while (from <= joined.length - target.length) {
    const start = joined.indexOf(target, from);
    if (start < 0) break;
    while (spanCursor < spans.length && spans[spanCursor].end <= start) {
      spanCursor += 1;
    }
    const span = spans[spanCursor];
    if (span) {
      const end = start + target.length;
      const isSpanning = end > span.end;
      if (!best && !hasHints && !options.requireUnique) {
        return { text: target, paragraphIndex: span.index };
      }
      if (isSpanning && (hasHints || options.requireUnique)) {
        const before = joined
          .slice(Math.max(0, start - prefix.length - 1), start)
          .trimEnd()
          .slice(-prefix.length);
        const after = joined
          .slice(end, end + suffix.length + 1)
          .trimStart()
          .slice(0, suffix.length);
        const score = contextScore(before, after, prefix, suffix);
        if (score === bestScore) tied = true;
        if (score > bestScore) {
          tied = false;
          bestScore = score;
          best = { text: target, paragraphIndex: span.index };
        }
      }
    }
    from = start + 1;
  }

  return tied && options.requireUnique ? null : best;
}
