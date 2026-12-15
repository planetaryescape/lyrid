"use node";
import { v } from "convex/values";
import { internal } from "../_generated/api";
import type { Doc } from "../_generated/dataModel";
import { internalAction } from "../_generated/server";
import { runSharedMargin } from "./sharedCommentary";

export const generate = internalAction({
  args: { articleId: v.id("articles"), unitIndex: v.number() },
  handler: async (ctx, args): Promise<void> => {
    const found: {
      article: Doc<"articles">;
      unit: Doc<"bookUnits">;
    } | null = await ctx.runQuery(internal.books.unitForAnnotation, args);
    if (!found?.article.bookOutline) return;
    const { article, unit } = found;
    const userId = article.userId;
    const setStatus = async (
      status: "failed" | "skipped",
      skipReason?: "no_provider",
    ): Promise<void> => {
      await ctx.runMutation(internal.books.setUnitStatus, {
        userId,
        articleId: article._id,
        unitIndex: unit.index,
        status,
        skipReason,
      });
    };

    if (unit.annotationStatus === "annotated") return;
    if (unit.wordCount < 100) return setStatus("skipped");
    await runSharedMargin(ctx, {
      target: {
        userId,
        articleId: article._id,
        part: { scope: "unit", index: unit.index },
      },
      label: `unit ${unit.index} of ${article._id}`,
      setStatus,
    });
  },
});
