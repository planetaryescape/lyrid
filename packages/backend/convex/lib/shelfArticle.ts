import type { Doc, Id } from "../_generated/dataModel";
import type { DatabaseReader, QueryCtx } from "../_generated/server";
import { ownedArticleCard } from "../access";
import { host } from "./articleCard";

export type LibraryItemKind = "book" | "pdf" | "article";

export function itemKind(
  a: Pick<Doc<"articles">, "bookUnitCount" | "uploadedFileName">,
): LibraryItemKind {
  if (a.bookUnitCount !== undefined) return "book";
  if (a.uploadedFileName !== undefined) return "pdf";
  return "article";
}

/** Resolves an article's OG/cover image, falling back to a stored EPUB cover for books. */
export async function bookCoverUrl(
  ctx: Pick<QueryCtx, "db" | "storage">,
  userId: string,
  articleId: Id<"articles">,
  existing?: string,
): Promise<string | undefined> {
  if (existing) return existing;
  const images = await ctx.db
    .query("bookImages")
    .withIndex("by_userId_and_articleId", (q) =>
      q.eq("userId", userId).eq("articleId", articleId),
    )
    .take(12);
  if (images.length === 0) return undefined;
  const cover =
    images.find((img) =>
      /\bcover\b|cover\.(jpe?g|png|webp|gif)$/i.test(img.href),
    ) ??
    images.find((img) => /cover/i.test(img.href)) ??
    images[0];
  return (await ctx.storage.getUrl(cover.storageId)) ?? undefined;
}

// A shelf row draws a title, author, length, thumbnail and brief excerpt, so
// the article's full content and HTML never need to leave the server.
export function shelfArticle(
  a: Pick<
    Doc<"articles">,
    | "_id"
    | "title"
    | "url"
    | "author"
    | "imageUrl"
    | "excerpt"
    | "publishedAt"
    | "estimatedReadMinutes"
    | "bookUnitCount"
    | "uploadedFileName"
    | "annotationStatus"
    | "extractionStatus"
    | "finishedAt"
  >,
  coverUrl?: string,
) {
  const kind = itemKind(a);
  return {
    _id: a._id,
    kind,
    title: a.title,
    url: a.url,
    source:
      kind === "book"
        ? `Book · ${a.bookUnitCount ?? 0} parts`
        : kind === "pdf"
          ? "PDF"
          : host(a.url),
    author: a.author,
    imageUrl: coverUrl ?? a.imageUrl,
    excerpt: a.excerpt?.slice(0, 180),
    publishedAt: a.publishedAt,
    estimatedReadMinutes: a.estimatedReadMinutes,
    bookUnitCount: a.bookUnitCount,
    annotationStatus: a.annotationStatus,
    extractionStatus:
      a.extractionStatus === "extracted" ? undefined : a.extractionStatus,
    finishedAt: a.finishedAt,
  };
}

// Keep stable paging while joining physically small owned card records.
export const SHELF_PAGE_ROWS = 12;

// Compatibility-only ID endpoint. Visible cards query their own membership;
// exact counts use initialized counters, not this bound.
export const SHELF_ID_BOUND = 2000;

/**
 * Reading is the state of an article the reader has opened and not finished,
 * the same state Up next and the shelves label "Reading" (02, the states).
 */
export async function isReading(
  ctx: { db: DatabaseReader },
  userId: string,
  article: Pick<Doc<"articles">, "_id" | "finishedAt">,
): Promise<boolean> {
  if (article.finishedAt !== undefined) return false;
  const opened = await ctx.db
    .query("articleInteractions")
    .withIndex("by_user_article_action", (q) =>
      q
        .eq("userId", userId)
        .eq("articleId", article._id)
        .eq("action", "opened"),
    )
    .first();
  return opened !== null;
}

/** Each row with its article slimmed; rows whose article is gone or not the reader's are dropped. */
export async function withShelfArticles<
  T extends { articleId: Id<"articles"> },
>(ctx: Pick<QueryCtx, "db" | "storage"> & { readerId: string }, rows: T[]) {
  const items = await Promise.all(
    rows.map(async (row) => {
      const article = await ownedArticleCard(ctx, row.articleId, ctx.readerId);
      if (!article) return null;
      const [reading, coverUrl] = await Promise.all([
        isReading(ctx, ctx.readerId, article),
        article.bookUnitCount !== undefined && !article.imageUrl
          ? bookCoverUrl(ctx, ctx.readerId, article._id, article.imageUrl)
          : Promise.resolve(article.imageUrl),
      ]);
      return {
        ...row,
        article: { ...shelfArticle(article, coverUrl), reading },
      };
    }),
  );
  return items.filter((item) => item !== null);
}
