import type { FeedEntry } from "./sourcesModel";

const sizeLimit = 2 * 1024 * 1024;
const entryLimit = 2000;
const batchCount = 10;
const batchBytes = 32 * 1024;

const messages: Readonly<
  Record<"size" | "count" | "empty" | "invalid", string>
> = {
  size: "Choose an OPML file no larger than 2 MiB.",
  count: "Import up to 2,000 feeds at a time.",
  empty: "This file contains no feed URLs.",
  invalid: "Choose a valid OPML or XML file.",
};

export type OpmlParseResult =
  | { readonly ok: true; readonly entries: ReadonlyArray<FeedEntry> }
  | { readonly ok: false; readonly message: string };

export type OpmlBatch =
  | { readonly kind: "done" }
  | { readonly kind: "oversized"; readonly entry: FeedEntry }
  | { readonly kind: "batch"; readonly entries: ReadonlyArray<FeedEntry> };

function utf8Size(point: number) {
  if (point <= 0x7f) return 1;
  if (point <= 0x7ff) return 2;
  if (point <= 0xffff) return 3;
  return 4;
}

function utf8Length(value: string) {
  let bytes = 0;
  for (const char of value) {
    const point = char.codePointAt(0) ?? 0;
    bytes += utf8Size(point);
  }
  return bytes;
}

function decodeEntity(whole: string, body: string) {
  if (body === "amp") return "&";
  if (body === "lt") return "<";
  if (body === "gt") return ">";
  if (body === "quot") return '"';
  if (body === "apos") return "'";
  if (body.startsWith("#x") || body.startsWith("#X")) {
    const code = Number.parseInt(body.slice(2), 16);
    return Number.isFinite(code) && code > 0 && code <= 0x10ffff
      ? String.fromCodePoint(code)
      : whole;
  }
  if (body.startsWith("#")) {
    const code = Number.parseInt(body.slice(1), 10);
    return Number.isFinite(code) && code > 0 && code <= 0x10ffff
      ? String.fromCodePoint(code)
      : whole;
  }
  return whole;
}

function decodeXml(value: string) {
  return value.replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z]+);/gu, decodeEntity);
}

function attributes(tag: string) {
  const found = new Map<string, string>();
  const pattern = /([A-Za-z_][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/gu;
  for (const match of tag.matchAll(pattern)) {
    const name = match[1];
    const value = match[2] ?? match[3] ?? "";
    if (name !== undefined && !found.has(name)) {
      found.set(name, decodeXml(value));
    }
  }
  return found;
}

function tagEnd(source: string, start: number) {
  let quote: string | null = null;
  for (let index = start + 1; index < source.length; index++) {
    const char = source[index];
    if (quote !== null) {
      if (char === quote) quote = null;
    } else if (char === '"' || char === "'") {
      quote = char;
    } else if (char === ">") {
      return index;
    }
  }
  return -1;
}

function failure(message: string): OpmlParseResult {
  return { ok: false, message };
}

export function parseOpml(raw: string): OpmlParseResult {
  if (utf8Length(raw) > sizeLimit) return failure(messages.size);
  const entries: Array<FeedEntry> = [];
  const stack: Array<string> = [];
  let sawRoot = false;
  let index = 0;
  while (index < raw.length) {
    const next = raw.indexOf("<", index);
    if (next === -1) {
      if (stack.length === 0 && raw.slice(index).trim().length > 0) {
        return failure(messages.invalid);
      }
      break;
    }
    if (stack.length === 0 && raw.slice(index, next).trim().length > 0) {
      return failure(messages.invalid);
    }
    if (raw.startsWith("<!--", next)) {
      const end = raw.indexOf("-->", next + 4);
      if (end === -1) return failure(messages.invalid);
      index = end + 3;
      continue;
    }
    if (raw.startsWith("<![CDATA[", next)) {
      const end = raw.indexOf("]]>", next + 9);
      if (end === -1 || stack.length === 0) return failure(messages.invalid);
      index = end + 3;
      continue;
    }
    if (raw.startsWith("<?", next)) {
      const end = raw.indexOf("?>", next + 2);
      if (end === -1) return failure(messages.invalid);
      index = end + 2;
      continue;
    }
    if (raw.startsWith("<!", next)) {
      const end = raw.indexOf(">", next + 2);
      if (end === -1) return failure(messages.invalid);
      index = end + 1;
      continue;
    }
    const close = tagEnd(raw, next);
    if (close === -1) return failure(messages.invalid);
    const rawTag = raw.slice(next + 1, close).trim();
    if (rawTag.startsWith("/")) {
      const name = rawTag.slice(1).trim();
      if (stack.pop() !== name) return failure(messages.invalid);
      index = close + 1;
      continue;
    }
    const selfClosing = rawTag.endsWith("/");
    const tag = selfClosing ? rawTag.slice(0, -1).trim() : rawTag;
    const name = tag.match(/^[A-Za-z_][\w:.-]*/u)?.[0];
    if (name === undefined) return failure(messages.invalid);
    if (stack.length === 0) {
      if (sawRoot) return failure(messages.invalid);
      sawRoot = true;
    }
    if (name === "outline") {
      const found = attributes(tag);
      const url = found.get("xmlUrl");
      if (url !== undefined) {
        const title = found.get("title") ?? "";
        entries.push({
          url,
          title: title.length > 0 ? title : (found.get("text") ?? ""),
        });
        if (entries.length > entryLimit) return failure(messages.count);
      }
    }
    if (!selfClosing) stack.push(name);
    index = close + 1;
  }
  if (stack.length > 0 || !sawRoot) return failure(messages.invalid);
  if (entries.length === 0) return failure(messages.empty);
  return { ok: true, entries };
}

export function nextOpmlBatch(
  entries: ReadonlyArray<FeedEntry>,
  start: number,
): OpmlBatch {
  if (start >= entries.length) return { kind: "done" };
  const batch: Array<FeedEntry> = [];
  let index = start;
  while (index < entries.length && batch.length < batchCount) {
    const entry = entries[index];
    if (entry === undefined) break;
    const candidate = [...batch, entry];
    if (utf8Length(JSON.stringify(candidate)) > batchBytes) {
      if (batch.length === 0) return { kind: "oversized", entry };
      break;
    }
    batch.push(entry);
    index += 1;
  }
  return { kind: "batch", entries: batch };
}
