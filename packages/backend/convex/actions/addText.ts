"use node";
import { createHash } from "node:crypto";
import { ConvexError, v } from "convex/values";
import type { Id } from "../_generated/dataModel";
import { action } from "../functions";
import { ingestArticle } from "../lib/ingest";
import { linesAsHtml, textLines } from "../lib/textAsHtml";

export const add = action({
  args: {
    title: v.string(),
    text: v.string(),
    author: v.optional(v.string()),
  },
  handler: async (ctx, args): Promise<{ articleId: Id<"articles"> }> => {
    const lines = textLines(args.text);
    if (!lines.length) throw new ConvexError("There's no text to save.");
    const title = args.title.trim() || lines[0].slice(0, 65);
    const digest = createHash("sha256")
      .update(JSON.stringify([title.toWellFormed(), lines]))
      .digest("hex");
    const articleId = await ingestArticle(ctx, ctx.readerId, {
      url: "",
      guid: `text:${digest}`,
      title,
      html: linesAsHtml(lines),
      author: args.author?.trim() || undefined,
    });
    if (!articleId)
      throw new ConvexError("This text is too long to keep in your account.");
    return { articleId };
  },
});
