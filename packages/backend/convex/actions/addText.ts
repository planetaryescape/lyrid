"use node";
import { createHash } from "node:crypto";
import { ConvexError, v } from "convex/values";
import type { Id } from "../_generated/dataModel";
import { action } from "../functions";
import { ingestArticle } from "../lib/ingest";

const escaped = (text: string) =>
  text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

export const add = action({
  args: {
    title: v.string(),
    text: v.string(),
    author: v.optional(v.string()),
  },
  handler: async (ctx, args): Promise<{ articleId: Id<"articles"> }> => {
    const lines = args.text
      .toWellFormed()
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);
    if (!lines.length) throw new ConvexError("There's no text to save.");
    const title = args.title.trim() || lines[0].slice(0, 65);
    const digest = createHash("sha256")
      .update(JSON.stringify([title.toWellFormed(), lines]))
      .digest("hex");
    const articleId = await ingestArticle(ctx, ctx.readerId, {
      url: "",
      guid: `text:${digest}`,
      title,
      html: lines.map((line) => `<p>${escaped(line)}</p>`).join(""),
      author: args.author?.trim() || undefined,
    });
    if (!articleId)
      throw new ConvexError("This text is too long to keep in your account.");
    return { articleId };
  },
});
