import { paginationOptsValidator } from "convex/server";
import { ConvexError, type Infer, v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import { query as publicQuery, type QueryCtx } from "./_generated/server";
import { requireArticle } from "./access";
import { internalQuery, mutation, query } from "./functions";
import {
  canShare,
  openShare,
  openSharedText,
  publicAddress,
  type ShareLevel,
  shareLevel,
  withoutLibraryLinks,
} from "./lib/articleShares";
import { newToken } from "./lib/tokens";

const LEVELS = ["everything", "margin", "text"] as const;
const NOT_SHAREABLE =
  "Only articles can be shared, not books or Bible passages.";

const linkAt = (
  ctx: Pick<QueryCtx, "db">,
  articleId: Id<"articles">,
  level: ShareLevel,
) =>
  ctx.db
    .query("articleShares")
    .withIndex("by_articleId_and_level", (q) =>
      q.eq("articleId", articleId).eq("level", level),
    )
    .unique();

export const mine = query({
  args: { articleId: v.id("articles") },
  handler: async (ctx, { articleId }) => {
    const article = await ctx.db.get("articles", articleId);
    if (article?.userId !== ctx.readerId || !canShare(article)) return null;
    const links = await Promise.all(
      LEVELS.map(async (level) => [
        level,
        (await linkAt(ctx, articleId, level))?.token ?? null,
      ]),
    );
    // SAFETY: LEVELS holds every ShareLevel once, so each level has its entry.
    return Object.fromEntries(links) as Record<ShareLevel, string | null>;
  },
});

export const create = mutation({
  args: { articleId: v.id("articles"), level: shareLevel },
  returns: v.string(),
  handler: async (ctx, { articleId, level }) => {
    const article = await requireArticle(ctx, articleId, ctx.readerId);
    if (!canShare(article)) throw new ConvexError(NOT_SHAREABLE);
    const existing = await linkAt(ctx, articleId, level);
    if (existing) return existing.token;
    const token = newToken();
    await ctx.db.insert("articleShares", {
      userId: ctx.readerId,
      articleId,
      level,
      token,
      createdAt: Date.now(),
    });
    return token;
  },
});

export const stop = mutation({
  args: { articleId: v.id("articles"), level: shareLevel },
  returns: v.null(),
  handler: async (ctx, { articleId, level }) => {
    await requireArticle(ctx, articleId, ctx.readerId);
    const link = await linkAt(ctx, articleId, level);
    if (link) await ctx.db.delete("articleShares", link._id);
    return null;
  },
});

const token = v.string();

export const card = publicQuery({
  args: { token },
  handler: async (ctx, args) => {
    const opened = await openShare(ctx, args.token);
    return (
      opened && {
        title: opened.article.title,
        excerpt: opened.article.excerpt ?? null,
      }
    );
  },
});

async function sharedSummary(
  ctx: QueryCtx,
  { userId, articleId, level }: Doc<"articleShares">,
) {
  if (level === "text") return null;
  const summary = await ctx.db
    .query("summaries")
    .withIndex("by_article", (q) => q.eq("articleId", articleId))
    .first();
  if (summary?.userId !== userId) return null;
  return {
    gist: summary.gist,
    thesis: summary.thesis,
    ideas: summary.ideas,
    links: summary.links,
    flow: summary.flow,
    claims: summary.claims,
  };
}

async function sharedReflection(
  ctx: QueryCtx,
  { userId, articleId, level }: Doc<"articleShares">,
) {
  if (level !== "everything") return null;
  const reflection = await ctx.db
    .query("reflections")
    .withIndex("by_article", (q) => q.eq("articleId", articleId))
    .first();
  if (reflection?.userId !== userId || !reflection.userResponse) return null;
  return {
    question: reflection.questionForYou,
    response: reflection.userResponse,
  };
}

export const open = publicQuery({
  args: { token },
  handler: async (ctx, args) => {
    const opened = await openSharedText(ctx, args.token);
    if (!opened) return null;
    const { share, article } = opened;
    const uploaded = article.uploadedFileName !== undefined;
    return {
      level: share.level,
      article: {
        title: article.title,
        author: article.author,
        url: uploaded ? null : publicAddress(article.url),
        uploaded,
        content: article.content ?? "",
        contentHtml: article.contentHtml ?? "",
        wordCount: article.wordCount,
        estimatedReadMinutes: article.estimatedReadMinutes,
      },
      summary: await sharedSummary(ctx, share),
      reflection: await sharedReflection(ctx, share),
    };
  },
});

const pageArgs = { token, paginationOpts: paginationOptsValidator };
const NOTHING = { page: [], isDone: true, continueCursor: "" };
const bounded = (options: Infer<typeof paginationOptsValidator>) => ({
  ...options,
  numItems: Math.max(1, Math.min(50, options.numItems)),
  maximumBytesRead: 2_000_000,
});

export const marginNotes = publicQuery({
  args: pageArgs,
  handler: async (ctx, args) => {
    const opened = await openShare(ctx, args.token);
    if (!opened || opened.share.level === "text") return NOTHING;
    const { userId, articleId, level } = opened.share;
    const rows = await ctx.db
      .query("annotations")
      .withIndex("by_article", (q) => q.eq("articleId", articleId))
      .paginate(bounded(args.paginationOpts));
    return {
      ...rows,
      page: rows.page
        .filter(
          (row) =>
            row.userId === userId &&
            !row.wasDismissed &&
            (level === "everything" || row.commentaryId !== undefined),
        )
        .map((row) => ({
          _id: row._id,
          type: row.type,
          fallacyName: row.fallacyName,
          anchorText: row.anchorText,
          anchorStartOffset: row.anchorStartOffset,
          anchorEndOffset: row.anchorEndOffset,
          relevanceScore: row.relevanceScore,
          content: withoutLibraryLinks(row.content),
        })),
    };
  },
});

async function ownWork(ctx: QueryCtx, token: string) {
  const opened = await openShare(ctx, token);
  return opened?.share.level === "everything" ? opened.share : null;
}

export const highlights = publicQuery({
  args: pageArgs,
  handler: async (ctx, args) => {
    const share = await ownWork(ctx, args.token);
    if (!share) return NOTHING;
    const rows = await ctx.db
      .query("highlights")
      .withIndex("by_article", (q) => q.eq("articleId", share.articleId))
      .paginate(bounded(args.paginationOpts));
    return {
      ...rows,
      page: rows.page
        .filter((row) => row.userId === share.userId && !row.licensedQuote)
        .map((row) => ({
          _id: row._id,
          kind: row.kind,
          color: row.color,
          text: row.text,
          paragraphIndex: row.paragraphIndex,
          occurrence: row.occurrence,
        })),
    };
  },
});

export const notes = publicQuery({
  args: pageArgs,
  handler: async (ctx, args) => {
    const share = await ownWork(ctx, args.token);
    if (!share) return NOTHING;
    const rows = await ctx.db
      .query("userNotes")
      .withIndex("by_article", (q) => q.eq("articleId", share.articleId))
      .paginate(bounded(args.paginationOpts));
    return {
      ...rows,
      page: rows.page
        .filter((row) => row.userId === share.userId)
        .map((row) => ({
          _id: row._id,
          annotationId: row.annotationId,
          prompt: row.prompt,
          selectedText: row.licensedQuote ? "" : row.selectedText,
          paragraphIndex: row.paragraphIndex,
          occurrence: row.occurrence,
          contentPlain: row.contentPlain,
          createdAt: row.createdAt,
        })),
    };
  },
});

export const answers = publicQuery({
  args: pageArgs,
  handler: async (ctx, args) => {
    const share = await ownWork(ctx, args.token);
    if (!share) return NOTHING;
    const rows = await ctx.db
      .query("companionThreads")
      .withIndex("by_article", (q) => q.eq("articleId", share.articleId))
      .paginate(bounded(args.paginationOpts));
    return {
      ...rows,
      page: rows.page
        .filter(
          (row) => row.userId === share.userId && row.keptAt !== undefined,
        )
        .map((row) => ({
          _id: row._id,
          mode: row.mode,
          selection: row.selection,
          question: row.question,
          paragraphIndex: row.paragraphIndex,
          annotation: row.annotation,
          turns: row.turns.map((turn) => ({
            role: turn.role,
            content: withoutLibraryLinks(turn.content),
          })),
        })),
    };
  },
});

export const source = internalQuery({
  args: { token },
  handler: async (ctx, args) => {
    const opened = await openSharedText(ctx, args.token);
    if (!opened) return null;
    const { share, article } = opened;
    return {
      userId: share.userId,
      articleId: share.articleId,
      url: article.uploadedFileName ? null : publicAddress(article.url),
      uploadedFileName: article.uploadedFileName && "Shared article.pdf",
      pageCount: article.pageCount,
      title: article.title,
      author: article.author,
      publishedAt: article.publishedAt,
      imageUrl: article.imageUrl,
      content: article.content ?? "",
      contentHtml: article.contentHtml,
    };
  },
});
