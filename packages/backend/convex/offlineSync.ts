import { type GenericDocument, paginationOptsValidator } from "convex/server";
import { getDocumentSize, v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import type { QueryCtx } from "./_generated/server";
import { ownedArticle, ownedArticleCard } from "./access";
import { unitSummaries } from "./bookIndex";
import { internalQuery, query } from "./functions";
import { articleImageUrls } from "./lib/articleImages";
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
import { offlineRevision, offlineUnitRevisions } from "./lib/offlineRevision";
import { readerArticle } from "./lib/readerArticle";
import {
  markPresentation,
  NOTE_HTML_BYTES,
  NOTE_PLAIN_BYTES,
  notePreview,
  threadPreview,
} from "./lib/readerBodies";
import { furthestPlace as pickFurthestPlace } from "./lib/readingActivity";
import { articleWithText, withUnitText } from "./lib/sharedText";

const MAX_MANIFEST_PAGE = 25;
const MANIFEST_PAGE_BYTES = 3_000_000;
const MARGINALIA_BYTES = 4 * 1024 * 1024;
const MARGINALIA_PAGE = 500;
const UNPAGED_ROWS = {
  annotations: 200,
  highlights: 200,
  notes: 100,
  threads: 50,
};
const MAX_BOOK_IMAGES = 200;
const BOOKS_CURSOR = "offline-books-v1:";
const ARTICLES_CURSOR = "offline-articles-v1:";
const encoder = new TextEncoder();
const marginaliaKind = v.union(
  v.literal("annotations"),
  v.literal("highlights"),
  v.literal("notes"),
  v.literal("threads"),
);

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

function presentAnnotations(userId: string, rows: Doc<"annotations">[]) {
  return rows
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
}

function presentNotes(userId: string, rows: Doc<"userNotes">[]) {
  return Promise.all(
    rows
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
}

function presentThreads(userId: string, rows: Doc<"companionThreads">[]) {
  return Promise.all(
    rows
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
}

function marginaliaSources(
  ctx: Pick<QueryCtx, "db">,
  articleId: Id<"articles">,
  unitIndex: number | undefined,
) {
  return {
    annotations: () =>
      ctx.db
        .query("annotations")
        .withIndex("by_article_and_unitIndex", (q) =>
          q.eq("articleId", articleId).eq("unitIndex", unitIndex),
        )
        .order("asc"),
    highlights: () =>
      ctx.db
        .query("highlights")
        .withIndex("by_article_and_unitIndex", (q) =>
          q.eq("articleId", articleId).eq("unitIndex", unitIndex),
        )
        .order("asc"),
    notes: () =>
      ctx.db
        .query("userNotes")
        .withIndex("by_article_and_unitIndex", (q) =>
          q.eq("articleId", articleId).eq("unitIndex", unitIndex),
        )
        .order("desc"),
    threads: () =>
      ctx.db
        .query("companionThreads")
        .withIndex("by_article_and_unitIndex", (q) =>
          q.eq("articleId", articleId).eq("unitIndex", unitIndex),
        )
        .order("desc"),
  };
}

async function loadMarginalia(
  ctx: Pick<QueryCtx, "db">,
  userId: string,
  articleId: Id<"articles">,
  unitIndex: number | undefined,
  paged: boolean,
) {
  const source = marginaliaSources(ctx, articleId, unitIndex);
  if (!paged) {
    const [annotations, highlights, notes, threads] = await Promise.all([
      source.annotations().take(UNPAGED_ROWS.annotations),
      source.highlights().take(UNPAGED_ROWS.highlights),
      source.notes().take(UNPAGED_ROWS.notes),
      source.threads().take(UNPAGED_ROWS.threads),
    ]);
    return {
      annotations: presentAnnotations(userId, annotations),
      highlights: await presentMarks(ctx, userId, highlights),
      notes: await presentNotes(userId, notes),
      threads: await presentThreads(userId, threads),
      marginaliaComplete: true,
    };
  }
  let bytes = 0;
  let marginaliaComplete = true;
  const within = async <T extends GenericDocument>(
    rows: AsyncIterable<T>,
  ): Promise<T[]> => {
    const read: T[] = [];
    if (!marginaliaComplete) return read;
    for await (const row of rows) {
      if (bytes >= MARGINALIA_BYTES) {
        marginaliaComplete = false;
        break;
      }
      bytes += getDocumentSize(row);
      read.push(row);
    }
    return read;
  };
  const annotations = await within(source.annotations());
  const highlights = await within(source.highlights());
  const notes = await within(source.notes());
  const threads = await within(source.threads());
  return {
    annotations: presentAnnotations(userId, annotations),
    highlights: await presentMarks(ctx, userId, highlights),
    notes: await presentNotes(userId, notes),
    threads: await presentThreads(userId, threads),
    marginaliaComplete,
  };
}

async function storageUrls(ctx: QueryCtx, rows: Doc<"bookImages">[]) {
  const urls = await Promise.all(
    rows.map((row) => ctx.storage.getUrl(row.storageId)),
  );
  return urls.filter((url): url is string => Boolean(url));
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

type ManifestPaging = {
  cursor: string | null;
  numItems: number;
};

async function bookManifest(
  ctx: QueryCtx & { readerId: string },
  { cursor, numItems }: ManifestPaging,
) {
  const result = await ctx.db
    .query("books")
    .withIndex("by_userId_and_finished", (q) =>
      q.eq("userId", ctx.readerId).eq("finished", false),
    )
    .order("desc")
    .paginate({ cursor, numItems: Math.min(numItems, MAX_MANIFEST_PAGE) });
  const entries = await Promise.all(
    result.page.map(async (book) => {
      const article = await ownedArticleCard(ctx, book.articleId, ctx.readerId);
      if (
        !article ||
        article.finishedAt !== undefined ||
        isLicensedBible(article)
      )
        return null;
      const unitCount = article.bookUnitCount ?? book.unitCount;
      const nextUnit = Math.min(
        nextUnitIndex(book),
        Math.max(0, unitCount - 1),
      );
      const revision = await offlineRevision(ctx, {
        userId: ctx.readerId,
        articleId: article._id,
      });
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
        bookProgress: {
          unit: book.furthestUnit,
          scroll: book.furthestScroll,
          paragraph: book.furthestParagraph,
          finishedThrough: book.finishedThrough,
          nextUnit,
          lastReadAt: book.lastReadAt,
        },
        version: [
          "book",
          unitCount,
          article.finishedAt ?? 0,
          book.finishedThrough,
          book.furthestUnit,
          book.furthestScroll,
          book.furthestParagraph ?? -1,
          book.lastReadAt ?? 0,
          revision,
        ].join(":"),
        contentVersion: ["book", unitCount, revision].join(":"),
      };
    }),
  );
  return {
    page: entries.filter((entry) => entry !== null),
    isDone: false,
    continueCursor: result.isDone
      ? ARTICLES_CURSOR
      : BOOKS_CURSOR + result.continueCursor,
  };
}

async function articleManifest(
  ctx: QueryCtx & { readerId: string },
  { cursor, numItems }: ManifestPaging,
) {
  const paging = await cardPagination(ctx, ctx.readerId, { cursor, numItems });
  if (paging.legacy) reserveLegacyPage(ctx, MANIFEST_PAGE_BYTES);
  const result = paging.wrap(
    await (
      await unreadSource(ctx, ctx.readerId, undefined, paging.legacy)
    ).paginate({
      ...paging.opts,
      numItems: Math.min(numItems, MAX_MANIFEST_PAGE),
      maximumBytesRead: MANIFEST_PAGE_BYTES,
    }),
  );
  const cards = (await resolveArticleCards(ctx, result.page)).filter(
    (card) => !isLicensedBible(card) && card.bookUnitCount === undefined,
  );
  const page = await Promise.all(
    cards.map(async (article) => {
      const [resume, revision] = await Promise.all([
        resolveArticleResume(ctx, ctx.readerId, article._id),
        offlineRevision(ctx, { userId: ctx.readerId, articleId: article._id }),
      ]);
      const contentVersion = [
        article.annotationStatus,
        article.annotationVersion ?? 0,
        article.finishedAt ?? 0,
        revision,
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
        bookUnitCount: undefined,
        createdAt: article.createdAt,
        finishedAt: article.finishedAt,
        resume,
        bookProgress: null,
        version: [
          contentVersion,
          resume?.percent ?? 0,
          resume?.paragraphIndex ?? -1,
          resume?.lastActivityAt ?? 0,
        ].join(":"),
        contentVersion,
      };
    }),
  );
  return {
    page,
    isDone: result.isDone,
    continueCursor: result.continueCursor,
  };
}

export const manifest = query({
  args: { paginationOpts: paginationOptsValidator },
  handler: async (ctx, { paginationOpts: { cursor, numItems } }) => {
    if (cursor !== null && !cursor.startsWith(BOOKS_CURSOR))
      return articleManifest(ctx, {
        cursor: cursor === ARTICLES_CURSOR ? null : cursor,
        numItems,
      });
    const books = await bookManifest(ctx, {
      cursor: cursor?.slice(BOOKS_CURSOR.length) ?? null,
      numItems,
    });
    if (cursor !== null) return books;
    const settings = await ctx.db
      .query("userSettings")
      .withIndex("by_user", (q) => q.eq("userId", ctx.readerId))
      .unique();
    return { ...books, readingTimeZone: settings?.pageTimeZone };
  },
});

export const articleBundle = query({
  args: { articleId: v.id("articles"), paged: v.optional(v.boolean()) },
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
      const [book, summaries, imageRows, unitRevisions] = await Promise.all([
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
          .take(MAX_BOOK_IMAGES + 1),
        offlineUnitRevisions(ctx, ctx.readerId, doc._id),
      ]);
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
        imageUrls: await storageUrls(ctx, imageRows.slice(0, MAX_BOOK_IMAGES)),
        imagesComplete: imageRows.length <= MAX_BOOK_IMAGES,
        unitRevisions,
        resume: null,
        isLoved: Boolean(loved),
        summary: ownedSummary,
        reflection: ownedReflection,
        annotations: [],
        highlights: [],
        notes: [],
        threads: [],
        marginaliaComplete: true,
      };
    }

    const [marginalia, resume] = await Promise.all([
      loadMarginalia(
        ctx,
        ctx.readerId,
        doc._id,
        undefined,
        args.paged === true,
      ),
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
      imagesComplete: true,
      unitRevisions: [],
      resume,
      isLoved: Boolean(loved),
      summary: ownedSummary,
      reflection: ownedReflection,
      ...marginalia,
    };
  },
});

export const bookUnitBundle = query({
  args: {
    articleId: v.id("articles"),
    unitIndex: v.number(),
    paged: v.optional(v.boolean()),
  },
  handler: async (ctx, args) => {
    if (!Number.isInteger(args.unitIndex) || args.unitIndex < 0) return null;
    const doc = await ownedArticle(ctx, args.articleId, ctx.readerId);
    if (!doc || doc.bookUnitCount === undefined || isLicensedBible(doc))
      return null;

    const row = await ctx.db
      .query("bookUnits")
      .withIndex("by_userId_and_articleId_and_index", (q) =>
        q
          .eq("userId", ctx.readerId)
          .eq("articleId", doc._id)
          .eq("index", args.unitIndex),
      )
      .unique();
    if (!row) return null;
    const unit = await withUnitText(ctx, row);

    const [marginalia, revision] = await Promise.all([
      loadMarginalia(
        ctx,
        ctx.readerId,
        doc._id,
        args.unitIndex,
        args.paged === true,
      ),
      offlineRevision(ctx, {
        userId: ctx.readerId,
        articleId: doc._id,
        unitIndex: args.unitIndex,
      }),
    ]);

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
      revision,
      ...marginalia,
    };
  },
});

export const marginaliaPage = query({
  args: {
    articleId: v.id("articles"),
    unitIndex: v.optional(v.number()),
    kind: marginaliaKind,
    paginationOpts: paginationOptsValidator,
  },
  handler: async (ctx, { articleId, unitIndex, kind, paginationOpts }) => {
    const card = await ownedArticleCard(ctx, articleId, ctx.readerId);
    if (!card || isLicensedBible(card))
      return { page: [], isDone: true, continueCursor: "" };
    const source = marginaliaSources(ctx, articleId, unitIndex);
    const opts = {
      cursor: paginationOpts.cursor,
      numItems: Math.min(paginationOpts.numItems, MARGINALIA_PAGE),
      maximumBytesRead: MARGINALIA_BYTES,
    };
    switch (kind) {
      case "annotations": {
        const result = await source.annotations().paginate(opts);
        return {
          ...result,
          page: presentAnnotations(ctx.readerId, result.page),
        };
      }
      case "highlights": {
        const result = await source.highlights().paginate(opts);
        return {
          ...result,
          page: await presentMarks(ctx, ctx.readerId, result.page),
        };
      }
      case "notes": {
        const result = await source.notes().paginate(opts);
        return {
          ...result,
          page: await presentNotes(ctx.readerId, result.page),
        };
      }
      case "threads": {
        const result = await source.threads().paginate(opts);
        return {
          ...result,
          page: await presentThreads(ctx.readerId, result.page),
        };
      }
    }
  },
});

export const bookImagePage = query({
  args: {
    articleId: v.id("articles"),
    paginationOpts: paginationOptsValidator,
  },
  handler: async (ctx, { articleId, paginationOpts }) => {
    const result = await ctx.db
      .query("bookImages")
      .withIndex("by_userId_and_articleId", (q) =>
        q.eq("userId", ctx.readerId).eq("articleId", articleId),
      )
      .paginate({
        cursor: paginationOpts.cursor,
        numItems: Math.min(paginationOpts.numItems, MAX_BOOK_IMAGES),
      });
    return { ...result, page: await storageUrls(ctx, result.page) };
  },
});

export const showsImage = internalQuery({
  args: { userId: v.string(), articleId: v.string(), url: v.string() },
  returns: v.boolean(),
  handler: async (ctx, { userId, articleId, url }) => {
    const id = ctx.db.normalizeId("articles", articleId);
    const article = id ? await articleWithText(ctx, id) : null;
    return (
      article?.userId === userId &&
      articleImageUrls(article.contentHtml ?? "").includes(url)
    );
  },
});
