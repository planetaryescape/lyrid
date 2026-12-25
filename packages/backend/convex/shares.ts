import { paginationOptsValidator } from "convex/server";
import { ConvexError, type Infer, v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import {
  mutation as publicMutation,
  query as publicQuery,
  type QueryCtx,
} from "./_generated/server";
import { requireArticle } from "./access";
import {
  internalQuery,
  mutation,
  ownerMutation,
  ownerQuery,
  query,
} from "./functions";
import {
  canShare,
  discardReports,
  discardShare,
  linksOf,
  openShare,
  openSharedText,
  reportReason,
  type ShareLevel,
  sharedKind,
  shareLevel,
  sharerEmails,
  showsText,
  takenDownBefore,
  withoutLibraryLinks,
} from "./lib/articleShares";
import { DEFAULT_USER_ID } from "./lib/constants";
import {
  openingOf,
  publicAddress,
  publicHtml,
  publicPlainText,
  shortQuote,
} from "./lib/publicText";
import { newToken } from "./lib/tokens";
import { READER_LIMITS, spendReaderLimit } from "./limits";

const token = v.string();
const pageArgs = { token, paginationOpts: paginationOptsValidator };
const NOTHING = { page: [], isDone: true, continueCursor: "" };
const bounded = (options: Infer<typeof paginationOptsValidator>) => ({
  ...options,
  numItems: Math.max(1, Math.min(50, options.numItems)),
  maximumBytesRead: 2_000_000,
});

const MAX_REPORTS = 10;
const LEVELS = ["everything", "margin", "text"] as const;
const NOT_SHAREABLE = "There is nothing to share here yet.";
const TAKEN_DOWN =
  "The owner of this site took this link down, so it can’t be turned on again.";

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

const at = { articleId: v.id("articles"), level: shareLevel };
const linkState = v.union(
  v.null(),
  v.object({
    token: v.string(),
    fullText: v.boolean(),
    takenDown: v.boolean(),
  }),
);

export const links = query({
  args: { articleId: v.id("articles") },
  returns: v.union(
    v.null(),
    v.object({
      kind: v.union(
        v.literal("article"),
        v.literal("book"),
        v.literal("passage"),
      ),
      everything: linkState,
      margin: linkState,
      text: linkState,
    }),
  ),
  handler: async (ctx, { articleId }) => {
    const article = await ctx.db.get("articles", articleId);
    if (article?.userId !== ctx.readerId || !canShare(article)) return null;
    const before = await takenDownBefore(ctx, article);
    const [everything, margin, text] = await Promise.all(
      LEVELS.map(async (level) => {
        const link =
          (await linkAt(ctx, articleId, level)) ??
          before.find((share) => share.level === level);
        return link
          ? {
              token: link.token,
              fullText: link.fullText === true,
              takenDown: link.takenDownAt !== undefined,
            }
          : null;
      }),
    );
    return { kind: sharedKind(article), everything, margin, text };
  },
});

export const create = mutation({
  args: { ...at, fullText: v.optional(v.boolean()) },
  returns: v.string(),
  handler: async (ctx, { articleId, level, fullText = false }) => {
    const article = await requireArticle(ctx, articleId, ctx.readerId);
    if (!canShare(article)) throw new ConvexError(NOT_SHAREABLE);
    if (level === "text" && sharedKind(article) === "book")
      throw new ConvexError("A book can’t be shared as text.");
    const links = await linksOf(ctx, articleId);
    if (
      links.some((link) => link.takenDownAt) ||
      (await takenDownBefore(ctx, article)).length
    )
      throw new ConvexError(TAKEN_DOWN);
    const existing = links.find((link) => link.level === level);
    if (existing) {
      if ((existing.fullText ?? false) !== fullText)
        await ctx.db.patch("articleShares", existing._id, { fullText });
      return existing.token;
    }
    if (
      ctx.readerId !== DEFAULT_USER_ID &&
      !(await spendReaderLimit(ctx, ctx.readerId, "shareLinks"))
    )
      throw new ConvexError(READER_LIMITS.shareLinks.message);
    const token = newToken();
    await ctx.db.insert("articleShares", {
      userId: ctx.readerId,
      articleId,
      level,
      token,
      fullText,
      createdAt: Date.now(),
    });
    return token;
  },
});

export const stop = mutation({
  args: at,
  returns: v.null(),
  handler: async (ctx, { articleId, level }) => {
    await requireArticle(ctx, articleId, ctx.readerId);
    const link = await linkAt(ctx, articleId, level);
    if (link && !link.takenDownAt) await discardShare(ctx, link._id);
    return null;
  },
});

const reflectionOn = (ctx: Pick<QueryCtx, "db">, articleId: Id<"articles">) =>
  ctx.db
    .query("reflections")
    .withIndex("by_article", (q) => q.eq("articleId", articleId))
    .first();

export const unchecked = query({
  args: {
    articleId: v.id("articles"),
    paginationOpts: paginationOptsValidator,
  },
  handler: async (ctx, args) => {
    const article = await ctx.db.get("articles", args.articleId);
    if (article?.userId !== ctx.readerId) return NOTHING;
    const rows = await ctx.db
      .query("annotations")
      .withIndex("by_article", (q) => q.eq("articleId", args.articleId))
      .paginate(bounded(args.paginationOpts));
    return {
      ...rows,
      page: rows.page
        .filter((row) => !row.commentaryId && !row.wasDismissed)
        .map((row) => ({
          _id: row._id,
          type: row.type,
          fallacyName: row.fallacyName,
          anchorText: row.anchorText,
          content: withoutLibraryLinks(row.content),
          okToShare: row.okToShare === true,
        })),
    };
  },
});

export const uncheckedQuestion = query({
  args: { articleId: v.id("articles") },
  handler: async (ctx, { articleId }) => {
    const row = await reflectionOn(ctx, articleId);
    if (row?.userId !== ctx.readerId || !row.userResponse) return null;
    return { question: row.questionForYou, okToShare: row.okToShare === true };
  },
});

export const allow = mutation({
  args: {
    articleId: v.id("articles"),
    noteIds: v.array(v.id("annotations")),
    question: v.optional(v.boolean()),
    okToShare: v.boolean(),
  },
  returns: v.null(),
  handler: async (ctx, { articleId, noteIds, question, okToShare }) => {
    await requireArticle(ctx, articleId, ctx.readerId);
    if (noteIds.length > 200) throw new ConvexError("Choose fewer notes.");
    for (const id of noteIds) {
      const note = await ctx.db.get("annotations", id);
      if (note?.userId === ctx.readerId && note.articleId === articleId)
        await ctx.db.patch("annotations", id, { okToShare });
    }
    const reflection = question ? await reflectionOn(ctx, articleId) : null;
    if (reflection?.userId === ctx.readerId)
      await ctx.db.patch("reflections", reflection._id, { okToShare });
    return null;
  },
});

export const card = publicQuery({
  args: { token },
  handler: async (ctx, args) => {
    const opened = await openShare(ctx, args.token);
    return (
      opened && {
        title: opened.article.title,
        excerpt: opened.article.excerpt
          ? publicPlainText(
              opened.article.excerpt,
              await sharerEmails(ctx, opened.share.userId),
            )
          : null,
      }
    );
  },
});

async function sharedSummary(
  ctx: QueryCtx,
  { userId, articleId, level }: Doc<"articleShares">,
  whole: boolean,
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
    ideas: whole
      ? summary.ideas
      : summary.ideas?.map((idea) => ({ ...idea, paragraphs: [] })),
    links: summary.links,
    flow: summary.flow,
    claims: whole
      ? summary.claims
      : summary.claims?.map((claim) => ({ ...claim, paragraphs: [] })),
  };
}

async function sharedReflection(
  ctx: QueryCtx,
  { userId, articleId, level }: Doc<"articleShares">,
) {
  if (level !== "everything") return null;
  const reflection = await reflectionOn(ctx, articleId);
  if (reflection?.userId !== userId || !reflection.userResponse) return null;
  return {
    question: reflection.okToShare ? reflection.questionForYou : null,
    response: reflection.userResponse,
  };
}

export const open = publicQuery({
  args: { token },
  handler: async (ctx, args) => {
    const opened = await openSharedText(ctx, args.token);
    if (!opened) return null;
    const { share, article } = opened;
    const kind = sharedKind(article);
    const whole = showsText(share, article);
    const uploaded = article.uploadedFileName !== undefined || kind === "book";
    const emails = await sharerEmails(ctx, share.userId);
    const content = publicPlainText(article.content ?? "", emails);
    return {
      level: share.level,
      kind,
      whole,
      article: {
        title: article.title,
        author: article.author,
        url: uploaded ? null : publicAddress(article.url),
        uploaded,
        opening: whole || kind === "book" ? null : openingOf(content),
        content: whole ? content : "",
        contentHtml: whole
          ? kind === "passage"
            ? (article.contentHtml ?? "")
            : publicHtml(article.contentHtml ?? "", emails)
          : "",
        credit: article.bible?.copyright ?? null,
        wordCount: article.wordCount,
        estimatedReadMinutes: article.estimatedReadMinutes,
      },
      parts: article.bookOutline?.map((part) => part.title) ?? [],
      summary: await sharedSummary(ctx, share, whole),
      reflection: await sharedReflection(ctx, share),
    };
  },
});

export const marginNotes = publicQuery({
  args: pageArgs,
  handler: async (ctx, args) => {
    const opened = await openShare(ctx, args.token);
    if (!opened || opened.share.level === "text") return NOTHING;
    const { userId, articleId } = opened.share;
    const { quote, prose } = await wording(ctx, opened);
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
            (row.commentaryId !== undefined || row.okToShare === true),
        )
        .map((row) => ({
          _id: row._id,
          type: row.type,
          fallacyName: row.fallacyName,
          anchorText: quote(row.anchorText),
          unitIndex: row.unitIndex,
          anchorStartOffset: row.anchorStartOffset,
          anchorEndOffset: row.anchorEndOffset,
          relevanceScore: row.relevanceScore,
          content: prose(row.content),
        })),
    };
  },
});

type Opened = NonNullable<Awaited<ReturnType<typeof openShare>>>;

async function wording(ctx: QueryCtx, { share, article }: Opened) {
  const emails = await sharerEmails(ctx, share.userId);
  const whole = showsText(share, article);
  return {
    quote: (text: string) => {
      const clean = publicPlainText(text, emails);
      return whole ? clean : shortQuote(clean);
    },
    prose: (text: string) => publicPlainText(withoutLibraryLinks(text), emails),
  };
}

async function ownWork(ctx: QueryCtx, token: string) {
  const opened = await openShare(ctx, token);
  return opened?.share.level === "everything" ? opened : null;
}

const quoteAllowance = (article: Doc<"articles">) =>
  Math.min(8_000, Math.max(600, (article.wordCount ?? 0) * 0.6));

export const highlights = publicQuery({
  args: pageArgs,
  handler: async (ctx, args) => {
    const opened = await ownWork(ctx, args.token);
    if (!opened) return NOTHING;
    const { share } = opened;
    const { quote } = await wording(ctx, opened);
    const whole = showsText(share, opened.article);
    if (!whole && args.paginationOpts.cursor !== null) return NOTHING;
    const rows = await ctx.db
      .query("highlights")
      .withIndex("by_article", (q) => q.eq("articleId", share.articleId))
      .paginate(bounded(args.paginationOpts));
    let left = whole
      ? Number.POSITIVE_INFINITY
      : quoteAllowance(opened.article);
    const page = [];
    for (const row of rows.page) {
      if (row.userId !== share.userId || row.licensedQuote) continue;
      const text = quote(row.text);
      left -= text.length;
      if (left < 0) break;
      page.push({
        _id: row._id,
        kind: row.kind,
        color: row.color,
        text,
        unitIndex: row.unitIndex,
        paragraphIndex: row.paragraphIndex,
        occurrence: row.occurrence,
      });
    }
    return whole ? { ...rows, page } : { ...NOTHING, page };
  },
});

export const notes = publicQuery({
  args: pageArgs,
  handler: async (ctx, args) => {
    const opened = await ownWork(ctx, args.token);
    if (!opened) return NOTHING;
    const { share } = opened;
    const { quote } = await wording(ctx, opened);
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
          selectedText: row.licensedQuote ? "" : quote(row.selectedText),
          unitIndex: row.unitIndex,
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
    const opened = await ownWork(ctx, args.token);
    if (!opened) return NOTHING;
    const { share } = opened;
    const { quote, prose } = await wording(ctx, opened);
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
          selection: quote(row.selection),
          unitIndex: row.unitIndex,
          question: row.question,
          paragraphIndex: row.paragraphIndex,
          annotation: row.annotation,
          turns: row.turns.map((turn) => ({
            role: turn.role,
            content: prose(turn.content),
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
    const kind = sharedKind(article);
    const url =
      article.uploadedFileName || kind === "book"
        ? null
        : publicAddress(article.url);
    const sharer = { userId: share.userId, articleId: share.articleId };
    if (kind === "passage" || !showsText(share, article))
      return {
        ...sharer,
        url: kind === "passage" ? null : url,
        passage: article.bible?.reference ?? null,
        copy: null,
      };
    const emails = await sharerEmails(ctx, share.userId);
    return {
      ...sharer,
      url,
      passage: null,
      copy: {
        uploadedFileName: article.uploadedFileName && "Shared article.pdf",
        pageCount: article.pageCount,
        title: article.title,
        author: article.author,
        publishedAt: article.publishedAt,
        imageUrl: article.imageUrl,
        content: publicPlainText(article.content ?? "", emails),
        contentHtml: publicHtml(article.contentHtml ?? "", emails),
      },
    };
  },
});

export const report = publicMutation({
  args: { token, reason: reportReason, detail: v.optional(v.string()) },
  returns: v.null(),
  handler: async (ctx, args) => {
    const opened = await openShare(ctx, args.token);
    if (!opened) return null;
    const { _id: shareId, userId } = opened.share;
    const already = await ctx.db
      .query("shareReports")
      .withIndex("by_shareId", (q) => q.eq("shareId", shareId))
      .take(MAX_REPORTS);
    if (already.length < MAX_REPORTS)
      await ctx.db.insert("shareReports", {
        shareId,
        userId,
        reason: args.reason,
        detail: args.detail?.trim().slice(0, 1_000) || undefined,
        createdAt: Date.now(),
      });
    return null;
  },
});

export const reported = ownerQuery({
  args: {},
  handler: async (ctx) => {
    const reports = await ctx.db.query("shareReports").order("desc").take(200);
    const down = await ctx.db
      .query("articleShares")
      .withIndex("by_takenDownAt", (q) => q.gt("takenDownAt", 0))
      .order("desc")
      .take(50);
    const articles = new Set(down.map((share) => share.articleId));
    for (const { shareId } of reports) {
      const share = await ctx.db.get("articleShares", shareId);
      if (share) articles.add(share.articleId);
    }
    return Promise.all(
      [...articles].map(async (articleId) => {
        const links = await linksOf(ctx, articleId);
        const article = await ctx.db.get("articles", articleId);
        const [email] = links[0]
          ? await sharerEmails(ctx, links[0].userId)
          : [];
        const mine = new Set(links.map((share) => share._id));
        return {
          articleId,
          title:
            article?.title ??
            links.find((share) => share.deletedArticle)?.deletedArticle
              ?.title ??
            "Deleted article",
          email: email ?? "",
          tokens: links.map((share) => share.token),
          takenDown: links.some((share) => share.takenDownAt !== undefined),
          reports: reports
            .filter((row) => mine.has(row.shareId))
            .map(({ _id, reason, detail, createdAt }) => ({
              _id,
              reason,
              detail,
              createdAt,
            })),
        };
      }),
    );
  },
});

export const decide = ownerMutation({
  args: {
    articleId: v.id("articles"),
    decision: v.union(
      v.literal("take_down"),
      v.literal("keep"),
      v.literal("put_back"),
    ),
  },
  returns: v.null(),
  handler: async (ctx, { articleId, decision }) => {
    const article = await ctx.db.get("articles", articleId);
    for (const share of await linksOf(ctx, articleId)) {
      await discardReports(ctx, share._id);
      if (!article && decision === "put_back")
        await ctx.db.delete("articleShares", share._id);
      else if (decision !== "keep")
        await ctx.db.patch("articleShares", share._id, {
          takenDownAt: decision === "take_down" ? Date.now() : undefined,
        });
    }
    return null;
  },
});
