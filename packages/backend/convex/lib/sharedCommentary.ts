import { defineTable } from "convex/server";
import { type Infer, v } from "convex/values";
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { CURRENT_ANNOTATION_VERSION } from "./annotationGate";
import { annotationType } from "./annotationKinds";
import { outlineAfterWindow } from "./articleOutline";
import { articleAddress } from "./articleUrl";
import { nearlyEqual } from "./nearlyEqual";
import {
  MAX_ARTICLE_CHARS,
  sectionOpening,
  sectionRanges,
} from "./readingSections";
import { bookUnitAt, withText, withUnitText } from "./sharedText";
import { sha256Hex } from "./tokens";

const SUMMARY_PROMPT_VERSION = 1;
export const COMMENTARY_LEASE_MS = 20 * 60_000;
export const BOOK_SUMMARY_LEASE_MS = 5 * 60_000;
const NEAR_CANDIDATES = 5;

const commentaryScope = v.union(
  v.literal("article"),
  v.literal("section"),
  v.literal("unit"),
  v.literal("summary"),
  v.literal("unitSummary"),
  v.literal("overview"),
);
export const commentaryPart = v.object({
  scope: commentaryScope,
  index: v.number(),
});
export type CommentaryPart = Infer<typeof commentaryPart>;
export const ARTICLE_PART: CommentaryPart = { scope: "article", index: 0 };
export const SUMMARY_PART: CommentaryPart = { scope: "summary", index: 0 };

export const commentaryMargin = v.object({
  notes: v.array(
    v.object({
      type: annotationType,
      fallacyName: v.optional(v.string()),
      anchorText: v.string(),
      start: v.number(),
      content: v.string(),
      relevanceScore: v.number(),
    }),
  ),
  reflection: v.optional(
    v.object({
      strongestPoint: v.string(),
      weakestAssumption: v.string(),
      credibleCounterview: v.string(),
      questionForYou: v.string(),
    }),
  ),
  thesis: v.optional(v.string()),
  gist: v.optional(v.string()),
  tags: v.array(
    v.object({ name: v.string(), description: v.optional(v.string()) }),
  ),
});
export type CommentaryMargin = Infer<typeof commentaryMargin>;

export const summaryFields = {
  gist: v.string(),
  thesis: v.string(),
  ideas: v.array(
    v.object({
      id: v.string(),
      label: v.string(),
      detail: v.string(),
      role: v.union(
        v.literal("premise"),
        v.literal("evidence"),
        v.literal("claim"),
        v.literal("counterpoint"),
        v.literal("conclusion"),
      ),
      paragraphs: v.array(v.number()),
    }),
  ),
  links: v.array(
    v.object({
      from: v.string(),
      to: v.string(),
      relation: v.union(
        v.literal("supports"),
        v.literal("leads_to"),
        v.literal("contrasts"),
        v.literal("illustrates"),
      ),
    }),
  ),
  flow: v.string(),
};
export const commentarySummary = v.object(summaryFields);
export type CommentarySummary = Infer<typeof commentarySummary>;

export const commentaryOverview = v.object({
  thesis: v.string(),
  gist: v.string(),
});

export const sharedCommentaries = defineTable({
  source: v.string(),
  address: v.optional(v.string()),
  run: v.number(),
  runningUntil: v.optional(v.number()),
  version: v.number(),
  rank: v.number(),
  promptVersion: v.number(),
  publishedAt: v.optional(v.number()),
  model: v.optional(v.string()),
  margin: v.optional(commentaryMargin),
  summary: v.optional(commentarySummary),
  unitSummary: v.optional(v.string()),
  overview: v.optional(commentaryOverview),
})
  .index("by_source", ["source"])
  .index("by_address", ["address"]);

export const commentaryReaders = defineTable({
  userId: v.string(),
  articleId: v.id("articles"),
  part: commentaryPart,
  commentaryId: v.id("sharedCommentaries"),
  source: v.string(),
  waiting: v.boolean(),
  placed: v.optional(
    v.object({
      commentaryId: v.id("sharedCommentaries"),
      version: v.number(),
    }),
  ),
  tried: v.optional(
    v.object({
      rank: v.number(),
      promptVersion: v.number(),
      at: v.number(),
    }),
  ),
})
  .index("by_articleId_and_part", ["articleId", "part.scope", "part.index"])
  .index("by_commentaryId_and_source", ["commentaryId", "source"])
  .index("by_userId", ["userId"]);

const MARGIN_SCOPES: readonly CommentaryPart["scope"][] = [
  "article",
  "section",
  "unit",
];
export const promptVersionFor = (part: CommentaryPart) =>
  MARGIN_SCOPES.includes(part.scope)
    ? CURRENT_ANNOTATION_VERSION
    : SUMMARY_PROMPT_VERSION;

type Db = Pick<QueryCtx, "db">;
export type Commentary = Doc<"sharedCommentaries">;
export type CommentaryReader = Doc<"commentaryReaders">;

interface Material {
  text: string;
  offset: number;
  shown: string;
  truncated: boolean;
  background: string | null;
  words: number;
  source: string;
  address: string | null;
}

async function material(
  kind: "article" | "section" | "unit",
  text: string,
  background: string | null,
  offset = 0,
): Promise<Material> {
  const shown = text.slice(0, MAX_ARTICLE_CHARS);
  return {
    text,
    offset,
    shown,
    truncated: text.length > shown.length,
    background,
    words: text.split(/\s+/).filter(Boolean).length,
    source: await sha256Hex(JSON.stringify([kind, text, background])),
    address: null,
  };
}

export async function materialFor(
  ctx: Db,
  article: Doc<"articles">,
  part: CommentaryPart,
): Promise<Material | null> {
  if (article.bible) return null;
  if (part.scope === "unit") {
    const unit = await bookUnitAt(ctx, article.userId, article._id, part.index);
    if (!unit) return null;
    return material(
      "unit",
      (await withUnitText(ctx, unit)).content,
      unitOutline(article, part.index),
    );
  }
  if (article.bookUnitCount !== undefined) return null;
  const { content, contentHtml } = await withText(ctx, article);
  if (!content) return null;
  if (part.scope === "article") {
    const address = articleAddress(article.url);
    return {
      ...(await material(
        "article",
        content,
        content.length > MAX_ARTICLE_CHARS
          ? outlineAfterWindow({ content, contentHtml }, MAX_ARTICLE_CHARS)
          : null,
      )),
      address: address && (await sha256Hex(address)),
    };
  }
  if (part.scope !== "section") return null;
  const sections = sectionRanges(content);
  const section = sections[part.index];
  if (!section) return null;
  const openings = sections.map(
    (one) => `${one.index + 1}. ${sectionOpening(one.text)}`,
  );
  return material(
    "section",
    section.text,
    `This is section ${part.index + 1} of ${sections.length}. The opening words of each section:\n${openings.join("\n")}`,
    section.start,
  );
}

const UNITS_AROUND = 40;

function unitOutline(article: Doc<"articles">, index: number): string {
  const outline = article.bookOutline ?? [];
  const from = Math.max(0, index - UNITS_AROUND);
  const titles = outline
    .slice(from, index + UNITS_AROUND)
    .map((unit, i) => `${from + i + 1}. ${unit.title}`);
  return `This is part ${index + 1} of ${outline.length} of a longer work. The parts around it:\n${titles.join("\n")}`;
}

export function stronger(
  a: { rank: number; promptVersion: number },
  b: { rank: number; promptVersion: number },
): boolean {
  return (
    a.rank > b.rank || (a.rank === b.rank && a.promptVersion > b.promptVersion)
  );
}

export const commentaryFor = (ctx: Db, source: string) =>
  ctx.db
    .query("sharedCommentaries")
    .withIndex("by_source", (q) => q.eq("source", source))
    .unique();

export const readerOf = (
  ctx: Db,
  articleId: Id<"articles">,
  part: CommentaryPart,
) =>
  ctx.db
    .query("commentaryReaders")
    .withIndex("by_articleId_and_part", (q) =>
      q
        .eq("articleId", articleId)
        .eq("part.scope", part.scope)
        .eq("part.index", part.index),
    )
    .unique();

async function nearCommentaries(ctx: Db, found: Material) {
  const address = found.address;
  if (!address) return [];
  const rows = await ctx.db
    .query("sharedCommentaries")
    .withIndex("by_address", (q) => q.eq("address", address))
    .take(NEAR_CANDIDATES);
  const near: Commentary[] = [];
  for (const row of rows) {
    if (row.source === found.source) continue;
    const holder = await ctx.db
      .query("commentaryReaders")
      .withIndex("by_commentaryId_and_source", (q) =>
        q.eq("commentaryId", row._id).eq("source", row.source),
      )
      .first();
    const other = holder && (await ctx.db.get("articles", holder.articleId));
    const text = other && (await materialFor(ctx, other, ARTICLE_PART));
    if (text?.source === row.source && nearlyEqual(found.text, text.text))
      near.push(row);
  }
  return near;
}

export async function hasReadyArticleCommentary(
  ctx: Db,
  article: Pick<Doc<"articles">, "url" | "content" | "contentHtml"> & {
    bible?: Doc<"articles">["bible"];
  },
): Promise<boolean> {
  if (article.bible || !article.content) return false;
  const content = article.content;
  const background =
    content.length > MAX_ARTICLE_CHARS
      ? outlineAfterWindow(
          { content, contentHtml: article.contentHtml },
          MAX_ARTICLE_CHARS,
        )
      : null;
  const source = await sha256Hex(
    JSON.stringify(["article", content, background]),
  );
  const own = await commentaryFor(ctx, source);
  if (own && own.version > 0 && own.margin) return true;
  const address = articleAddress(article.url);
  if (!address) return false;
  const addressHash = await sha256Hex(address);
  const candidates = await ctx.db
    .query("sharedCommentaries")
    .withIndex("by_address", (q) => q.eq("address", addressHash))
    .take(NEAR_CANDIDATES);
  const window = content.slice(0, MAX_ARTICLE_CHARS);
  for (const row of candidates) {
    if (row.version <= 0 || !row.margin) continue;
    const holder = await ctx.db
      .query("commentaryReaders")
      .withIndex("by_commentaryId_and_source", (q) =>
        q.eq("commentaryId", row._id).eq("source", row.source),
      )
      .first();
    const other = holder && (await ctx.db.get("articles", holder.articleId));
    const text = other && (await materialFor(ctx, other, ARTICLE_PART));
    if (text?.source === row.source && nearlyEqual(window, text.text))
      return true;
  }
  return false;
}

export async function commentariesFor(ctx: Db, found: Material) {
  const own = await commentaryFor(ctx, found.source);
  const all = [...(own ? [own] : []), ...(await nearCommentaries(ctx, found))];
  let best: Commentary | null = null;
  for (const row of all)
    if (row.version > 0 && (!best || stronger(row, best))) best = row;
  const now = Date.now();
  const running =
    all.find((row) => row.runningUntil && row.runningUntil > now) ?? null;
  return { own, best, running, all };
}

export async function readByAnother(
  ctx: Db,
  commentaryId: Id<"sharedCommentaries">,
  userId: string,
) {
  for await (const reader of ctx.db
    .query("commentaryReaders")
    .withIndex("by_commentaryId_and_source", (q) =>
      q.eq("commentaryId", commentaryId),
    ))
    if (reader.userId !== userId) return true;
  return false;
}

export async function hold(
  ctx: MutationCtx,
  holder: Pick<
    CommentaryReader,
    "userId" | "articleId" | "part" | "commentaryId" | "source" | "waiting"
  >,
) {
  const old = await readerOf(ctx, holder.articleId, holder.part);
  if (!old) return ctx.db.insert("commentaryReaders", holder);
  await ctx.db.patch("commentaryReaders", old._id, holder);
  if (old.commentaryId !== holder.commentaryId)
    await removeIfUnread(ctx, old.commentaryId);
  return old._id;
}

export async function removeIfUnread(
  ctx: MutationCtx,
  id: Id<"sharedCommentaries">,
) {
  const reader = await ctx.db
    .query("commentaryReaders")
    .withIndex("by_commentaryId_and_source", (q) => q.eq("commentaryId", id))
    .first();
  if (reader) return;
  const row = await ctx.db.get("sharedCommentaries", id);
  if (row && !(row.runningUntil && row.runningUntil > Date.now()))
    await ctx.db.delete("sharedCommentaries", id);
}

export async function letGo(ctx: MutationCtx, holder: CommentaryReader) {
  await ctx.db.delete("commentaryReaders", holder._id);
  await removeIfUnread(ctx, holder.commentaryId);
}

const PURGE_BATCH = 16;

export async function purgeCommentaryReaders(ctx: MutationCtx, userId: string) {
  const rows = await ctx.db
    .query("commentaryReaders")
    .withIndex("by_userId", (q) => q.eq("userId", userId))
    .take(PURGE_BATCH);
  for (const row of rows) await letGo(ctx, row);
  return rows.length;
}
