import { defineTable } from "convex/server";
import { v } from "convex/values";
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { sha256Hex } from "./tokens";

export const sharedTexts = defineTable({
  kind: v.union(v.literal("articles"), v.literal("bookUnits")),
  hash: v.string(),
  content: v.string(),
  contentHtml: v.optional(v.string()),
}).index("by_hash", ["hash"]);

export const sharedTextFields = {
  textHash: v.optional(v.string()),
  bodyId: v.optional(v.id("sharedTexts")),
};

interface Held {
  bodyId?: Id<"sharedTexts">;
  content?: string;
  contentHtml?: string;
}
type ReadDb = Pick<QueryCtx, "db">["db"];
type WriteDb = MutationCtx["db"];

const PARTIAL_WRITE = "Write the text and the page of an entry together";

export const hasText = (row: Held): boolean =>
  row.content === undefined ? row.bodyId !== undefined : Boolean(row.content);

export async function withText<T extends Held>(
  ctx: { db: ReadDb },
  row: T,
): Promise<T> {
  if (row.bodyId === undefined || row.content !== undefined) return row;
  const body = await ctx.db.get("sharedTexts", row.bodyId);
  if (!body) throw new Error("The stored text of this entry is missing");
  return { ...row, content: body.content, contentHtml: body.contentHtml };
}

export async function readerCopy<
  T extends Held & { textHash?: string; searchWords?: string },
>(ctx: { db: ReadDb }, row: T) {
  const {
    textHash: _hash,
    bodyId: _body,
    searchWords: _words,
    ...copy
  } = await withText(ctx, row);
  return copy;
}

const DEFAULT_HYDRATED_BYTES = 8 * 1024 * 1024;
const utf8Encoder = new TextEncoder();

export async function readerCopies<
  T extends Held & { textHash?: string; searchWords?: string },
>(ctx: { db: ReadDb }, rows: readonly T[], maxBytes = DEFAULT_HYDRATED_BYTES) {
  const copies: Omit<T, "textHash" | "bodyId" | "searchWords">[] = [];
  let bytes = 0;
  for (const row of rows) {
    const copy = await readerCopy(ctx, row);
    const size =
      utf8Encoder.encode(copy.content ?? "").byteLength +
      utf8Encoder.encode(copy.contentHtml ?? "").byteLength;
    if (copies.length > 0 && bytes + size > maxBytes) break;
    copies.push(copy);
    bytes += size;
  }
  return copies;
}

export async function articleWithText(
  ctx: { db: ReadDb },
  articleId: Id<"articles">,
): Promise<Doc<"articles"> | null> {
  const article = await ctx.db.get("articles", articleId);
  return article && withText(ctx, article);
}

type UnitWithText = Doc<"bookUnits"> & {
  content: string;
  contentHtml: string;
};

export const bookUnitAt = (
  ctx: { db: ReadDb },
  userId: string,
  articleId: Id<"articles">,
  index: number,
) =>
  ctx.db
    .query("bookUnits")
    .withIndex("by_userId_and_articleId_and_index", (q) =>
      q.eq("userId", userId).eq("articleId", articleId).eq("index", index),
    )
    .unique();

export async function withUnitText(
  ctx: { db: ReadDb },
  unit: Doc<"bookUnits">,
): Promise<UnitWithText> {
  const { content, contentHtml } = await withText(ctx, unit);
  if (content === undefined) throw new Error("This book part has no text");
  return { ...unit, content, contentHtml: contentHtml ?? "" };
}

export async function heldByAnother(
  ctx: { db: ReadDb },
  table: "articles" | "bookUnits",
  row: { bodyId?: Id<"sharedTexts">; userId: string },
): Promise<boolean> {
  const { bodyId, userId } = row;
  if (bodyId === undefined) return false;
  const holders =
    table === "articles"
      ? ctx.db
          .query("articles")
          .withIndex("by_bodyId_and_userId", (q) => q.eq("bodyId", bodyId))
      : ctx.db
          .query("bookUnits")
          .withIndex("by_bodyId_and_userId", (q) => q.eq("bodyId", bodyId));
  for await (const holder of holders) if (holder.userId !== userId) return true;
  return false;
}

type Holder =
  | { table: "articles"; id: Id<"articles"> }
  | { table: "bookUnits"; id: Id<"bookUnits"> };
type Pointer = Held & { textHash?: string; searchWords?: string };
interface Text {
  content: string;
  contentHtml?: string;
}

const textHash = (kind: Holder["table"], text: Text) =>
  sha256Hex(JSON.stringify([kind, text.content, text.contentHtml ?? null]));

const distinctWords = (text: string) =>
  [
    ...new Set(
      text
        .normalize("NFC")
        .toLowerCase()
        .split(/\s+/u)
        .map((word) =>
          word.replace(/^[^\p{L}\p{N}\p{M}]+|[^\p{L}\p{N}\p{M}]+$/gu, ""),
        )
        .filter(Boolean),
    ),
  ].join(" ");

async function point(db: WriteDb, holder: Holder, fields: Pointer) {
  if (holder.table === "articles")
    return db.patch("articles", holder.id, fields);
  const { searchWords: _words, ...unit } = fields;
  await db.patch("bookUnits", holder.id, unit);
}

async function inlineTwin(
  db: ReadDb,
  self: Holder,
  hash: string,
  text: Text,
): Promise<Holder | null> {
  const same = (row: Held & { _id: string }) =>
    row._id !== self.id &&
    row.bodyId === undefined &&
    row.content === text.content &&
    row.contentHtml === text.contentHtml;
  if (self.table === "articles") {
    for await (const row of db
      .query("articles")
      .withIndex("by_textHash", (q) => q.eq("textHash", hash)))
      if (same(row)) return { table: "articles", id: row._id };
    return null;
  }
  for await (const row of db
    .query("bookUnits")
    .withIndex("by_textHash", (q) => q.eq("textHash", hash)))
    if (same(row)) return { table: "bookUnits", id: row._id };
  return null;
}

async function dropIfUnheld(db: WriteDb, bodyId: Id<"sharedTexts">) {
  const article = await db
    .query("articles")
    .withIndex("by_bodyId_and_userId", (q) => q.eq("bodyId", bodyId))
    .first();
  const unit =
    article ??
    (await db
      .query("bookUnits")
      .withIndex("by_bodyId_and_userId", (q) => q.eq("bodyId", bodyId))
      .first());
  if (unit) return;
  try {
    await db.delete("sharedTexts", bodyId);
  } catch {
    return;
  }
}

const shared = (
  table: Holder["table"],
  hash: string,
  bodyId: Id<"sharedTexts">,
  text: Text,
): Pointer => ({
  textHash: hash,
  bodyId,
  content: undefined,
  contentHtml: undefined,
  ...(table === "articles" ? { searchWords: distinctWords(text.content) } : {}),
});

async function place(db: WriteDb, self: Holder, text: Text): Promise<Pointer> {
  const hash = await textHash(self.table, text);
  const body = await db
    .query("sharedTexts")
    .withIndex("by_hash", (q) => q.eq("hash", hash))
    .unique();
  let bodyId =
    body &&
    body.content === text.content &&
    body.contentHtml === text.contentHtml
      ? body._id
      : undefined;
  if (!bodyId) {
    const twin = await inlineTwin(db, self, hash, text);
    if (!twin)
      return { textHash: hash, bodyId: undefined, searchWords: undefined };
    bodyId = await db.insert("sharedTexts", {
      kind: self.table,
      hash,
      ...text,
    });
    await point(db, twin, shared(self.table, hash, bodyId, text));
  }
  return shared(self.table, hash, bodyId, text);
}

export async function adoptText(
  db: WriteDb,
  table: Holder["table"],
  row: Pointer & { _id: string; bible?: unknown },
) {
  if (row.bodyId !== undefined || !row.content || row.bible !== undefined)
    return;
  // SAFETY: `table` names the table that `row` was read from.
  const self = { table, id: row._id } as Holder;
  await point(
    db,
    self,
    await place(db, self, {
      content: row.content,
      contentHtml: row.contentHtml,
    }),
  );
}

export async function settleText(
  db: WriteDb,
  table: Holder["table"],
  before: (Pointer & { bible?: unknown }) | null,
  after: (Pointer & { _id: string; bible?: unknown }) | null,
) {
  const released = before?.bodyId;
  if (!after) {
    if (released) await dropIfUnheld(db, released);
    return;
  }
  // SAFETY: `table` names the table that `after` was read from.
  const self = { table, id: after._id } as Holder;
  let bodyId = after.bodyId;
  if (after.content === undefined) {
    if (bodyId !== undefined && after.contentHtml !== undefined)
      throw new Error(PARTIAL_WRITE);
    if (bodyId === undefined && after.textHash !== undefined)
      await point(db, self, { textHash: undefined, searchWords: undefined });
  } else if (!after.content || after.bible !== undefined) {
    bodyId = undefined;
    if (after.bodyId !== undefined || after.textHash !== undefined)
      await point(db, self, {
        textHash: undefined,
        bodyId: undefined,
        searchWords: undefined,
      });
  } else if (
    after.bodyId !== undefined ||
    before?.content !== after.content ||
    before.contentHtml !== after.contentHtml
  ) {
    if (after.bodyId !== undefined && after.contentHtml === undefined) {
      const body = await db.get("sharedTexts", after.bodyId);
      if (body?.contentHtml !== undefined) throw new Error(PARTIAL_WRITE);
    }
    const placed = await place(db, self, {
      content: after.content,
      contentHtml: after.contentHtml,
    });
    bodyId = placed.bodyId;
    await point(db, self, placed);
  }
  for (const old of new Set([released, after.bodyId]))
    if (old && old !== bodyId) await dropIfUnheld(db, old);
}
