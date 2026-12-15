import "./zod-config";
import {
  READING_LIST_LIMIT,
  type ReadingListEntry,
} from "@marginalia/backend/reading-list";
import { parse } from "csv-parse/browser/esm/sync";
import { Parser } from "htmlparser2";

import { z } from "zod";

const labelNames = z.array(
  z
    .union([
      z.string(),
      z
        .object({ name: z.string().optional(), title: z.string().optional() })
        .transform((label) => label.name ?? label.title ?? ""),
    ])
    .catch(""),
);
const cell = z
  .union([z.string(), z.number(), z.boolean(), z.null(), labelNames])
  .optional()
  .catch(undefined);
type Cell = z.infer<typeof cell>;
const rowSchema = z.record(z.string(), cell);
type Row = z.infer<typeof rowSchema>;
const textValue = z.string().trim().catch("");
const jsonExport = z.object({
  items: z.array(z.unknown()).optional(),
  links: z.array(z.unknown()).optional(),
  bookmarks: z.array(z.unknown()).optional(),
  articles: z.array(z.unknown()).optional(),
  data: z.array(z.unknown()).optional(),
  lists: z.array(z.object({ id: z.string(), name: z.string() })).catch([]),
});
const typedContent = z.object({ content: z.object({ type: z.string() }) });
const savedLink = z.object({
  content: z.object({ type: z.literal("link"), url: z.string() }),
  lists: z.array(z.string()).catch([]),
  title: cell,
  createdAt: cell,
  archived: cell,
  note: cell,
  tags: cell,
});

type ExportedLink = ReadingListEntry & { memberships?: string[] };
export type Parsed = { source: string; entries: ExportedLink[] };
export const tooLarge =
  "Choose a smaller export or open the ZIP and select a single list.";
export const noLinks =
  "No public article links found. Choose a reading list, bookmarks file or another export.";
const keyOf = (key: string) =>
  key
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]/gu, "");
const string = (value: Cell) => textValue.parse(value);
const fields = (row: Row): Row =>
  Object.fromEntries(
    Object.entries(row).map(([key, value]) => [keyOf(key), value]),
  );
function date(value: Cell) {
  if (!value || value === true || Array.isArray(value)) return;
  const raw = String(value).trim();
  if (/^\d+(?:\.\d+)?$/u.test(raw)) {
    const number = Number(raw);
    return Math.round(number < 1e11 ? number * 1000 : number);
  }
  const parsed = Date.parse(
    raw.replace(/^(\d{4}-\d{2}-\d{2}) (?=\d{2}:)/u, "$1T"),
  );
  return Number.isFinite(parsed) ? parsed : undefined;
}

function tags(value: Cell): string[] {
  if (Array.isArray(value))
    return value.map((tag) => tag.trim()).filter(Boolean);
  const raw = string(value);
  if (raw.startsWith("[")) {
    try {
      const labels = labelNames.safeParse(JSON.parse(raw));
      if (labels.success) return tags(labels.data);
    } catch {
      if (!raw.endsWith("]")) return [raw];
      const values: string[] = [];
      const tag = /\s*(?:'((?:[^'\\]|\\.)*)'|"((?:[^"\\]|\\.)*)")\s*(,|$)/uy;
      const body = raw.slice(1, -1).trim();
      while (tag.lastIndex < body.length) {
        const part = tag.exec(body);
        if (!part) return [raw];
        const label = (part[1] ?? part[2]).replace(/\\(["'\\])/gu, "$1").trim();
        if (label) values.push(label);
      }
      return values;
    }
  }
  return raw
    .split(/[,|]/u)
    .map((tag) => tag.trim())
    .filter(Boolean);
}

const unrelatedExport =
  "Choose a reading list or bookmarks export. This file contains login or payment fields.";

function parseRows(rows: Row[], fallback: string): Parsed {
  const first = fields(rows[0] ?? {});
  const source =
    "timeadded" in first && "status" in first
      ? "Pocket"
      : "selection" in first && "folder" in first
        ? "Instapaper"
        : "folder" in first && "created" in first && "tags" in first
          ? "Raindrop.io"
          : "readat" in first && "starred" in first
            ? "GoodLinks"
            : "savedat" in first && "labels" in first
              ? "Omnivore"
              : "sourcedocumentid" in first ||
                  "readwiseurl" in first ||
                  ("location" in first && "readingprogress" in first)
                ? "Readwise Reader"
                : fallback;
  const entries = [];
  const instapaper = source === "Instapaper";
  for (const raw of rows) {
    const row = fields(raw);
    if (
      Object.keys(row).some((key) =>
        /^(?:password|loginpassword|passwords|passkey|onetimepassword|otpauth|totp|cardnumber|creditcardnumber|cardsecuritycode|verificationcode|securitycode|cvv)$/u.test(
          key,
        ),
      )
    ) {
      throw new Error(unrelatedExport);
    }
    const folder = string(row.folder ?? row.collection);
    const status = string(row.status ?? row.state ?? row.location ?? row.list);
    const archived =
      (instapaper && /^archive$/iu.test(folder)) ||
      /^(?:archive|archived|read|finished)$/iu.test(status) ||
      Boolean(date(row.readat ?? row.archivedat ?? row.finishedat)) ||
      /^(?:1|true|yes)$/iu.test(
        String(row.archived ?? row.isarchived ?? row.read),
      );
    if (/^(?:deleted|trashed|trash)$/iu.test(status)) {
      entries.push({ url: "" });
      continue;
    }
    entries.push({
      url:
        string(row.sourceurl) ||
        string(row.originalurl) ||
        string(row.url) ||
        string(row.link) ||
        string(row.href) ||
        string(row.articleurl),
      title: string(row.title ?? row.name),
      author: string(row.author ?? row.byline),
      savedAt: date(
        row.timeadded ??
          row.timestamp ??
          row.created ??
          row.createdat ??
          row.savedat ??
          row.saveddate ??
          row.dateadded ??
          row.addedat ??
          row.adddate ??
          row.time,
      ),
      tags: tags(row.tags ?? row.labels ?? row.documenttags),
      note: string(row.note ?? row.notes ?? row.selection ?? row.documentnote),
      folder:
        instapaper && /^(?:archive|unread|home|reading list)$/iu.test(folder)
          ? undefined
          : folder,
      memberships:
        source === "Karakeep" && Array.isArray(row.memberships)
          ? row.memberships
          : undefined,
      archived,
    });
  }
  return { entries, source };
}

function bookmarks(text: string, name: string): Parsed {
  type Folder = {
    title: string;
    safari: boolean;
    pocket: boolean;
    list: string;
    item: boolean;
  };
  const folders: Folder[] = [];
  const entries: ReadingListEntry[] = [];
  const readingList: ReadingListEntry[] = [];
  const raindrop = /^raindrop(?:\.io)?[ _-]/iu.test(name);
  const netscape = /<!DOCTYPE\s+NETSCAPE-Bookmark-file-1/iu.test(text);
  let pending = "";
  let safari = false;
  let pocket = false;
  let content = "";
  let field = "";
  let attrs: Record<string, string> = {};
  let noteFor: ReadingListEntry | undefined;
  let hasPocket = false;
  const close = () => {
    const folder = folders.at(-1);
    if (field === "h1" || field === "h3") {
      pending = content.trim();
      pocket = field === "h1" && /^(?:unread|read archive)$/iu.test(pending);
      safari =
        /^com\.apple\.readinglist$/iu.test(pending) ||
        /^(?:true|1)$/iu.test(attrs.reading_list ?? "");
      noteFor = undefined;
    } else if (field === "a" && folder?.item && attrs.href) {
      const fromPocket = folder.list === "ul" && folder.pocket;
      const fromSafari =
        folders.some((parent) => parent.safari) ||
        /^(?:true|1)$/iu.test(attrs.reading_list ?? "");
      const fromBookmarks =
        folder.list === "dl" &&
        (netscape || raindrop || fromSafari || "add_date" in attrs);
      if (fromPocket || fromBookmarks) {
        const entry = {
          url: attrs.href,
          title: content.trim(),
          savedAt: date(attrs.add_date ?? attrs.time_added),
          tags: tags(attrs.tags),
          folder: fromPocket || folder.safari ? undefined : folder.title,
          archived: fromPocket && /^read archive$/iu.test(folder.title),
        };
        hasPocket ||= fromPocket;
        entries.push(entry);
        if (fromSafari) readingList.push(entry);
        if (entries.length > READING_LIST_LIMIT) throw new Error(tooLarge);
        noteFor = entry;
      } else noteFor = undefined;
      folder.item = false;
    } else if (field === "dd" && noteFor && content.trim()) {
      noteFor.note = content.trim();
      noteFor = undefined;
    }
    content = "";
    field = "";
  };
  const parser = new Parser({
    onopentag(name, attributes) {
      if (["h1", "h3", "a", "dd", "dl", "ul", "dt", "li"].includes(name))
        close();
      if (name === "dl" || name === "ul") {
        folders.push({
          title: pending,
          pocket,
          safari,
          list: name,
          item: false,
        });
        pending = "";
        safari = false;
        pocket = false;
      }
      const folder = folders.at(-1);
      if (folder && (name === "dt" || name === "li")) {
        folder.item =
          name === "dt" ? folder.list === "dl" : folder.list === "ul";
        noteFor = undefined;
      }
      if (["h1", "h3", "a", "dd"].includes(name)) {
        field = name;
        attrs = attributes;
      }
    },
    ontext(value) {
      if (field) content += value;
    },
    onclosetag(name) {
      if (name === field) close();
      if (name === "dl" || name === "ul") {
        close();
        folders.pop();
      }
    },
    onend: close,
  });
  parser.end(text);
  if (readingList.length)
    return { source: "Safari Reading List", entries: readingList };
  return {
    source: hasPocket ? "Pocket" : raindrop ? "Raindrop.io" : "Bookmarks",
    entries,
  };
}

export function parseText(name: string, text: string): Parsed {
  const value = text.replace(/^\uFEFF/u, "").trim();
  if (
    /^(?:passwords?|passkeys?|credit[ _-]?cards?|payment[ _-]?methods?|logins?)(?:[ _-].*)?\.(?:txt|json|csv|tsv)$/iu.test(
      name,
    )
  )
    throw new Error(unrelatedExport);
  if (!value) return { source: "Reading list", entries: [] };
  if (/\.html?$/iu.test(name) || /^<(!DOCTYPE|html|dl|h1|title)/iu.test(value))
    return bookmarks(value, name);
  if (/\.json$/iu.test(name) || /^[{[]/u.test(value)) {
    let data: unknown;
    try {
      data = JSON.parse(value);
    } catch {
      throw new Error(
        "Couldn’t read the JSON file. Choose the original export.",
      );
    }
    const envelope = Array.isArray(data)
      ? undefined
      : jsonExport.safeParse(data).data;
    const rows = Array.isArray(data)
      ? data
      : (envelope?.items ??
        envelope?.bookmarks ??
        envelope?.links ??
        envelope?.articles ??
        envelope?.data);
    if (!rows) throw new Error(noLinks);
    if (rows.length > READING_LIST_LIMIT) throw new Error(tooLarge);
    if (
      envelope?.bookmarks === rows &&
      rows.some((row) => typedContent.safeParse(row).success)
    ) {
      const lists = new Map(
        envelope.lists.map((list) => [list.id, list.name.trim().slice(0, 200)]),
      );
      let assignments = 0;
      const links = rows.map((item) => {
        const result = savedLink.safeParse(item);
        if (!result.success) return { url: "" };
        const { content, lists: ids, ...metadata } = result.data;
        const memberships = [
          ...new Set(ids.flatMap((id) => lists.get(id) || [])),
        ];
        assignments += memberships.length;
        if (assignments > READING_LIST_LIMIT)
          throw new Error(
            "Choose an export with at most 50,000 links across folders.",
          );
        return {
          ...metadata,
          url: content.url,
          folder: memberships.join(", "),
          memberships,
        };
      });
      return parseRows(links, "Karakeep");
    }
    return parseRows(
      rows.map((item) => {
        const result = rowSchema.safeParse(item);
        return result.success ? result.data : { url: textValue.parse(item) };
      }),
      "Reading list",
    );
  }
  if (
    /\.txt$/iu.test(name) ||
    /^https?:\/\/\S+$/iu.test(value.split(/\r?\n/u)[0])
  ) {
    const lines = value.split(/\r?\n/u).filter(Boolean);
    if (lines.length > READING_LIST_LIMIT) throw new Error(tooLarge);
    return { source: "Reading list", entries: lines.map((url) => ({ url })) };
  }
  const header = value.split(/\r?\n/u, 1)[0];
  const delimiter = header.includes("\t")
    ? "\t"
    : header.includes(";") && !header.includes(",")
      ? ";"
      : ",";
  let rows: Row[];
  try {
    rows = parse(value, {
      delimiter,
      columns: true,
      record_delimiter: ["\r\n", "\n", "\r"],
      skip_empty_lines: true,
      relax_column_count_less: true,
      max_record_size: 512_000,
      to: READING_LIST_LIMIT + 1,
    });
  } catch {
    throw new Error(
      "Couldn’t read the CSV. Choose the original file with its header row.",
    );
  }
  if (rows.length > READING_LIST_LIMIT) throw new Error(tooLarge);
  return parseRows(rows, /matter/iu.test(name) ? "Matter" : "Reading list");
}
