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

const NAMED_ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  ndash: "\u2013",
  mdash: "\u2014",
  hellip: "\u2026",
  lsquo: "\u2018",
  rsquo: "\u2019",
  ldquo: "\u201c",
  rdquo: "\u201d",
  laquo: "\u00ab",
  raquo: "\u00bb",
  copy: "\u00a9",
  reg: "\u00ae",
  trade: "\u2122",
  times: "\u00d7",
  divide: "\u00f7",
  minus: "\u2212",
  middot: "\u00b7",
  bull: "\u2022",
  thinsp: " ",
  ensp: " ",
  emsp: " ",
};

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

export function decodeHtmlEntities(input: string): string {
  return input.replace(
    /&(?:#x([0-9a-f]+)|#(\d+)|([a-z][a-z0-9]*));/gi,
    (full, hex, dec, named) => {
      if (hex) {
        const code = Number.parseInt(hex, 16);
        return Number.isFinite(code) && code > 0 && code <= 0x10ffff
          ? String.fromCodePoint(code)
          : full;
      }
      if (dec) {
        const code = Number.parseInt(dec, 10);
        return Number.isFinite(code) && code > 0 && code <= 0x10ffff
          ? String.fromCodePoint(code)
          : full;
      }
      if (named) {
        const hit = NAMED_ENTITIES[named.toLowerCase()];
        if (hit !== undefined) return hit;
      }
      return full;
    },
  );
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
      const decoded = decodeHtmlEntities(raw);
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

function pickBest<T extends { before: string; after: string }>(
  candidates: readonly T[],
  prefix: string,
  suffix: string,
): T {
  if (candidates.length === 1 || (!prefix && !suffix)) return candidates[0];
  let best = candidates[0];
  let bestScore = contextScore(best.before, best.after, prefix, suffix);
  for (let i = 1; i < candidates.length; i++) {
    const score = contextScore(
      candidates[i].before,
      candidates[i].after,
      prefix,
      suffix,
    );
    if (score > bestScore) {
      best = candidates[i];
      bestScore = score;
    }
  }
  return best;
}

export function anchorQuoteInHtml(
  html: string,
  quote: string,
  options: { prefix?: string; suffix?: string } = {},
): AnchoredQuote | null {
  const target = normalizeQuoteText(quote);
  if (!target) return null;
  const paragraphs = extractParagraphs(html);
  if (paragraphs.length === 0) return null;

  const prefix = normalizeQuoteText(options.prefix ?? "");
  const suffix = normalizeQuoteText(options.suffix ?? "");

  const singleMatches: {
    paragraphIndex: number;
    occurrence: number;
    before: string;
    after: string;
  }[] = [];

  for (let i = 0; i < paragraphs.length; i++) {
    const paragraph = paragraphs[i];
    let from = 0;
    let occurrence = 0;
    while (from <= paragraph.length - target.length) {
      const start = paragraph.indexOf(target, from);
      if (start < 0) break;
      const before = [paragraphs[i - 1], paragraph.slice(0, start)]
        .filter(Boolean)
        .join(" ")
        .trim();
      const after = [paragraph.slice(start + target.length), paragraphs[i + 1]]
        .filter(Boolean)
        .join(" ")
        .trim();
      singleMatches.push({ paragraphIndex: i, occurrence, before, after });
      occurrence += 1;
      from = start + 1;
    }
  }

  if (singleMatches.length > 0) {
    const chosen = pickBest(singleMatches, prefix, suffix);
    return {
      text: target,
      paragraphIndex: chosen.paragraphIndex,
      occurrence: chosen.occurrence,
    };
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
  const multiMatches: {
    paragraphIndex: number;
    before: string;
    after: string;
  }[] = [];

  let from = 0;
  while (from <= joined.length - target.length) {
    const start = joined.indexOf(target, from);
    if (start < 0) break;
    const span =
      spans.find((item) => start >= item.start && start < item.end) ??
      spans.find((item) => item.start >= start);
    if (span) {
      multiMatches.push({
        paragraphIndex: span.index,
        before: joined.slice(Math.max(0, start - 200), start).trim(),
        after: joined
          .slice(start + target.length, start + target.length + 200)
          .trim(),
      });
    }
    from = start + 1;
  }

  if (multiMatches.length === 0) return null;
  const chosen = pickBest(multiMatches, prefix, suffix);
  return {
    text: target,
    paragraphIndex: chosen.paragraphIndex,
  };
}
