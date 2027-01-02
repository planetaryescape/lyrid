import { Schema } from "effect";
import { LineLook } from "../../story/StoryParts";

export const ArticleBlock = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("text"),
    index: Schema.Int,
    text: Schema.String,
    look: LineLook,
  }),
  Schema.Struct({
    kind: Schema.Literal("image"),
    url: Schema.String,
    alt: Schema.String,
  }),
]);
export type ArticleBlock = typeof ArticleBlock.Type;
export type TextBlock = Extract<ArticleBlock, { readonly kind: "text" }>;

type Look = LineLook["block"];
type Span = LineLook["spans"][number];
type Style = Span["style"];

const plain: Style = {
  bold: false,
  italic: false,
  code: false,
  struck: false,
  raised: false,
  lowered: false,
};

const entities: Readonly<Record<string, string>> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: "\u00a0",
  ndash: "\u2013",
  mdash: "\u2014",
  hellip: "\u2026",
  lsquo: "\u2018",
  rsquo: "\u2019",
  ldquo: "\u201c",
  rdquo: "\u201d",
  copy: "\u00a9",
};

function decodeEntities(text: string) {
  return text.replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (whole, name: string) => {
    if (!name.startsWith("#")) return entities[name] ?? whole;
    const hex = name[1] === "x" || name[1] === "X";
    const code = Number.parseInt(name.slice(hex ? 2 : 1), hex ? 16 : 10);
    return code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
  });
}

function attribute(tag: string, name: string) {
  const found = new RegExp(
    `\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`,
    "i",
  ).exec(tag);
  const value = found?.[1] ?? found?.[2] ?? found?.[3];
  return value === undefined ? undefined : decodeEntities(value);
}

function absolute(value: string | undefined, base: string) {
  if (!value || value.startsWith("#")) return undefined;
  try {
    const url = new URL(value, base || undefined).href;
    return /^(https?|mailto):/i.test(url) ? url : undefined;
  } catch {
    return undefined;
  }
}

const skipped = new Set(["script", "style", "svg", "noscript", "head"]);
const breaking = new Set(
  "address article aside blockquote caption dd details div dl dt figcaption figure footer h1 h2 h3 h4 h5 h6 header hr li main nav ol p pre section summary table tbody td tfoot th thead tr ul".split(
    " ",
  ),
);
const inline: Readonly<Record<string, Partial<Style>>> = {
  b: { bold: true },
  strong: { bold: true },
  i: { italic: true },
  em: { italic: true },
  cite: { italic: true },
  code: { code: true },
  kbd: { code: true },
  s: { struck: true },
  del: { struck: true },
  sup: { raised: true },
  sub: { lowered: true },
};

function fromHtml(html: string, base: string): ReadonlyArray<ArticleBlock> {
  const blocks: Array<ArticleBlock> = [];
  let index = 0;
  let text = "";
  let spans: Array<Span> = [];
  const styles: Array<{ tag: string; style: Partial<Style> }> = [];
  const lists: Array<{ ordered: boolean; count: number }> = [];
  let quote = 0;
  let pre = 0;
  let caption = 0;
  let heading = 0;
  let marker: string | null = null;
  let skip: string | null = null;

  const push = (value: string) => {
    let next = value;
    if (pre === 0) {
      next = next.replace(/[ \t\r\n\f]+/g, " ");
      if (text === "" || /[ \n]$/.test(text)) next = next.replace(/^ /, "");
    }
    if (!next) return;
    if (styles.length > 0) {
      spans.push({
        start: text.length,
        length: next.length,
        style: styles.reduce(
          (merged, entry) => ({ ...merged, ...entry.style }),
          plain,
        ),
      });
    }
    text += next;
  };

  const flush = () => {
    const done = text.trimEnd();
    if (done.trim()) {
      let block: Look = { _tag: "body" };
      if (pre > 0) block = { _tag: "code" };
      else if (heading > 0) block = { _tag: "heading", level: heading };
      else if (marker !== null)
        block = {
          _tag: "item",
          marker,
          depth: Math.max(0, lists.length - 1),
        };
      else if (quote > 0) block = { _tag: "quote" };
      else if (caption > 0) block = { _tag: "caption" };
      blocks.push({
        kind: "text",
        index,
        text: done,
        look: {
          block,
          spans: spans
            .map((span) => ({
              ...span,
              length: Math.min(span.length, done.length - span.start),
            }))
            .filter((span) => span.length > 0),
          before: [],
          after: [],
        },
      });
      index += 1;
      marker = null;
    }
    text = "";
    spans = [];
  };

  for (const [token] of html.matchAll(
    /<!--[\s\S]*?-->|<\/?[a-zA-Z](?:"[^"]*"|'[^']*'|[^'">])*>|[^<]+|</g,
  )) {
    if (token.startsWith("<!--")) continue;
    const tag = /^<(\/?)([a-zA-Z][\w-]*)/.exec(token);
    if (tag === null) {
      if (skip === null) push(decodeEntities(token));
      continue;
    }
    const closing = tag[1] === "/";
    const name = (tag[2] ?? "").toLowerCase();
    if (skip !== null) {
      if (closing && name === skip) skip = null;
      continue;
    }
    if (skipped.has(name)) {
      if (!closing && !token.endsWith("/>")) skip = name;
      continue;
    }
    if (breaking.has(name)) flush();
    if (name === "br") {
      if (text !== "") text += "\n";
    } else if (name === "img") {
      const url = absolute(attribute(token, "src"), base);
      if (url) {
        flush();
        blocks.push({
          kind: "image",
          url,
          alt: attribute(token, "alt") ?? "",
        });
      }
    } else if (name === "ul" || name === "ol") {
      if (closing) lists.pop();
      else {
        const start = Number.parseInt(attribute(token, "start") ?? "", 10);
        lists.push({
          ordered: name === "ol",
          count: Number.isNaN(start) ? 0 : start - 1,
        });
      }
      marker = null;
    } else if (name === "li") {
      const list = lists.at(-1);
      if (closing) marker = null;
      else if (list) {
        list.count += 1;
        marker = list.ordered ? `${list.count}.` : "•";
      } else marker = "•";
    } else if (name === "blockquote") quote += closing ? -1 : 1;
    else if (name === "pre") pre = Math.max(0, pre + (closing ? -1 : 1));
    else if (name === "figcaption") caption = closing ? 0 : 1;
    else if (/^h[1-6]$/.test(name)) heading = closing ? 0 : Number(name[1]);
    else if (name === "a" || inline[name]) {
      if (closing) {
        const at = styles.map((entry) => entry.tag).lastIndexOf(name);
        if (at >= 0) styles.splice(at, 1);
      } else if (name === "a") {
        const link = absolute(attribute(token, "href"), base);
        styles.push({ tag: name, style: link ? { link } : {} });
      } else styles.push({ tag: name, style: inline[name] ?? {} });
    }
  }
  flush();
  return blocks;
}

function fromPlain(content: string): ReadonlyArray<ArticleBlock> {
  return content
    .split(/\n\s*\n/)
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part, index) => {
      const heading = /^(#{1,6})\s+/.exec(part);
      let block: Look = { _tag: "body" };
      let text = part;
      if (heading) {
        block = { _tag: "heading", level: heading[1]?.length ?? 2 };
        text = part.slice(heading[0].length);
      } else if (part.startsWith("> ")) {
        block = { _tag: "quote" };
        text = part.replace(/^> ?/gm, "");
      } else if (/^[-*] /.test(part)) {
        block = { _tag: "item", marker: "•", depth: 0 };
        text = part.slice(2);
      }
      return {
        kind: "text",
        index,
        text,
        look: { block, spans: [], before: [], after: [] },
      };
    });
}

export function articleBlocks(
  html: string | undefined,
  content: string | undefined,
  base: string,
) {
  const parsed = html ? fromHtml(html, base) : [];
  return parsed.length > 0 ? parsed : fromPlain(content ?? "");
}
