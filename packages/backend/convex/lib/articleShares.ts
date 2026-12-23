import { defineTable } from "convex/server";
import { type Infer, v } from "convex/values";
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { articleAddress } from "./articleUrl";
import { DEFAULT_USER_ID } from "./constants";
import { hasText, withText } from "./sharedText";
import { metadataLibraryActive } from "./shelfCounts";
import { sha256Hex } from "./tokens";

export const shareLevel = v.union(
  v.literal("everything"),
  v.literal("margin"),
  v.literal("text"),
);
export type ShareLevel = Infer<typeof shareLevel>;

export const articleShares = defineTable({
  userId: v.string(),
  articleId: v.id("articles"),
  level: shareLevel,
  token: v.string(),
  fullText: v.optional(v.boolean()),
  takenDownAt: v.optional(v.number()),
  deletedArticle: v.optional(
    v.object({ title: v.string(), identity: v.array(v.string()) }),
  ),
  createdAt: v.number(),
})
  .index("by_token", ["token"])
  .index("by_takenDownAt", ["takenDownAt"])
  .index("by_articleId_and_level", ["articleId", "level"])
  .index("by_userId_and_takenDownAt", ["userId", "takenDownAt"]);

export const reportReason = v.union(
  v.literal("copyright"),
  v.literal("private"),
  v.literal("harmful"),
  v.literal("other"),
);

export const shareReports = defineTable({
  shareId: v.id("articleShares"),
  userId: v.string(),
  reason: reportReason,
  detail: v.optional(v.string()),
  createdAt: v.number(),
})
  .index("by_shareId", ["shareId"])
  .index("by_userId", ["userId"]);

type ReadCtx = Pick<QueryCtx, "db">;

export const sharedKind = (
  article: Doc<"articles">,
): "article" | "book" | "passage" =>
  article.bible ? "passage" : article.bookUnitCount ? "book" : "article";

export const canShare = (article: Doc<"articles">) =>
  article.bible
    ? article.bible.translation === "web" && hasText(article)
    : Boolean(article.bookUnitCount) || hasText(article);

export const showsText = (
  share: Pick<Doc<"articleShares">, "fullText">,
  article: Doc<"articles">,
) => {
  const kind = sharedKind(article);
  return kind === "passage" || (kind === "article" && share.fullText === true);
};

export async function openShare(ctx: ReadCtx, token: string) {
  const share = await ctx.db
    .query("articleShares")
    .withIndex("by_token", (q) => q.eq("token", token))
    .unique();
  if (
    !share ||
    share.takenDownAt ||
    !(await metadataLibraryActive(ctx, share.userId))
  )
    return null;
  const article = await ctx.db.get("articles", share.articleId);
  if (article?.userId !== share.userId || !canShare(article)) return null;
  return { share, article };
}

export async function openSharedText(ctx: ReadCtx, token: string) {
  const opened = await openShare(ctx, token);
  return opened && { ...opened, article: await withText(ctx, opened.article) };
}

export async function sharerEmails(ctx: ReadCtx, userId: string) {
  const row =
    userId === DEFAULT_USER_ID
      ? await ctx.db
          .query("readerAccess")
          .withIndex("by_key", (q) => q.eq("key", "owner"))
          .unique()
      : await ctx.db
          .query("readers")
          .withIndex("by_libraryId", (q) => q.eq("libraryId", userId))
          .first();
  return row?.email ? [row.email] : [];
}

export async function discardReports(
  ctx: MutationCtx,
  shareId: Id<"articleShares">,
) {
  const reports = await ctx.db
    .query("shareReports")
    .withIndex("by_shareId", (q) => q.eq("shareId", shareId))
    .collect();
  for (const report of reports) await ctx.db.delete("shareReports", report._id);
}

export async function discardShare(ctx: MutationCtx, id: Id<"articleShares">) {
  await discardReports(ctx, id);
  await ctx.db.delete("articleShares", id);
}

const linkRows = (ctx: ReadCtx, articleId: Id<"articles">) =>
  ctx.db
    .query("articleShares")
    .withIndex("by_articleId_and_level", (q) => q.eq("articleId", articleId));

export const linksOf = (ctx: ReadCtx, articleId: Id<"articles">) =>
  linkRows(ctx, articleId).collect();

export const firstLink = (ctx: ReadCtx, articleId: Id<"articles">) =>
  linkRows(ctx, articleId).first();

export const hasOpenLinks = async (ctx: ReadCtx, articleId: Id<"articles">) =>
  (await linksOf(ctx, articleId)).some((share) => !share.takenDownAt);

const identityOf = ({ guid, url, textHash }: Doc<"articles">) => {
  const address = articleAddress(url) ?? url.trim();
  return Promise.all(
    [
      ...(guid ? [`guid:${guid}`] : []),
      ...(address ? [`address:${address}`] : []),
      ...(textHash ? [`text:${textHash}`] : []),
    ].map(sha256Hex),
  );
};

export async function takenDownBefore(ctx: ReadCtx, article: Doc<"articles">) {
  const down = await ctx.db
    .query("articleShares")
    .withIndex("by_userId_and_takenDownAt", (q) =>
      q.eq("userId", article.userId).gt("takenDownAt", 0),
    )
    .collect();
  if (!down.some((share) => share.deletedArticle)) return [];
  const identity = new Set(await identityOf(article));
  return down.filter((share) =>
    share.deletedArticle?.identity.some((key) => identity.has(key)),
  );
}

export async function closeArticleShares(
  ctx: MutationCtx,
  article: Doc<"articles">,
) {
  for (const share of await linksOf(ctx, article._id))
    if (share.takenDownAt)
      await ctx.db.patch("articleShares", share._id, {
        deletedArticle: {
          title: article.title,
          identity: await identityOf(article),
        },
      });
    else await discardShare(ctx, share._id);
}

export async function purgeArticleShares(ctx: MutationCtx, userId: string) {
  const shares = await ctx.db
    .query("articleShares")
    .withIndex("by_userId_and_takenDownAt", (q) => q.eq("userId", userId))
    .take(100);
  for (const share of shares) await discardShare(ctx, share._id);
  return shares.length;
}

export const withoutLibraryLinks = (text: string) =>
  text.replace(/\[([^\]\n]+)\]\(\/read\/[^)\s]*\)/g, "$1");
