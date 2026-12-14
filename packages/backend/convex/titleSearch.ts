import { v } from "convex/values";
import type { Doc } from "./_generated/dataModel";
import { query } from "./functions";
import { host, readStatus } from "./lib/articleCard";
import {
  metadataReady,
  readLegacyDocument,
  resolveArticleCard,
  takeCards,
} from "./lib/articleMetadata";
import { isStrongTextMatch, requiredWords } from "./lib/textMatchStrength";

/**
 * Preserve the established ranking bound while searching small card records.
 */
export const MAX_TITLE_MATCHES = 5;
/** Candidates read in full. Article bodies reach about 900 KB, so five stay far below the 16 MiB read limit. */
export const MAX_TEXT_MATCHES = 5;
const MAX_QUERY = 200;
const STATUS_ORDER = { "Up next": 0, Reading: 1, Finished: 2 } as const;

/**
 * The reader's articles whose title matches the typed words, in the shape of
 * `library/find`'s matches. The picker shows a strong one as its first card
 * while the query is still being embedded. Same eligibility as find: the
 * reader's own extracted articles, one per page, unread before read.
 */
export const matchTitles = query({
  args: { query: v.string() },
  handler: async (ctx, args) => {
    const text = args.query.trim().slice(0, MAX_QUERY);
    if (text.length < 2) return [];
    const userId = ctx.readerId;
    const source = (await metadataReady(ctx, userId))
      ? ctx.db
          .query("articleMetadata")
          .withSearchIndex("search_title", (q) =>
            q
              .search("title", text)
              .eq("userId", userId)
              .eq("extractionStatus", "extracted"),
          )
      : ctx.db
          .query("articles")
          .withSearchIndex("search_title", (q) =>
            q
              .search("title", text)
              .eq("userId", userId)
              .eq("extractionStatus", "extracted"),
          );
    const rows = await takeCards(ctx, userId, source, MAX_TITLE_MATCHES);
    const seenUrls = new Set<string>();
    const matches = [];
    for (const [rank, row] of rows.entries()) {
      // The same page saved twice is one choice.
      if (seenUrls.has(row.url)) continue;
      seenUrls.add(row.url);
      matches.push({
        rank,
        articleId: row._id,
        title: row.title,
        author: row.author ?? null,
        source: host(row.url) ?? null,
        url: row.url,
        minutes: row.estimatedReadMinutes ?? null,
        status: await readStatus(ctx, userId, row._id),
      });
    }
    return matches
      .sort(
        (a, b) =>
          STATUS_ORDER[a.status] - STATUS_ORDER[b.status] || a.rank - b.rank,
      )
      .map(({ rank: _rank, ...match }) => match);
  },
});

/**
 * The reader's articles whose text holds every typed word, for the topics that
 * name no title. Full-text search matches any shared term, so strength is
 * judged here, where the text is: a hit is returned only when every typed word
 * of three or more letters (stop words aside, the last as a prefix) appears as
 * a word in its title, excerpt or text. Same card shape and order as
 * `matchTitles`.
 */
export const matchText = query({
  args: { query: v.string() },
  handler: async (ctx, args) => {
    // Strength is judged on the whole query; only the text sent to the index is capped.
    const required = requiredWords(args.query.trim());
    if (!required) return [];
    // The index applies no Unicode normalization, so an accented word stored
    // composed and one stored decomposed are different terms. Each distinct
    // form of the query is searched; plain text has one form and one search.
    const trimmed = args.query.trim();
    const forms = [
      ...new Set(
        [trimmed, trimmed.normalize("NFC"), trimmed.normalize("NFD")].map(
          (form) => form.slice(0, MAX_QUERY),
        ),
      ),
    ];
    const userId = ctx.readerId;
    const seenUrls = new Set<string>();
    const seenIds = new Set<string>();
    const match = async (
      row: Doc<"articles">,
      content: string | undefined,
      rank: number,
    ) => {
      if (seenIds.has(row._id)) return [];
      seenIds.add(row._id);
      if (!isStrongTextMatch(required, { ...row, content })) return [];
      const card = await resolveArticleCard(ctx, row);
      // The same page saved twice is one choice.
      if (!card || seenUrls.has(card.url)) return [];
      seenUrls.add(card.url);
      return [
        {
          rank,
          articleId: card._id,
          title: card.title,
          author: card.author ?? null,
          source: host(card.url) ?? null,
          url: card.url,
          minutes: card.estimatedReadMinutes ?? null,
          status: await readStatus(ctx, userId, card._id),
        },
      ];
    };
    const matches: Awaited<ReturnType<typeof match>> = [];
    const take = async (
      index: "search_content" | "search_words",
      indexText: string,
      from: number,
    ) => {
      // Only `articles` holds the text; the card table keeps headers alone.
      const iterator = ctx.db
        .query("articles")
        .withSearchIndex(index, (q) =>
          q
            .search(
              index === "search_content" ? "content" : "searchWords",
              indexText,
            )
            .eq("userId", userId)
            .eq("extractionStatus", "extracted"),
        )
        [Symbol.asyncIterator]();
      let rank = from;
      try {
        for (; rank < MAX_TEXT_MATCHES; rank++) {
          const row = await readLegacyDocument(ctx, async () => {
            const next = await iterator.next();
            return next.done ? null : next.value;
          });
          if (!row) break;
          matches.push(
            ...(await match(
              row,
              row.content ?? row.searchWords,
              index === "search_content" ? rank : rank + 0.5,
            )),
          );
        }
      } finally {
        await iterator.return?.();
      }
      return rank;
    };
    // At most MAX_TEXT_MATCHES article bodies are read, across every form
    let inline = 0;
    let shared = 0;
    for (const indexText of forms) {
      inline = await take("search_content", indexText, inline);
      shared = await take("search_words", indexText, shared);
    }
    return matches
      .sort(
        (a, b) =>
          STATUS_ORDER[a.status] - STATUS_ORDER[b.status] || a.rank - b.rank,
      )
      .map(({ rank: _rank, ...match }) => match);
  },
});
