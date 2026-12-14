import { paginationOptsValidator } from "convex/server";
import { v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import type { QueryCtx } from "./_generated/server";
import { ownedArticle, ownedArticleCard } from "./access";
import { unitSummaries } from "./bookIndex";
import { query } from "./functions";
import {
  type ArticleCard,
  cardPagination,
  reserveLegacyPage,
  resolveArticleCards,
  unreadSource,
} from "./lib/articleMetadata";
import { unitFormat } from "./lib/bookFormat";
import { nextUnitIndex } from "./lib/bookPicks";
import type { MarkKind } from "./lib/markColours";
import { readerArticle } from "./lib/readerArticle";
import {
  markPresentation,
  NOTE_HTML_BYTES,
  NOTE_PLAIN_BYTES,
  notePreview,
  threadPreview,
} from "./lib/readerBodies";
import { furthestPlace as pickFurthestPlace } from "./lib/readingActivity";

const MAX_MANIFEST_PAGE = 25;
const MANIFEST_PAGE_BYTES = 3_000_000;
const MAX_BOOKS = 50;
const MAX_ANNOTATIONS = 200;
const MAX_HIGHLIGHTS = 200;
const MAX_NOTES = 100;
const MAX_THREADS = 50;
const MAX_BOOK_IMAGES = 200;
const encoder = new TextEncoder();

function isLicensedBible(
  article: Pick<Doc<"articles">, "bible"> | Pick<ArticleCard, "bible">,
) {
  return article.bible?.displayVersionId !== undefined;
}

function hostOf(url: string) {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return undefined;
  }
}

async function legacyDefaultFor(
  ctx: Pick<QueryCtx, "db">,
  userId: string,
  kind: MarkKind,
) {
  return ctx.db
    .query("legacyMarkDefaults")
    .withIndex("by_userId_and_kind", (q) =>
      q.eq("userId", userId).eq("kind", kind),
    )
    .unique();
}

async function presentMarks(
  ctx: Pick<QueryCtx, "db">,
  userId: string,
  rows: Doc<"highlights">[],
) {
  const owned = rows.filter((row) => row.userId === userId);
  if (!owned.some((row) => row.color === undefined))
    return owned.map(markPresentation);
  const [highlight, underline] = await Promise.all([
    legacyDefaultFor(ctx, userId, "highlight"),
    legacyDefaultFor(ctx, userId, "underline"),
  ]);
  return owned.map((row) =>
    markPresentation(
      row.color !== undefined
        ? row
        : {
            ...row,
            color: (row.kind === "highlight" ? highlight : underline)?.color,
          },
    ),
  );
}

async function loadUnitOrArticleMarginalia(
  ctx: Pick<QueryCtx, "db">,
  userId: string,
  articleId: Id<"articles">,
  unitIndex: number | undefined,
) {
  const [annotationRows, highlightRows, noteRows, threadRows] =
    await Promise.all([
      ctx.db
        .query("annotations")
        .withIndex("by_article_and_unitIndex", (q) =>
          q.eq("articleId", articleId).eq("unitIndex", unitIndex),
        )
        .take(MAX_ANNOTATIONS),
      ctx.db
        .query("highlights")
        .withIndex("by_article_and_unitIndex", (q) =>
          q.eq("articleId", articleId).eq("unitIndex", unitIndex),
        )
        .take(MAX_HIGHLIGHTS),
      ctx.db
        .query("userNotes")
        .withIndex("by_article_and_unitIndex", (q) =>
          q.eq("articleId", articleId).eq("unitIndex", unitIndex),
        )
        .order("desc")
        .take(MAX_NOTES),
      ctx.db
        .query("companionThreads")
        .withIndex("by_article_and_unitIndex", (q) =>
          q.eq("articleId", articleId).eq("unitIndex", unitIndex),
        )
        .order("desc")
        .take(MAX_THREADS),
    ]);

  const annotations = annotationRows
    .filter((row) => row.userId === userId)
    .map((row) => ({
      _id: row._id,
      type: row.type,
      fallacyName: row.fallacyName,
      articleRefId: row.articleRefId,
      anchorText: row.anchorText,
      anchorStartOffset: row.anchorStartOffset,
      anchorEndOffset: row.anchorEndOffset,
      relevanceScore: row.relevanceScore,
      content: row.content,
      notePath: row.notePath,
      noteExcerpt: row.noteExcerpt,
    }));

  const highlights = await presentMarks(ctx, userId, highlightRows);

  const notes = await Promise.all(
    noteRows
      .filter((row) => row.userId === userId)
      .map(async (row) => {
        const preview = await notePreview(row);
        return {
          ...preview,
          content: row.content,
          fullContentPlain: row.contentPlain,
          legacyOversized:
            encoder.encode(row.content).byteLength > NOTE_HTML_BYTES ||
            encoder.encode(row.contentPlain).byteLength > NOTE_PLAIN_BYTES,
        };
      }),
  );

  const threads = await Promise.all(
    threadRows
      .filter((row) => row.userId === userId)
      .map(async (row) => {
        const preview = await threadPreview(row);
        return {
          ...preview,
          summaryDefinition: row.summaryDefinition,
          turns: row.turns,
        };
      }),
  );

  return { annotations, highlights, notes, threads };
}

async function resolveArticleResume(
  ctx: Pick<QueryCtx, "db">,
  userId: string,
  articleId: Id<"articles">,
) {
  const row = await ctx.db
    .query("readingResumes")
    .withIndex("by_userId_and_articleId", (q) =>
      q.eq("userId", userId).eq("articleId", articleId),
    )
    .unique();
  if (row) {
    return {
      percent: row.maxScrollPercent,
      paragraphIndex: row.paragraphIndex,
      lastActivityAt: row.lastActivityAt,
    };
  }
  const visits = await ctx.db
    .query("readingActivity")
    .withIndex("by_user_article", (q) =>
      q.eq("userId", userId).eq("articleId", articleId),
    )
    .take(50);
  const place = pickFurthestPlace(visits);
  if (!place) return null;
  const lastActivityAt = visits.reduce(
    (max, visit) => Math.max(max, visit.updatedAt),
    0,
  );
  return {
    percent: place.percent,
    paragraphIndex: place.paragraphIndex,
    lastActivityAt,
  };
}

export const manifest = query({
  args: { paginationOpts: paginationOptsValidator },
  handler: async (ctx, { paginationOpts }) => {
    const paging = await cardPagination(ctx, ctx.readerId, paginationOpts);
    if (paging.legacy) reserveLegacyPage(ctx, MANIFEST_PAGE_BYTES);
    const result = paging.wrap(
      await (
        await unreadSource(ctx, ctx.readerId, undefined, paging.legacy)
      ).paginate({
        ...paging.opts,
        numItems: Math.min(paginationOpts.numItems, MAX_MANIFEST_PAGE),
        maximumBytesRead: MANIFEST_PAGE_BYTES,
      }),
    );

    const cards = (await resolveArticleCards(ctx, result.page)).filter(
      (card) => !isLicensedBible(card) && card.bookUnitCount === undefined,
    );

    const bookItems: {
      article: ArticleCard;
      book: Doc<"books">;
    }[] = [];
    if (paginationOpts.cursor === null) {
      const books = await ctx.db
        .query("books")
        .withIndex("by_userId_and_finished", (q) =>
          q.eq("userId", ctx.readerId).eq("finished", false),
        )
        .order("desc")
        .take(MAX_BOOKS);
      for (const book of books) {
        const article = await ownedArticleCard(
          ctx,
          book.articleId,
          ctx.readerId,
        );
        if (
          article &&
          article.finishedAt === undefined &&
          !isLicensedBible(article)
        ) {
          bookItems.push({ article, book });
        }
      }
    }

    const settings =
      paginationOpts.cursor === null
        ? await ctx.db
            .query("userSettings")
            .withIndex("by_user", (q) => q.eq("userId", ctx.readerId))
            .unique()
        : null;

    const articleEntries = await Promise.all(
      cards.map(async (article) => {
        const resume = await resolveArticleResume(
          ctx,
          ctx.readerId,
          article._id,
        );
        const version = [
          article.annotationStatus,
          article.annotationVersion ?? 0,
          article.finishedAt ?? 0,
          resume?.percent ?? 0,
          resume?.paragraphIndex ?? -1,
          resume?.lastActivityAt ?? 0,
        ].join(":");
        return {
          _id: article._id,
          title: article.title,
          author: article.author,
          url: article.url,
          source: article.uploadedFileName ? "PDF" : hostOf(article.url),
          excerpt: article.excerpt?.slice(0, 240),
          estimatedReadMinutes: article.estimatedReadMinutes,
          wordCount: article.wordCount,
          uploadedFileName: article.uploadedFileName,
          annotationStatus: article.annotationStatus,
          isBook: false,
          bookUnitCount: undefined as number | undefined,
          createdAt: article.createdAt,
          finishedAt: article.finishedAt,
          resume,
          bookProgress: null as {
            unit: number;
            scroll: number;
            paragraph?: number;
            finishedThrough: number;
            nextUnit: number;
            lastReadAt?: number;
          } | null,
          version,
        };
      }),
    );

    const bookEntries = bookItems.map(({ article, book }) => {
      const unitCount = article.bookUnitCount ?? book.unitCount;
      const nextUnit = Math.min(
        nextUnitIndex(book),
        Math.max(0, unitCount - 1),
      );
      const bookProgress = {
        unit: book.furthestUnit,
        scroll: book.furthestScroll,
        paragraph: book.furthestParagraph,
        finishedThrough: book.finishedThrough,
        nextUnit,
        lastReadAt: book.lastReadAt,
      };
      const version = [
        "book",
        unitCount,
        article.finishedAt ?? 0,
        book.finishedThrough,
        book.furthestUnit,
        book.furthestScroll,
        book.furthestParagraph ?? -1,
        book.lastReadAt ?? 0,
      ].join(":");
      return {
        _id: article._id,
        title: article.title,
        author: article.author,
        url: article.url,
        source: `Book · ${unitCount} parts`,
        excerpt: article.excerpt?.slice(0, 240),
        estimatedReadMinutes: article.estimatedReadMinutes,
        wordCount: article.wordCount,
        uploadedFileName: article.uploadedFileName,
        annotationStatus: article.annotationStatus,
        isBook: true,
        bookUnitCount: unitCount,
        createdAt: article.createdAt,
        finishedAt: article.finishedAt,
        resume: null,
        bookProgress,
        version,
      };
    });

    return {
      ...result,
      readingTimeZone: settings?.pageTimeZone,
      page: [...bookEntries, ...articleEntries],
    };
  },
});

export const articleBundle = query({
  args: { articleId: v.id("articles") },
  handler: async (ctx, args) => {
    const doc = await ownedArticle(ctx, args.articleId, ctx.readerId);
    if (!doc || isLicensedBible(doc)) return null;

    const article = readerArticle(doc);
    const isBook = doc.bookUnitCount !== undefined;
    const [source, settings, summary, reflection, loved] = await Promise.all([
      doc.feedId ? ctx.db.get(doc.feedId) : Promise.resolve(null),
      ctx.db
        .query("userSettings")
        .withIndex("by_user", (q) => q.eq("userId", ctx.readerId))
        .unique(),
      ctx.db
        .query("summaries")
        .withIndex("by_article", (q) => q.eq("articleId", doc._id))
        .first(),
      ctx.db
        .query("reflections")
        .withIndex("by_article", (q) => q.eq("articleId", doc._id))
        .first(),
      ctx.db
        .query("lovedArticles")
        .withIndex("by_user_article", (q) =>
          q.eq("userId", ctx.readerId).eq("articleId", doc._id),
        )
        .unique(),
    ]);

    const feed =
      source?.userId === ctx.readerId
        ? { _id: source._id, title: source.title, isActive: source.isActive }
        : null;

    const ownedSummary = summary?.userId === ctx.readerId ? summary : null;
    const ownedReflection =
      reflection?.userId === ctx.readerId ? reflection : null;

    if (isBook) {
      const [book, summaries, imageRows] = await Promise.all([
        ctx.db
          .query("books")
          .withIndex("by_userId_and_articleId", (q) =>
            q.eq("userId", ctx.readerId).eq("articleId", doc._id),
          )
          .unique(),
        unitSummaries(ctx, ctx.readerId, doc._id),
        ctx.db
          .query("bookImages")
          .withIndex("by_userId_and_articleId", (q) =>
            q.eq("userId", ctx.readerId).eq("articleId", doc._id),
          )
          .take(MAX_BOOK_IMAGES),
      ]);
      const resolvedUrls = await Promise.all(
        imageRows.map((row) => ctx.storage.getUrl(row.storageId)),
      );
      const imageUrls = resolvedUrls.filter(
        (url): url is string => typeof url === "string" && url.length > 0,
      );
      const unitCount = doc.bookUnitCount ?? 0;
      const bookProgress = book
        ? {
            unit: book.furthestUnit,
            scroll: book.furthestScroll,
            paragraph: book.furthestParagraph,
            finishedThrough: book.finishedThrough,
            nextUnit: Math.min(nextUnitIndex(book), Math.max(0, unitCount - 1)),
            lastReadAt: book.lastReadAt,
          }
        : null;
      return {
        article,
        feed,
        readingTimeZone: settings?.pageTimeZone,
        isBook: true as const,
        bookOutline: doc.bookOutline ?? null,
        bookSummaries: summaries,
        bookProgress,
        imageUrls,
        resume: null,
        isLoved: Boolean(loved),
        summary: ownedSummary,
        reflection: ownedReflection,
        annotations: [],
        highlights: [],
        notes: [],
        threads: [],
      };
    }

    const [marginalia, resume] = await Promise.all([
      loadUnitOrArticleMarginalia(ctx, ctx.readerId, doc._id, undefined),
      resolveArticleResume(ctx, ctx.readerId, doc._id),
    ]);

    return {
      article,
      feed,
      readingTimeZone: settings?.pageTimeZone,
      isBook: false as const,
      bookOutline: null,
      bookSummaries: null,
      bookProgress: null,
      imageUrls: [],
      resume,
      isLoved: Boolean(loved),
      summary: ownedSummary,
      reflection: ownedReflection,
      ...marginalia,
    };
  },
});

export const bookUnitBundle = query({
  args: { articleId: v.id("articles"), unitIndex: v.number() },
  handler: async (ctx, args) => {
    if (!Number.isInteger(args.unitIndex) || args.unitIndex < 0) return null;
    const doc = await ownedArticle(ctx, args.articleId, ctx.readerId);
    if (!doc || doc.bookUnitCount === undefined || isLicensedBible(doc))
      return null;

    const unit = await ctx.db
      .query("bookUnits")
      .withIndex("by_userId_and_articleId_and_index", (q) =>
        q
          .eq("userId", ctx.readerId)
          .eq("articleId", doc._id)
          .eq("index", args.unitIndex),
      )
      .unique();
    if (!unit) return null;

    const marginalia = await loadUnitOrArticleMarginalia(
      ctx,
      ctx.readerId,
      doc._id,
      args.unitIndex,
    );

    return {
      articleId: doc._id,
      unitIndex: args.unitIndex,
      unitKey: unit._id,
      unitTitle: unit.title,
      chapter: unit.chapter,
      bookFormat: unitFormat(unit),
      content: unit.content,
      contentHtml: unit.contentHtml,
      wordCount: unit.wordCount,
      estimatedReadMinutes: unit.estimatedReadMinutes,
      annotationStatus: unit.annotationStatus,
      ...marginalia,
    };
  },
});
