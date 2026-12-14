import { v } from "convex/values";
import { ownedArticleCard } from "./access";
import { internalMutation, internalQuery } from "./functions";
import { findImportArticle } from "./lib/articleIdentity";
import { EXTENSION_GUID_PREFIX, externalGuid } from "./lib/externalApi";
import { articleUse, deleteArticle } from "./lib/feedRemoval";

export const articleByExternalId = internalQuery({
  args: { userId: v.string(), externalId: v.string() },
  handler: async (ctx, args) => {
    const article = await findImportArticle(
      ctx,
      args.userId,
      "",
      externalGuid(args.externalId),
    );
    return article?._id ?? null;
  },
});

/** One article's highlights, only when the article is in this library. */
export const highlightsForArticle = internalQuery({
  args: { userId: v.string(), articleId: v.string() },
  handler: async (ctx, args) => {
    const id = ctx.db.normalizeId("articles", args.articleId);
    if (!id) return null;
    const article = await ownedArticleCard(ctx, id, args.userId);
    if (!article) return null;
    const rows = await ctx.db
      .query("highlights")
      .withIndex("by_article", (q) => q.eq("articleId", id))
      .take(500);
    return {
      articleId: id,
      title: article.title,
      highlights: rows
        .filter((row) => row.userId === args.userId)
        .map((row) => ({
          id: row._id,
          kind: row.kind,
          text: row.text,
          paragraphIndex: row.paragraphIndex ?? null,
          createdAt: row.createdAt,
        })),
    };
  },
});

/** What the extension needs to say a page is already in the library. */
export const savedByUrl = internalQuery({
  args: { userId: v.string(), url: v.string() },
  handler: async (ctx, args) => {
    const article = await ctx.db
      .query("articles")
      .withIndex("by_user_url", (q) =>
        q.eq("userId", args.userId).eq("url", args.url),
      )
      .first();
    if (!article) return null;
    const [notes, marks] = await Promise.all([
      ctx.db
        .query("userNotes")
        .withIndex("by_article", (q) => q.eq("articleId", article._id))
        .take(100),
      ctx.db
        .query("highlights")
        .withIndex("by_userId_and_articleId", (q) =>
          q.eq("userId", args.userId).eq("articleId", article._id),
        )
        .take(500),
    ]);
    const own = notes.filter((note) => note.userId === args.userId);
    const latest = own.sort((a, b) => b.updatedAt - a.updatedAt)[0];
    return {
      saved: true as const,
      articleId: article._id,
      title: article.title,
      notes: own.length,
      marks: marks.filter((mark) => mark.userId === args.userId).length,
      latestNote: latest
        ? {
            text: latest.contentPlain.slice(0, 240),
            updatedAt: latest.updatedAt,
          }
        : null,
    };
  },
});

/** Undoes an extension save. Refuses once the reader has written on it. */
export const deleteExternalArticle = internalMutation({
  args: { userId: v.string(), articleId: v.string() },
  handler: async (ctx, args) => {
    const id = ctx.db.normalizeId("articles", args.articleId);
    const article = id ? await ctx.db.get(id) : null;
    if (
      !article ||
      article.userId !== args.userId ||
      !article.guid.startsWith(EXTENSION_GUID_PREFIX)
    )
      return { ok: false as const, reason: "not_found" as const };
    if ((await articleUse(ctx, article)).marked)
      return { ok: false as const, reason: "has_notes" as const };
    await deleteArticle(ctx, article);
    return { ok: true as const };
  },
});
