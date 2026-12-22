"use node";
import { createHash } from "node:crypto";
import { ConvexError, v } from "convex/values";
import { api, internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { action } from "../functions";
import { ingestArticle } from "../lib/ingest";
import { textAsHtml } from "../lib/textAsHtml";
import { addWebArticle } from "./addArticleByUrl";

export const add = action({
  args: { token: v.string() },
  handler: async (ctx, { token }): Promise<{ articleId: Id<"articles"> }> => {
    const source = await ctx.runQuery(internal.shares.source, { token });
    if (!source) throw new ConvexError("This link no longer works.");
    if (source.userId === ctx.readerId) return { articleId: source.articleId };
    if (source.passage)
      return {
        articleId: await ctx.runAction(api.actions.bible.openPassage, {
          reference: source.passage,
          translation: "web",
        }),
      };
    const { copy } = source;
    if (!copy) {
      if (!source.url)
        throw new ConvexError("Only the notes were shared, not the text.");
      return {
        articleId: (await addWebArticle(ctx, ctx.readerId, source.url))
          .articleId,
      };
    }
    const html = copy.contentHtml || textAsHtml(copy.content);
    const digest = createHash("sha256")
      .update(JSON.stringify([copy.title, html]))
      .digest("hex");
    const articleId = await ingestArticle(ctx, ctx.readerId, {
      url: source.url ?? "",
      guid: source.url ?? `shared:${digest}`,
      title: copy.title,
      html,
      author: copy.author,
      publishedAt: copy.publishedAt,
      imageUrl: copy.imageUrl,
      uploadedFileName: copy.uploadedFileName,
      pageCount: copy.pageCount,
    });
    if (!articleId) throw new ConvexError("This article couldn't be added.");
    return { articleId };
  },
});
