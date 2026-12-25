import type { Id } from "@lyrid/backend/convex/_generated/dataModel";
import type { Fits } from "@/components/desk/time-choices";
import type { TopicMatch } from "@/lib/topic-card";
import type { Card } from "@/lib/use-suggestion-deck";
import { applyArticleFinishOverlay, applyBookProgressOverlay } from "./overlay";
import type { OfflineArticleRecord, OfflineMutation } from "./types";

export interface OfflineUpNextRow {
  _id: Id<"articles">;
  kind: "book" | "pdf" | "article";
  title: string;
  author?: string;
  source?: string;
  minutes?: number;
  excerpt?: string;
  imageUrl?: string;
  publishedAt?: number;
  bookUnitCount?: number;
  bookProgress?: {
    finishedThrough: number;
    furthestUnit: number;
    unitCount: number;
  };
  fromReader: boolean;
  reading: boolean;
}

export function offlineUnreadRecords(
  articles: readonly OfflineArticleRecord[],
  outbox: readonly OfflineMutation[],
): OfflineArticleRecord[] {
  return articles
    .map((record) => {
      const overlaid = applyArticleFinishOverlay(record.article, outbox);
      const bookProgress = record.isBook
        ? applyBookProgressOverlay(
            record.bookProgress,
            outbox,
            record.articleId,
            record.article.bookUnitCount ?? 0,
          )
        : null;
      return {
        ...record,
        article: overlaid,
        bookProgress,
      };
    })
    .filter((record) => {
      if (record.article.finishedAt !== undefined) return false;
      if (record.article.bible?.displayVersionId !== undefined) return false;
      if (record.isBook && record.bookProgress) {
        const unitCount = record.article.bookUnitCount ?? 0;
        if (
          unitCount > 0 &&
          record.bookProgress.finishedThrough >= unitCount - 1
        )
          return false;
      }
      return true;
    })
    .sort((a, b) => {
      if (a.isBook !== b.isBook) return a.isBook ? -1 : 1;
      return b.createdAt - a.createdAt;
    });
}

export function offlineUpNextRows(
  articles: readonly OfflineArticleRecord[],
  outbox: readonly OfflineMutation[],
): OfflineUpNextRow[] {
  return offlineUnreadRecords(articles, outbox).map((record) => {
    const reading = record.isBook
      ? Boolean(
          record.bookProgress &&
            (record.bookProgress.unit >= 0 ||
              record.bookProgress.finishedThrough >= 0),
        )
      : Boolean(record.resume && record.resume.percent > 0);
    return {
      _id: record.articleId as Id<"articles">,
      kind: record.isBook
        ? "book"
        : record.article.uploadedFileName
          ? "pdf"
          : "article",
      title: record.article.title,
      author: record.article.author,
      source:
        record.source ??
        (record.isBook
          ? `Book · ${record.article.bookUnitCount ?? 0} parts`
          : record.article.uploadedFileName
            ? "PDF"
            : undefined),
      minutes: record.isBook ? undefined : record.article.estimatedReadMinutes,
      excerpt: record.excerpt,
      imageUrl: record.imageUrls[0],
      bookUnitCount: record.article.bookUnitCount,
      bookProgress:
        record.isBook && record.bookProgress
          ? {
              finishedThrough: record.bookProgress.finishedThrough,
              furthestUnit: record.bookProgress.unit,
              unitCount: record.article.bookUnitCount ?? 0,
            }
          : undefined,
      fromReader: false,
      reading,
    };
  });
}

export function offlineDeskCounts(
  articles: readonly OfflineArticleRecord[],
  outbox: readonly OfflineMutation[],
): Fits {
  const unread = offlineUnreadRecords(articles, outbox).filter(
    (record) => !record.isBook,
  );
  const minutesOf = (record: OfflineArticleRecord) =>
    record.article.estimatedReadMinutes ?? 5;
  return {
    5: unread.filter((record) => minutesOf(record) <= 5).length,
    10: unread.filter((record) => minutesOf(record) <= 10).length,
    20: unread.filter((record) => minutesOf(record) <= 20).length,
    30: unread.length,
  };
}

export function offlineContinueItem(
  articles: readonly OfflineArticleRecord[],
  outbox: readonly OfflineMutation[],
) {
  const unread = offlineUnreadRecords(articles, outbox);
  let best: {
    activityAt: number;
    item: {
      article: { _id: string; title: string };
      unitIndex?: number;
      paragraphIndex?: number;
      scrollPercent: number;
      remainingMinutes?: number;
      part?: { number: number; count: number; title: string };
    };
  } | null = null;

  for (const record of unread) {
    if (record.isBook && record.bookProgress) {
      const progress = record.bookProgress;
      const started = progress.unit >= 0 || progress.finishedThrough >= 0;
      if (!started) continue;
      const activityAt = progress.lastReadAt ?? record.createdAt;
      const outline = record.bookOutline ?? [];
      const unitIndex = progress.nextUnit;
      const unitMeta = outline[unitIndex];
      const scrollPercent = progress.unit === unitIndex ? progress.scroll : 0;
      const remainingMinutes = unitMeta
        ? Math.max(1, Math.round(unitMeta.minutes * (1 - scrollPercent / 100)))
        : undefined;
      if (!best || activityAt > best.activityAt) {
        best = {
          activityAt,
          item: {
            article: { _id: record.articleId, title: record.article.title },
            unitIndex,
            paragraphIndex:
              progress.unit === unitIndex ? progress.paragraph : undefined,
            scrollPercent,
            remainingMinutes,
            part: unitMeta
              ? {
                  number: unitIndex + 1,
                  count: outline.length || (record.article.bookUnitCount ?? 1),
                  title: unitMeta.title,
                }
              : undefined,
          },
        };
      }
    } else if (!record.isBook && record.resume && record.resume.percent > 0) {
      const activityAt = record.resume.lastActivityAt || record.createdAt;
      const scrollPercent = Math.min(99, Math.max(1, record.resume.percent));
      const totalMinutes = record.article.estimatedReadMinutes;
      const remainingMinutes = totalMinutes
        ? Math.max(1, Math.round(totalMinutes * (1 - scrollPercent / 100)))
        : undefined;
      if (!best || activityAt > best.activityAt) {
        best = {
          activityAt,
          item: {
            article: { _id: record.articleId, title: record.article.title },
            paragraphIndex: record.resume.paragraphIndex,
            scrollPercent,
            remainingMinutes,
          },
        };
      }
    }
  }

  return best?.item ?? null;
}

export function offlineSuggestionsForWindow(
  articles: readonly OfflineArticleRecord[],
  outbox: readonly OfflineMutation[],
  requestedMinutes: number,
): Card[] {
  const unread = offlineUnreadRecords(articles, outbox);
  const offers: { score: number; id: string; card: Card }[] = [];

  for (const record of unread) {
    if (record.isBook && record.bookOutline && record.bookOutline.length > 0) {
      const unitIndex = record.bookProgress?.nextUnit ?? 0;
      const unit = record.bookOutline[unitIndex];
      if (!unit) continue;
      if (requestedMinutes < 30 && unit.minutes > requestedMinutes) continue;
      const started = Boolean(
        record.bookProgress &&
          (record.bookProgress.unit >= 0 ||
            record.bookProgress.finishedThrough >= 0),
      );
      offers.push({
        score: -Math.abs(unit.minutes - requestedMinutes) * 2 + 2,
        id: record.articleId,
        card: {
          _id: record.articleId as Id<"articles">,
          title: `${record.article.title} · Part ${unitIndex + 1} of ${record.bookOutline.length}`,
          author: record.article.author,
          url: record.article.url,
          imageUrl: undefined,
          estimatedReadMinutes: unit.minutes,
          publishedAt: undefined,
          excerpt: undefined,
          feedId: undefined,
          deferred: false,
          reason: started ? "Continue offline" : "Synced for offline reading",
          book: {
            unitIndex,
            unitTitle: unit.title,
            started,
          },
        },
      });
      continue;
    }

    const minutes = record.article.estimatedReadMinutes ?? 5;
    if (requestedMinutes < 30 && minutes > requestedMinutes) continue;
    offers.push({
      score: -Math.abs(minutes - requestedMinutes),
      id: record.articleId,
      card: {
        _id: record.articleId as Id<"articles">,
        title: record.article.title,
        author: record.article.author,
        url: record.article.url,
        imageUrl: undefined,
        estimatedReadMinutes: minutes,
        publishedAt: undefined,
        excerpt: record.excerpt,
        feedId: record.feed?._id as Id<"feeds"> | undefined,
        deferred: false,
        reason: `${minutes} min · Synced offline`,
        book: null,
      },
    });
  }

  offers.sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));
  return offers.map((offer) => offer.card);
}

export function offlineShortestUnread(
  articles: readonly OfflineArticleRecord[],
  outbox: readonly OfflineMutation[],
): { _id: Id<"articles">; title: string; estimatedReadMinutes: number } | null {
  const unread = offlineUnreadRecords(articles, outbox);
  let shortest: {
    _id: Id<"articles">;
    title: string;
    estimatedReadMinutes: number;
  } | null = null;
  for (const record of unread) {
    const minutes = record.isBook
      ? record.bookOutline?.[record.bookProgress?.nextUnit ?? 0]?.minutes
      : record.article.estimatedReadMinutes;
    if (typeof minutes !== "number" || minutes <= 0) continue;
    if (!shortest || minutes < shortest.estimatedReadMinutes) {
      shortest = {
        _id: record.articleId as Id<"articles">,
        title: record.article.title,
        estimatedReadMinutes: minutes,
      };
    }
  }
  return shortest;
}

export function offlineSearchMatches(
  articles: readonly OfflineArticleRecord[],
  outbox: readonly OfflineMutation[],
  rawQuery: string,
): TopicMatch[] {
  const terms = rawQuery.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (terms.length === 0) return [];

  const unread = offlineUnreadRecords(articles, outbox);
  const scored: { score: number; match: TopicMatch }[] = [];

  for (const record of unread) {
    const title = record.article.title.toLowerCase();
    const author = (record.article.author ?? "").toLowerCase();
    const excerpt = (record.excerpt ?? "").toLowerCase();
    const source = (record.source ?? "").toLowerCase();
    const haystack = `${title} ${author} ${excerpt} ${source}`;

    if (!terms.every((term) => haystack.includes(term))) continue;
    let score = 1;
    if (terms.every((term) => title.includes(term))) score += 5;
    if (title.startsWith(terms[0] ?? "")) score += 3;

    scored.push({
      score,
      match: {
        articleId: record.articleId,
        title: record.article.title,
        author: record.article.author ?? null,
        source: record.source ?? null,
        minutes: record.article.estimatedReadMinutes ?? null,
        status: record.article.finishedAt ? "Finished" : "Unread",
        url: record.article.url,
      },
    });
  }

  scored.sort((a, b) => b.score - a.score);
  return scored.map((entry) => entry.match);
}
