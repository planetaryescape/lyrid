import { firstText } from "../../firstText";

type Style = "words" | "marks" | "escaped" | "html";

type Html =
  | { readonly type: "text"; readonly source: string; readonly text: string }
  | {
      readonly type: "element";
      source: string;
      readonly tag: string;
      readonly open: string;
      readonly attributes: ReadonlyMap<string, string>;
      readonly children: Array<Html>;
    };

type Element = Extract<Html, { type: "element" }>;

interface Piece {
  readonly words: string;
  readonly html: string;
}

interface Block {
  readonly start: number;
  readonly end: number;
  readonly html: string;
}

const item = /^(\s*)(?:[-•]|(\d{1,9})[.)])\s+/;
const heading = /^#{1,6}\s+/;
const rule = /^\s*-{3,}\s*$/;
const code = /^(?:``(.+?)``|`([^`\n]+)`)/;
const underlined = /^<u>((?:\\[\\<]|(?!<\/u>)[\s\S])+)<\/u>/;
const bare = /^(?:https?:\/\/|mailto:|tel:|\/|#|\?|\.\.?\/)/;
const voids = new Set(["br", "hr", "img", "input", "meta", "link", "wbr"]);

const entities: Readonly<Record<string, string>> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: "\u00a0",
};

const decode = (text: string) =>
  text.replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z]+);/g, (whole, name: string) => {
    if (!name.startsWith("#")) return entities[name] ?? whole;
    const hex = name[1] === "x";
    const value = parseInt(name.slice(hex ? 2 : 1), hex ? 16 : 10);
    return value <= 0x10ffff ? String.fromCodePoint(value) : whole;
  });

function parse(html: string): Array<Html> {
  const root: Array<Html> = [];
  const stack: Array<{ node: Element; from: number }> = [];
  const push = (node: Html) =>
    (stack[stack.length - 1]?.node.children ?? root).push(node);
  const token =
    /<!--[\s\S]*?-->|<\/([a-zA-Z][\w:-]*)\s*>|<([a-zA-Z][\w:-]*)((?:[^>"']|"[^"]*"|'[^']*')*)>|[^<]+|</g;
  const finish = (entry: { node: Element; from: number }, to: number) => {
    entry.node.source = html.slice(entry.from, to);
  };
  for (const found of html.matchAll(token)) {
    const [whole, closing, opening, rest] = found;
    const from = found.index;
    const to = from + whole.length;
    if (whole.startsWith("<!--")) continue;
    if (closing !== undefined) {
      const tag = closing.toLowerCase();
      if (!stack.some((entry) => entry.node.tag === tag)) continue;
      for (let entry = stack.pop(); entry; entry = stack.pop()) {
        finish(entry, to);
        if (entry.node.tag === tag) break;
      }
    } else if (opening !== undefined) {
      const tag = opening.toLowerCase();
      const attributes = new Map(
        [
          ...(rest ?? "").matchAll(
            /([^\s"'=/]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g,
          ),
        ].map((part) => [
          (part[1] ?? "").toLowerCase(),
          decode(part[2] ?? part[3] ?? part[4] ?? ""),
        ]),
      );
      const node: Element = {
        type: "element",
        source: whole,
        tag,
        open: whole,
        attributes,
        children: [],
      };
      push(node);
      if (!voids.has(tag) && !whole.endsWith("/>")) stack.push({ node, from });
    } else {
      push({ type: "text", source: whole, text: decode(whole) });
    }
  }
  for (let entry = stack.pop(); entry; entry = stack.pop()) {
    finish(entry, html.length);
  }
  return root;
}

const safe = (text: string) =>
  text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");

const blank = (line: string) => /^\s*$/.test(line);
const indent = (line: string) => line.length - line.trimStart().length;
const split = (text: string) => text.split("\n");

function opens(line: string): boolean {
  return (
    line.startsWith(">") ||
    item.test(line) ||
    heading.test(line) ||
    rule.test(line)
  );
}

function guarded(line: string): string {
  const mark = /^(\s*(?:\d{1,9})?)\\*(?=[#>•.)-])/.exec(line);
  const lead = mark?.[1] ?? "";
  if (!mark || !opens(lead + line.slice(mark[0].length))) return line;
  return `${lead}\\${line.slice(lead.length)}`;
}

function unguarded(line: string): string {
  const mark = /^(\s*(?:\d{1,9})?)\\+(?=[#>•.)-])/.exec(line);
  const lead = mark?.[1] ?? "";
  if (!mark || !opens(lead + line.slice(mark[0].length))) return line;
  return lead + line.slice(lead.length + 1);
}

function special(text: string, linked: boolean): boolean {
  switch (text[0]) {
    case "*":
    case "`":
    case "~":
      return true;
    case "<":
      return /^<\/?u>/.test(text);
    case "[":
      return linked;
    case "]":
      return linked || text[1] === "(";
    case undefined:
    default:
      return false;
  }
}

const escaped = (text: string, linked: boolean) =>
  text.replace(
    /(\\*)([*`~[\]<])/g,
    (whole: string, slashes: string, mark: string, at: number) =>
      special(text.slice(at + slashes.length), linked)
        ? `${slashes}${slashes}\\${mark}`
        : whole,
  );

function escape(text: string, linked: boolean): string | undefined {
  if (text[0] !== "\\" || !special(text.replace(/^\\+/, ""), linked)) {
    return undefined;
  }
  return text[1];
}

function closed(text: string, next: string, linked: boolean): string {
  if (!special(next, linked)) return text;
  return text + (/\\*$/.exec(text)?.[0] ?? "");
}

function address(text: string): string | undefined {
  const scheme = /^\s*([A-Za-z][A-Za-z0-9+.-]*):/.exec(text)?.[1];
  if (
    text.trim() === "" ||
    ["javascript", "data", "vbscript"].includes(scheme?.toLowerCase() ?? "")
  ) {
    return undefined;
  }
  return text;
}

function destination(text: string): string {
  let depth = 0;
  const balanced = Array.from(text).every((char) => {
    if (char === "(") depth += 1;
    if (char === ")") depth -= 1;
    return depth >= 0 && !/\s/.test(char) && char !== "<" && char !== ">";
  });
  if (balanced && depth === 0 && bare.test(text)) return text;
  const held = text
    .replaceAll("<", "%3C")
    .replaceAll(">", "%3E")
    .replaceAll("\n", "%0A");
  return `<${held}>`;
}

function link(text: string) {
  let at = 1;
  let depth = 1;
  while (at < text.length) {
    const rest = text.slice(at);
    if (escape(rest, true) !== undefined) {
      at += 2;
      continue;
    }
    const held = code.exec(rest);
    if (held) {
      at += held[0].length;
      continue;
    }
    if (text[at] === "[") depth += 1;
    if (text[at] === "]") depth -= 1;
    if (depth === 0) break;
    at += 1;
  }
  const words = text.slice(1, at);
  const rest = text.slice(at + 1);
  if (depth !== 0 || words === "" || rest[0] !== "(") return undefined;
  const place = rest.slice(1);
  let target: string;
  let size: number;
  const angled = /^<([^<>\n]+)>\)/.exec(place);
  if (angled) {
    target = angled[1] ?? "";
    size = at + 2 + angled[0].length;
  } else {
    let open = 1;
    let end = 0;
    for (; end < place.length; end += 1) {
      const char = place[end] ?? "";
      if (char === "(") open += 1;
      if (char === ")") open -= 1;
      if (open === 0 || /\s/.test(char)) break;
    }
    target = place.slice(0, end);
    if (open !== 0 || !bare.test(target)) return undefined;
    size = at + 2 + end + 1;
  }
  const found = address(target);
  return found === undefined ? undefined : { words, address: found, size };
}

interface Run {
  readonly mark: string;
  readonly size: number;
  readonly opens: boolean;
  readonly closes: boolean;
  left: number;
  passed: boolean;
  ends: string;
  starts: string;
}

function pairs(open: Run, close: Run): boolean {
  if (
    open.mark !== close.mark ||
    !open.opens ||
    open.passed ||
    open.left <= 0 ||
    (open.mark !== "*" && open.left <= 1)
  ) {
    return false;
  }
  const both = (open.opens && open.closes) || (close.opens && close.closes);
  return (
    open.mark !== "*" ||
    !both ||
    (open.size + close.size) % 3 !== 0 ||
    (open.size % 3 === 0 && close.size % 3 === 0)
  );
}

function runTag(mark: string, size: number): string {
  if (mark === "~") return "s";
  return size === 2 ? "strong" : "em";
}

function runSize(mark: string, shortest: number): 1 | 2 {
  if (mark === "~") return 2;
  return shortest >= 2 ? 2 : 1;
}

function pair(runs: ReadonlyMap<number, Run>) {
  const order = [...runs.entries()];
  order.forEach(([, close], place) => {
    let first = place - 1;
    while (
      first >= 0 &&
      close.closes &&
      close.left > 0 &&
      (close.mark === "*" || close.left > 1)
    ) {
      const open = order[first]?.[1];
      if (!open || !pairs(open, close)) {
        first -= 1;
        continue;
      }
      const size = runSize(open.mark, Math.min(open.left, close.left));
      const name = runTag(open.mark, size);
      open.left -= size;
      open.starts = `<${name}>${open.starts}`;
      close.left -= size;
      close.ends += `</${name}>`;
      for (const [, between] of order.slice(first + 1, place)) {
        between.passed = true;
      }
    }
  });
}

function inline(text: string, linked = false): string {
  const parts: Array<string> = [];
  const runs = new Map<number, Run>();
  let at = 0;

  while (at < text.length) {
    const rest = text.slice(at);
    const next = rest[0] ?? "";
    const plainWords = /^[^\\`[<*~\n]+/.exec(rest)?.[0];
    const literal = escape(rest, linked);
    let size = 1;
    let handled = true;
    if (plainWords !== undefined) {
      parts.push(safe(plainWords));
      size = plainWords.length;
    } else if (literal !== undefined) {
      parts.push(safe(literal));
      size = 2;
    } else if (next === "`") {
      const found = code.exec(rest);
      if (found) {
        parts.push(`<code>${safe(found[1] ?? found[2] ?? "")}</code>`);
        size = found[0].length;
      } else handled = false;
    } else if (next === "[") {
      const found = link(rest);
      if (found) {
        parts.push(
          `<a href="${safe(found.address)}">${inline(found.words, true)}</a>`,
        );
        size = found.size;
      } else handled = false;
    } else if (next === "<") {
      const found = underlined.exec(rest);
      if (found) {
        parts.push(`<u>${inline(found[1] ?? "", linked)}</u>`);
        size = found[0].length;
      } else handled = false;
    } else if (next === "*" || next === "~") {
      while (rest[size] === next) size += 1;
      const after = rest[size];
      const before = text[at - 1];
      runs.set(parts.length, {
        mark: next,
        size,
        opens: after !== undefined && !/\s/.test(after),
        closes: before !== undefined && !/\s/.test(before),
        left: size,
        passed: false,
        ends: "",
        starts: "",
      });
      parts.push("");
    } else handled = false;
    if (!handled) parts.push(next === "\n" ? "<br>" : safe(next));
    at += size;
  }
  pair(runs);
  for (const [index, run] of runs) {
    parts[index] = run.ends + run.mark.repeat(run.left) + run.starts;
  }
  return parts.join("");
}

function listOpening(ordered: boolean, number: number): string {
  if (!ordered) return "<ul>";
  return number === 1 ? "<ol>" : `<ol start="${number}">`;
}

function list(lines: ReadonlyArray<string>, from: number) {
  let index = from;
  const first = item.exec(lines[index] ?? "");
  const deeper = (first?.[1]?.length ?? 0) + 2;
  const ordered = first?.[2] !== undefined;
  let width = 0;
  const items: Array<Array<string>> = [];
  while (index < lines.length) {
    const line = lines[index] ?? "";
    const mark = item.exec(line);
    if (mark && (mark[1]?.length ?? 0) < deeper) {
      if ((mark[2] !== undefined) !== ordered) break;
      width = mark[0].length;
      items.push([line.slice(mark[0].length)]);
    } else if (blank(line)) {
      const next = lines.slice(index).find((other) => !blank(other));
      if (next === undefined || indent(next) < deeper) break;
      items[items.length - 1]?.push("");
    } else if (indent(line) >= deeper) {
      items[items.length - 1]?.push(line.slice(Math.min(indent(line), width)));
    } else break;
    index += 1;
  }
  const number = Number(first?.[2] ?? 1);
  const open = listOpening(ordered, number);
  const body = items
    .map((lines) => `<li>${joinedBlocks(blocks(lines))}</li>`)
    .join("");
  return { html: open + body + (ordered ? "</ol>" : "</ul>"), end: index };
}

const joinedBlocks = (found: ReadonlyArray<Block>) =>
  found.map((block) => block.html).join("");

function blocks(lines: ReadonlyArray<string>): Array<Block> {
  const result: Array<Block> = [];
  let paragraph: Array<string> = [];
  let index = 0;

  const add = (start: number, html: string) =>
    result.push({ start, end: index, html });
  const close = () => {
    if (paragraph.length === 0) return;
    const words = inline(paragraph.map(unguarded).join("\n"));
    add(index - paragraph.length, `<p>${words}</p>`);
    paragraph = [];
  };

  while (index < lines.length) {
    const start = index;
    const line = lines[index] ?? "";
    const fence = /^\s*(`{3,})([^\s`]*)\s*$/.exec(line);
    const end = fence
      ? lines.findIndex((other, at) => at > index && other.trim() === fence[1])
      : -1;
    const head = heading.exec(line);
    if (fence && end >= 0) {
      close();
      const kind = fence[2] ? ` class="language-${safe(fence[2])}"` : "";
      const words = safe(lines.slice(index + 1, end).join("\n"));
      index = end + 1;
      add(start, `<pre><code${kind}>${words}</code></pre>`);
    } else if (blank(line)) {
      close();
      index += 1;
    } else if (rule.test(line)) {
      close();
      index += 1;
      add(start, "<hr>");
    } else if (item.test(line)) {
      close();
      const found = list(lines, index);
      index = found.end;
      add(start, found.html);
    } else if (head) {
      close();
      index += 1;
      add(start, `<h3>${inline(line.slice(head[0].length))}</h3>`);
    } else if (line.startsWith(">")) {
      close();
      const quoted: Array<string> = [];
      for (
        let mark = /^>\s?/.exec(lines[index] ?? "");
        mark && index < lines.length;
        mark = /^>\s?/.exec(lines[index] ?? "")
      ) {
        quoted.push((lines[index] ?? "").slice(mark[0].length));
        index += 1;
      }
      add(start, `<blockquote>${joinedBlocks(blocks(quoted))}</blockquote>`);
    } else {
      paragraph.push(line);
      index += 1;
    }
  }
  close();
  return result;
}

const children = (node: Html) => (node.type === "element" ? node.children : []);

function find(nodes: ReadonlyArray<Html>, tag: string): ReadonlyArray<Element> {
  return nodes.flatMap((node) =>
    node.type === "element"
      ? [...(node.tag === tag ? [node] : []), ...find(node.children, tag)]
      : [],
  );
}

function span(node: Html, style: Style, linked: boolean): string {
  if (node.type === "text") {
    if (style === "escaped") return escaped(node.text, linked);
    return style === "html" ? safe(node.text) : node.text;
  }
  if (node.tag === "br") return "\n";
  const nodes = node.children;
  if (style === "words") return spans(nodes, style);
  const html = style === "html";

  const wrapped = (words: string, open: string, close: string) =>
    words
      .split(/\n{2,}/)
      .map((part) => {
        const core = part.trim();
        if (core === "") return part;
        const lead = /^\s*/.exec(part)?.[0] ?? "";
        const trail = part.slice(lead.length + core.length);
        const inside =
          style === "escaped" && !open.startsWith("`")
            ? closed(core, close, linked || open === "[")
            : core;
        return `${lead}${open}${inside}${close}${trail}`;
      })
      .join("\n\n");
  const marked = (tag: string, mark: string) =>
    html
      ? wrapped(spans(nodes, style, linked), `<${tag}>`, `</${tag}>`)
      : wrapped(spans(nodes, style, linked), mark, mark);

  switch (node.tag) {
    case "strong":
    case "b":
      return marked("strong", "**");
    case "em":
    case "i":
      return marked("em", "*");
    case "s":
    case "del":
    case "strike":
      return marked("s", "~~");
    case "u":
      return wrapped(spans(nodes, style, linked), "<u>", "</u>");
    case "code": {
      const words = spans(nodes, "words");
      if (html) return wrapped(safe(words), "<code>", "</code>");
      const mark = words.includes("`") ? "``" : "`";
      return wrapped(words, mark, mark);
    }
    case "a": {
      const target = address(node.attributes.get("href") ?? "");
      if (target === undefined) return spans(nodes, style, linked);
      const inside = spans(nodes, style, true);
      return html
        ? wrapped(inside, `<a href="${safe(target)}">`, "</a>")
        : wrapped(inside, "[", `](${destination(target)})`);
    }
    default:
      return spans(nodes, style, linked);
  }
}

function spans(
  nodes: ReadonlyArray<Html>,
  style: Style,
  linked = false,
): string {
  const parts = nodes.map((node) => span(node, style, linked));
  if (style !== "escaped") return parts.join("");
  return parts.reduceRight(
    (after, part) => closed(part, after, linked) + after,
    "",
  );
}

function leaf(
  nodes: ReadonlyArray<Html>,
  style: Style,
  isHeading = false,
): string {
  const words = spans(nodes, style).trim();
  if (style !== "marks" || words === "") return words;
  const lead = isHeading ? "### " : "";
  const tag = isHeading ? "h3" : "p";
  const wanted = spans(nodes, "html")
    .trim()
    .split(/\n(?:[^\S\n]*\n)+/)
    .filter((part) => part !== "")
    .map((part) => `<${tag}>${part.replaceAll("\n", "<br>")}</${tag}>`)
    .join("");
  if (joinedBlocks(blocks(split(lead + words))) === wanted) {
    return lead + words;
  }
  const careful = spans(nodes, "escaped").trim();
  return isHeading ? lead + careful : split(careful).map(guarded).join("\n");
}

function joined(element: Element, style: Style): string {
  return pieces(element.children, style)
    .filter((piece) => piece.words !== "")
    .reduce((result, piece) => {
      if (result === "") return piece.words;
      const nested = element.tag === "li" && item.test(piece.words);
      return result + (nested ? "\n" : "\n\n") + piece.words;
    }, "");
}

function block(element: Element, style: Style): string | undefined {
  const marks = style === "marks";
  switch (element.tag) {
    case "p":
      return leaf(element.children, style);
    case "div":
    case "section":
    case "article":
      return joined(element, style);
    case "h1":
    case "h2":
    case "h3":
    case "h4":
    case "h5":
    case "h6":
      return leaf(element.children, style, true);
    case "hr":
      return marks ? "---" : "";
    case "pre": {
      const words = spans(element.children, "words");
      if (!marks) return words;
      const name =
        find(element.children, "code")[0]?.attributes.get("class") ?? "";
      const kind = name.startsWith("language-") ? name.slice(9) : "";
      const longest = Math.max(
        0,
        ...(words.match(/`+/g) ?? []).map((found) => found.length),
      );
      const fence = "`".repeat(Math.max(3, longest + 1));
      return `${fence}${kind}\n${words}\n${fence}`;
    }
    case "blockquote": {
      const words = joined(element, style);
      if (!marks) return words;
      return split(words)
        .map((line) => (line === "" ? ">" : `> ${line}`))
        .join("\n");
    }
    case "ul":
    case "ol": {
      const start =
        Number(firstText(element.attributes.get("start"), "1")) || 1;
      return element.children
        .filter(
          (node): node is Element =>
            node.type === "element" && node.tag === "li",
        )
        .map((node, index) => {
          const mark = element.tag === "ol" ? `${start + index}. ` : "- ";
          const gap = " ".repeat(mark.length);
          return (
            mark +
            split(joined(node, style))
              .map((line, at) => (at === 0 || line === "" ? line : gap + line))
              .join("\n")
          );
        })
        .join("\n");
    }
    default:
      return undefined;
  }
}

function pieces(nodes: ReadonlyArray<Html>, style: Style): Array<Piece> {
  const result: Array<Piece> = [];
  let loose: Array<Html> = [];
  let html = "";
  const close = () => {
    if (loose.length > 0) result.push({ words: leaf(loose, style), html });
    loose = [];
    html = "";
  };
  for (const node of nodes) {
    const words = node.type === "element" ? block(node, style) : undefined;
    if (words !== undefined) {
      close();
      result.push({ words, html: node.source });
    } else {
      loose.push(node);
      html += node.source;
    }
  }
  close();
  return result;
}

const read = (html: string, style: Style) => pieces(parse(html), style);

const words = (found: ReadonlyArray<Piece>) =>
  found
    .map((piece) => piece.words)
    .filter((text) => text !== "")
    .join("\n\n");

const key = (piece: Piece) => (piece.words === "" ? piece.html : piece.words);

function links(html: string): ReadonlyMap<string, string> {
  const result = new Map<string, string>();
  const visit = (node: Html) => {
    if (node.type === "element" && node.tag === "a") {
      const target = node.attributes.get("href");
      if (target !== undefined) {
        result.set(`<a href="${safe(target)}">`, node.open);
      }
    }
    children(node).forEach(visit);
  };
  parse(html).forEach(visit);
  return result;
}

function matches(
  old: ReadonlyArray<string>,
  next: ReadonlyArray<string>,
): ReadonlyMap<number, number> {
  const width = next.length + 1;
  const table = new Int32Array((old.length + 1) * width);
  const at = (i: number, j: number) => table[i * width + j] ?? 0;
  for (let i = old.length - 1; i >= 0; i -= 1) {
    for (let j = next.length - 1; j >= 0; j -= 1) {
      table[i * width + j] =
        old[i] === next[j]
          ? at(i + 1, j + 1) + 1
          : Math.max(at(i + 1, j), at(i, j + 1));
    }
  }
  const found = new Map<number, number>();
  for (let i = 0, j = 0; i < old.length && j < next.length;) {
    if (old[i] === next[j]) {
      found.set(i, j);
      i += 1;
      j += 1;
    } else if (at(i + 1, j) >= at(i, j + 1)) i += 1;
    else j += 1;
  }
  return found;
}

function runs(lines: ReadonlyArray<string>) {
  const result: Array<{ start: number; end: number }> = [];
  lines.forEach((line, index) => {
    if (blank(line)) return;
    const last = result[result.length - 1];
    if (last && last.end === index) last.end = index + 1;
    else result.push({ start: index, end: index + 1 });
  });
  return result;
}

const between = (
  lines: ReadonlyArray<string>,
  place: { readonly start: number; readonly end: number },
) => lines.slice(place.start, place.end).join("\n").trimEnd();

function places(
  found: ReadonlyArray<Piece>,
  lines: ReadonlyArray<string>,
  fresh: ReadonlyArray<Block>,
) {
  const next = runs(lines);
  const old = found.map((piece) => {
    const own = split(piece.words);
    return runs(own).map((place) => between(own, place));
  });
  const matched = matches(
    old.flat(),
    next.map((place) => between(lines, place)),
  );
  let start = 0;
  return found.map((piece, at) => {
    const parts = old[at] ?? [];
    const from = start;
    start += parts.length;
    const hits = parts.flatMap((_, offset) => {
      const hit = matched.get(from + offset);
      return hit === undefined ? [] : [hit];
    });
    const first = hits[0];
    const last = hits[hits.length - 1];
    if (
      hits.length !== parts.length ||
      first === undefined ||
      last === undefined ||
      last - first !== parts.length - 1
    ) {
      return undefined;
    }
    const place = {
      start: next[first]?.start ?? 0,
      end: next[last]?.end ?? 0,
    };
    const whole = fresh.every(
      (block) =>
        block.end <= place.start ||
        block.start >= place.end ||
        (block.start >= place.start && block.end <= place.end),
    );
    return whole && between(lines, place) === piece.words.trimEnd()
      ? place
      : undefined;
  });
}

export function noteHtml(text: string, original?: string): string {
  const lines = split(text.trimStart());
  const fresh = blocks(lines);
  const found = original === undefined ? [] : read(original, "marks");
  if (
    original === undefined ||
    (!original.includes("<img") && found.every((piece) => piece.words === ""))
  ) {
    return joinedBlocks(fresh);
  }
  const held = links(original);
  const placed = places(found, lines, fresh);
  let result = "";
  let waiting = 0;

  const rewrite = () => {
    let html = fresh[waiting]?.html ?? "";
    waiting += 1;
    for (const [plainTag, tag] of held) html = html.replaceAll(plainTag, tag);
    result += html;
  };

  found.forEach((piece, index) => {
    const place = placed[index];
    if (place) {
      while ((fresh[waiting]?.start ?? Infinity) < place.start) rewrite();
      while ((fresh[waiting]?.start ?? Infinity) < place.end) waiting += 1;
      result += piece.html;
    } else if (piece.words === "") {
      result += piece.html;
    } else {
      const end =
        placed.slice(index).find((other) => other !== undefined)?.start ??
        lines.length;
      if ((fresh[waiting]?.start ?? Infinity) < end) rewrite();
    }
  });
  while (waiting < fresh.length) rewrite();
  return result;
}

export const noteText = (html: string) => words(read(html, "marks"));

export const htmlPlain = (html: string) => words(read(html, "words"));

export const notePlain = (text: string) => htmlPlain(noteHtml(text));

function changes(old: ReadonlyArray<Piece>, next: ReadonlyArray<Piece>) {
  const matched = matches(old.map(key), next.map(key));
  const kept: Array<Array<Piece>> = old.map(() => []);
  const added: Array<Array<Piece>> = [...old.map(() => []), []];
  let from = 0;
  let start = 0;
  for (let index = 0; index <= old.length; index += 1) {
    const place = index < old.length ? matched.get(index) : next.length;
    if (place === undefined) continue;
    const shared = Math.min(index - from, place - start);
    for (let step = 0; step < shared; step += 1) {
      kept[from + step] = next.slice(start + step, start + step + 1);
    }
    added[index] = next.slice(start + shared, place);
    if (index < old.length) kept[index] = next.slice(place, place + 1);
    from = index + 1;
    start = place + 1;
  }
  return { kept, added };
}

export function mergedNote(mine: string, base: string, theirs: string): string {
  const before = read(base, "marks");
  const phone = changes(before, read(mine, "marks"));
  const site = changes(before, read(theirs, "marks"));
  const same = (a: ReadonlyArray<Piece>, b: ReadonlyArray<Piece>) =>
    a.length === b.length &&
    a.every((piece, at) => key(piece) === key(b[at] ?? piece));

  const settled = (
    old: ReadonlyArray<Piece>,
    local: ReadonlyArray<Piece>,
    remote: ReadonlyArray<Piece>,
  ) => {
    if (same(local, old) || same(local, remote)) return remote;
    return same(remote, old) ? local : [...remote, ...local];
  };

  const result: Array<Piece> = [];
  for (let index = 0; index <= before.length; index += 1) {
    result.push(
      ...settled([], phone.added[index] ?? [], site.added[index] ?? []),
    );
    const held = before[index];
    if (held === undefined) break;
    result.push(
      ...settled([held], phone.kept[index] ?? [], site.kept[index] ?? []),
    );
  }
  return result.map((piece) => piece.html).join("");
}
