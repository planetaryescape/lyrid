"use node";
import { createHash } from "node:crypto";
import { ConvexError, v } from "convex/values";
import { internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { action } from "../functions";
import { ingestArticle } from "../lib/ingest";
import { textAsHtml } from "../lib/textAsHtml";

export const add = action({
  args: { token: v.string() },
  handler: async (ctx, { token }): Promise<{ articleId: Id<"articles"> }> => {
    const source = await ctx.runQuery(internal.shares.source, { token });
    if (!source) throw new ConvexError("This link no longer works.");
    if (source.userId === ctx.readerId) return { articleId: source.articleId };
    const html = source.contentHtml || textAsHtml(source.content);
    const digest = createHash("sha256")
      .update(JSON.stringify([source.title, html]))
      .digest("hex");
    const articleId = await ingestArticle(ctx, ctx.readerId, {
      url: source.url ?? "",
      guid: source.url ?? `shared:${digest}`,
      title: source.title,
      html,
      author: source.author,
      publishedAt: source.publishedAt,
      imageUrl: source.imageUrl,
      uploadedFileName: source.uploadedFileName,
      pageCount: source.pageCount,
    });
    if (!articleId) throw new ConvexError("This article couldn't be added.");
    return { articleId };
  },
});
