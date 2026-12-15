import { v } from "convex/values";
import { internalQuery } from "./_generated/server";
import { ownedArticleCard } from "./access";
import { readStatus } from "./lib/articleCard";
import { biblePreferences } from "./lib/bibleSettings";
import { isDeviceAnswer } from "./lib/localContext";

const scopeValidator = v.optional(
  v.union(v.literal("articles"), v.literal("mixed"), v.literal("bible")),
);

// Data access for the "Ask your library" endpoint (lib/library.ts). Every
// lookup is scoped to the caller's library, including vector search hits.

export const recentActivity = internalQuery({
  args: { userId: v.string() },
  handler: async (ctx, args) => {
    const [impressions, interactions] = await Promise.all([
      ctx.db
        .query("impressions")
        .withIndex("by_user_updated", (q) => q.eq("userId", args.userId))
        .order("desc")
        .take(60),
      ctx.db
        .query("articleInteractions")
        .withIndex("by_user", (q) => q.eq("userId", args.userId))
        .order("desc")
        .take(1000),
    ]);
    return { impressions, interactions };
  },
});

export const loadMatches = internalQuery({
  args: {
    userId: v.string(),
    impressionIds: v.array(v.id("impressions")),
    noteIds: v.array(v.id("userNotes")),
    highlightIds: v.array(v.id("highlights")),
    threadIds: v.array(v.id("companionThreads")),
  },
  handler: async (ctx, args) => {
    const present = <T extends { userId: string }>(rows: (T | null)[]) =>
      rows.filter((row): row is T => row?.userId === args.userId);
    const [impressions, notes, highlights, threads] = await Promise.all([
      Promise.all(
        args.impressionIds.map((id) => ctx.db.get("impressions", id)),
      ),
      Promise.all(args.noteIds.map((id) => ctx.db.get("userNotes", id))),
      Promise.all(args.highlightIds.map((id) => ctx.db.get("highlights", id))),
      Promise.all(
        args.threadIds.map((id) => ctx.db.get("companionThreads", id)),
      ),
    ]);
    return {
      impressions: present(impressions),
      notes: present(notes),
      highlights: present(highlights),
      threads: present(threads).filter((row) => !isDeviceAnswer(row.model)),
    };
  },
});

export const loadArticles = internalQuery({
  args: {
    userId: v.string(),
    articleIds: v.array(v.id("articles")),
    scope: scopeValidator,
  },
  handler: async (ctx, args) => {
    const prefs = await biblePreferences(ctx, args.userId);
    const scope = prefs.enabled ? (args.scope ?? "mixed") : "articles";
    const rows = await Promise.all(
      args.articleIds.map((id) => ownedArticleCard(ctx, id, args.userId)),
    );
    return rows.map((row) =>
      row && (scope === "mixed" || (scope === "bible" ? row.bible : !row.bible))
        ? row
        : null,
    );
  },
});

/**
 * The search-only path's lookup: each article with its read status. Scoped to
 * the caller's library even though the ids came from a filtered vector search.
 */
export const findArticles = internalQuery({
  args: { userId: v.string(), articleIds: v.array(v.id("articles")) },
  handler: async (ctx, args) => {
    const rows = await Promise.all(
      args.articleIds.map(async (id) => {
        const article = await ownedArticleCard(ctx, id, args.userId);
        if (!article || article.bible) return null;
        const status = await readStatus(ctx, args.userId, id);
        return {
          articleId: article._id,
          title: article.title,
          url: article.url,
          author: article.author ?? null,
          minutes: article.estimatedReadMinutes ?? null,
          status,
        };
      }),
    );
    return rows.filter((row) => row !== null);
  },
});
