import { describe, expect, it } from "vitest";
import {
  offlineContinueItem,
  offlineDeskCounts,
  offlineSearchMatches,
  offlineShortestUnread,
  offlineSuggestionsForWindow,
  offlineUpNextRows,
} from "./library";
import type { OfflineArticleRecord, OfflineMutation } from "./types";

function makeArticle(
  id: string,
  title: string,
  minutes: number,
  extra: Partial<OfflineArticleRecord> = {},
): OfflineArticleRecord {
  return {
    articleId: id,
    readerId: "default_user",
    manifestVersion: "v1",
    source: "example.com",
    excerpt: `Summary of ${title}`,
    createdAt: 1000,
    syncedAt: 2000,
    article: {
      _id: id,
      title,
      url: `https://example.com/${id}`,
      estimatedReadMinutes: minutes,
      annotationStatus: "annotated",
      extractionStatus: "extracted",
      content: "Body",
      contentHtml: "<p>Body</p>",
    },
    feed: null,
    isBook: false,
    bookOutline: null,
    bookSummaries: null,
    bookProgress: null,
    imageUrls: [],
    resume: null,
    isLoved: false,
    summary: null,
    reflection: null,
    annotations: [],
    highlights: [],
    notes: [],
    threads: [],
    ...extra,
  };
}

describe("offline library helpers", () => {
  it("computes unread shelves, desk fits, suggestions, and hides items archived or finished offline", () => {
    const articles = [
      makeArticle("a1", "Quick Note on Systems", 4, { createdAt: 2000 }),
      makeArticle("a2", "Deep Essay on Cities", 18, { createdAt: 1500 }),
      makeArticle("b1", "Systems Book", 40, {
        createdAt: 1000,
        isBook: true,
        article: {
          _id: "b1",
          title: "Systems Book",
          url: "upload:b1",
          bookUnitCount: 2,
          annotationStatus: "skipped",
          extractionStatus: "extracted",
        },
        bookOutline: [
          { title: "Chapter 1", minutes: 9 },
          { title: "Chapter 2", minutes: 12 },
        ],
        bookProgress: {
          unit: 0,
          scroll: 30,
          finishedThrough: -1,
          nextUnit: 0,
          lastReadAt: 5000,
        },
      }),
    ];

    expect(offlineDeskCounts(articles, [])).toEqual({
      5: 1,
      10: 1,
      20: 2,
      30: 2,
    });

    const fiveMin = offlineSuggestionsForWindow(articles, [], 5);
    expect(fiveMin.map((card) => card._id)).toEqual(["a1"]);

    const tenMin = offlineSuggestionsForWindow(articles, [], 10);
    expect(tenMin.map((card) => card._id)).toContain("b1");

    const cont = offlineContinueItem(articles, []);
    expect(cont?.article._id).toBe("b1");
    expect(cont?.unitIndex).toBe(0);
    expect(cont?.scrollPercent).toBe(30);

    const outbox: OfflineMutation[] = [
      {
        id: "m1",
        readerId: "default_user",
        createdAt: 6000,
        attempts: 0,
        type: "article.finish",
        articleId: "a1",
        finishedAt: 6000,
        checkpoints: [],
      },
    ];
    expect(offlineUpNextRows(articles, outbox).map((row) => row._id)).toEqual([
      "b1",
      "a2",
    ]);
    expect(offlineShortestUnread(articles, outbox)?._id).toBe("b1");
  });

  it("returns every match so filters see the whole library", () => {
    const articles = Array.from({ length: 30 }, (_, i) =>
      makeArticle(`a${i}`, `Essay ${i}`, 5),
    );
    expect(offlineSearchMatches(articles, [], "essay")).toHaveLength(30);
  });

  it("matches local offline search terms across title, excerpt, and source", () => {
    const articles = [
      makeArticle("a1", "Designing Local-First Software", 12, {
        source: "inkandswitch.com",
      }),
      makeArticle("a2", "Bread Baking Basics", 6),
    ];

    const matches = offlineSearchMatches(articles, [], "local software");
    expect(matches).toHaveLength(1);
    expect(matches[0]?.articleId).toBe("a1");
  });
});
