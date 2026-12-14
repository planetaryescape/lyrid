"use node";
import { v } from "convex/values";
import { internal } from "../_generated/api";
import type { Doc } from "../_generated/dataModel";
import { internalAction } from "../_generated/server";
import { addPersonalLayer, readShared } from "./sharedCommentary";

/** Writes the margin of one reading unit, from that unit and the book's outline. */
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
    const target = {
      userId,
      articleId: article._id,
      part: { scope: "unit" as const, index: unit.index },
    };
    try {
      const read = await readShared(ctx, target, { place: true });
      if (read.state === "no_provider") {
        console.warn(
          `Skipped marginalia for unit ${unit.index} of ${article._id}: no AI provider key`,
        );
        return setStatus("skipped", "no_provider");
      }
      if (read.state === "placed")
        await addPersonalLayer(ctx, target, {
          placed: read.placed,
          retag: false,
        });
    } catch (error) {
      console.error(
        `Annotation failed for unit ${unit.index} of ${article._id}:`,
        error,
      );
      await setStatus("failed");
    }
  },
});
