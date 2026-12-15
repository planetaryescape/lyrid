"use node";
import { ConvexError, v } from "convex/values";
import { internal } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import { action } from "../functions";
import { extractWebArticle } from "../lib/extractWebArticle";
import { ingestArticle } from "../lib/ingest";
import { readingListUrl } from "../lib/readingList";

export const add = action({
  args: { url: v.string(), html: v.optional(v.string()) },
  handler: async (
    ctx,
    args,
  ): Promise<{
    articleId: Id<"articles">;
    alreadyExists: boolean;
    needsText?: boolean;
  }> => {
    const url = readingListUrl(args.url);
    if (!url)
      throw new ConvexError("Paste a public web link without sign-in details.");
    const link = { userId: ctx.readerId, url };
    const existing: Doc<"articles"> | null = await ctx.runQuery(
      internal.articles.getByUrl,
      link,
    );
    if (existing)
      return {
        articleId: existing._id,
        alreadyExists: true,
        needsText: existing.extractionStatus === "failed" || undefined,
      };

    let result: Awaited<ReturnType<typeof extractWebArticle>>;
    try {
      result = await extractWebArticle(url, args.html);
    } catch {
      return ctx.runMutation(internal.articleExtraction.keepLink, link);
    }
    if (!result?.content)
      return ctx.runMutation(internal.articleExtraction.keepLink, link);
    const published = result.published ? Date.parse(result.published) : NaN;
    const articleId = await ingestArticle(ctx, ctx.readerId, {
      url,
      title: result.title || url,
      html: result.content,
      author: result.author,
      publishedAt: Number.isFinite(published) ? published : undefined,
      imageUrl: result.image,
    });
    if (!articleId)
      return ctx.runMutation(internal.articleExtraction.keepLink, link);
    return { articleId, alreadyExists: false };
  },
});
