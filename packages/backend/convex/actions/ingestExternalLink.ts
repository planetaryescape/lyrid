"use node";
import { v } from "convex/values";
import { internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { internalAction } from "../_generated/server";
import { externalGuid } from "../lib/externalApi";
import { extractWebArticle } from "../lib/extractWebArticle";
import { articleFitsStorage, prepareImportContent } from "../lib/importContent";
import { readingListUrl } from "../lib/readingList";

export type IngestExternalLinkResult =
  | {
      ok: true;
      articleId: Id<"articles">;
      title: string;
      created: boolean;
      needsText: boolean;
      notes?: number;
      marks?: number;
    }
  | { ok: false; reason: "invalid_url" | "too_large" };

export const ingest = internalAction({
  args: {
    userId: v.string(),
    externalId: v.string(),
    url: v.string(),
  },
  handler: async (ctx, args): Promise<IngestExternalLinkResult> => {
    const cleanUrl = readingListUrl(args.url);
    if (!cleanUrl) return { ok: false, reason: "invalid_url" };

    const existing = await ctx.runQuery(
      internal.externalApi.articleByUrlOrExternalId,
      {
        userId: args.userId,
        url: cleanUrl,
        externalId: args.externalId,
      },
    );
    if (existing && existing.extractionStatus === "extracted") {
      return {
        ok: true,
        articleId: existing.articleId,
        title: existing.title,
        created: false,
        needsText: false,
        notes: existing.notes,
        marks: existing.marks,
      };
    }

    const guid = externalGuid(args.externalId);
    let extracted: Awaited<ReturnType<typeof extractWebArticle>> = null;
    try {
      extracted = await extractWebArticle(cleanUrl);
    } catch {
      extracted = null;
    }

    if (extracted?.content) {
      const content = prepareImportContent(extracted.content);
      if (content) {
        const published = extracted.published
          ? Date.parse(extracted.published)
          : Number.NaN;
        const row = {
          userId: args.userId,
          url: cleanUrl,
          guid,
          title: (extracted.title || cleanUrl).toWellFormed().slice(0, 500),
          ...content,
          author: extracted.author?.toWellFormed().slice(0, 200),
          publishedAt: Number.isFinite(published) ? published : undefined,
          imageUrl: extracted.image?.toWellFormed(),
        };
        if (articleFitsStorage(row)) {
          const result = await ctx.runMutation(
            internal.articles.upsertExtracted,
            row,
          );
          const summary = await ctx.runQuery(
            internal.externalApi.articleSummaryById,
            { userId: args.userId, articleId: result.articleId },
          );
          return {
            ok: true,
            articleId: result.articleId,
            title: summary?.title ?? row.title,
            created: result.created,
            needsText: summary ? summary.extractionStatus === "failed" : false,
            ...(!result.created && summary
              ? { notes: summary.notes, marks: summary.marks }
              : {}),
          };
        }
      }
    }

    const kept = await ctx.runMutation(internal.articleExtraction.keepLink, {
      userId: args.userId,
      url: cleanUrl,
      guid,
    });
    const summary = await ctx.runQuery(
      internal.externalApi.articleSummaryById,
      { userId: args.userId, articleId: kept.articleId },
    );
    const needsText = Boolean(kept.needsText);
    return {
      ok: true,
      articleId: kept.articleId,
      title: summary?.title ?? existing?.title ?? new URL(cleanUrl).hostname,
      created: !kept.alreadyExists,
      needsText,
      ...(kept.alreadyExists && !needsText && summary
        ? { notes: summary.notes, marks: summary.marks }
        : {}),
    };
  },
});
