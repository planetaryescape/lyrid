"use node";
import { ConvexError, v } from "convex/values";
import { internal } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import type { ActionCtx } from "../_generated/server";
import { action } from "../functions";
import { extractWebArticle } from "../lib/extractWebArticle";
import { ingestArticle } from "../lib/ingest";
import { readingListUrl } from "../lib/readingList";

export async function addWebArticle(
  ctx: ActionCtx,
  readerId: string,
  link: string,
  html?: string,
): Promise<{
  articleId: Id<"articles">;
  alreadyExists: boolean;
  needsText?: boolean;
}> {
  const url = readingListUrl(link);
  if (!url)
    throw new ConvexError("Paste a public web link without sign-in details.");
  const target = { userId: readerId, url };
  const existing: Doc<"articles"> | null = await ctx.runQuery(
    internal.articles.getByUrl,
    target,
  );
  if (existing)
    return {
      articleId: existing._id,
      alreadyExists: true,
      needsText: existing.extractionStatus === "failed" || undefined,
    };

  let result: Awaited<ReturnType<typeof extractWebArticle>>;
  try {
    result = await extractWebArticle(url, html);
  } catch {
    return ctx.runMutation(internal.articleExtraction.keepLink, target);
  }
  if (!result?.content)
    return ctx.runMutation(internal.articleExtraction.keepLink, target);
  const published = result.published ? Date.parse(result.published) : NaN;
  const articleId = await ingestArticle(ctx, readerId, {
    url,
    title: result.title || url,
    html: result.content,
    author: result.author,
    publishedAt: Number.isFinite(published) ? published : undefined,
    imageUrl: result.image,
  });
  if (!articleId)
    return ctx.runMutation(internal.articleExtraction.keepLink, target);
  return { articleId, alreadyExists: false };
}

export const add = action({
  args: { url: v.string(), html: v.optional(v.string()) },
  handler: (ctx, args) => addWebArticle(ctx, ctx.readerId, args.url, args.html),
});
