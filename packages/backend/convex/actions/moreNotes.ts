"use node";
import { ConvexError, v } from "convex/values";
import { internal } from "../_generated/api";
import { action } from "../functions";
import { gateNotes } from "../lib/annotationGate";
import { annotationOutputTokens } from "../lib/annotationOutputBudget";
import { NO_PROVIDER_MESSAGE } from "../lib/providers";
import { annotate } from "../lib/readingPanel";
import { loadReaderAI } from "../lib/router";
import {
  buildMorePrompt,
  COMMENTARY_SYSTEM_PROMPT,
  type CommentaryResult,
  commentarySchemaFor,
} from "../lib/sharedCommentaryPrompt";
import { requireReaderLimit } from "../limits";
import { readShared, toSharedNote } from "./sharedCommentary";

const REFUSALS = {
  unavailable: "This text has no margin notes to add to yet.",
  busy: "The margin of this text is being written. Try again in a few minutes.",
  full: "This text has as many notes as its margin can carry.",
  no_provider: NO_PROVIDER_MESSAGE,
};

export const add = action({
  args: {
    articleId: v.id("articles"),
    unitIndex: v.optional(v.number()),
    progress: v.optional(v.number()),
  },
  handler: async (ctx, args): Promise<number> => {
    await requireReaderLimit(ctx, ctx.readerId, "ai");
    const asked = {
      userId: ctx.readerId,
      articleId: args.articleId,
      part:
        args.unitIndex === undefined
          ? { scope: "article" as const, index: 0 }
          : { scope: "unit" as const, index: args.unitIndex },
    };
    const turn = await ctx.runMutation(internal.sharedCommentary.openMore, {
      ...asked,
      progress: args.progress,
    });
    if (
      turn.state !== "first" &&
      turn.state !== "claimed" &&
      turn.state !== "private"
    )
      throw new ConvexError(REFUSALS[turn.state]);
    const { part } = turn;
    const target = { ...asked, part };
    if (turn.state === "first") {
      const read = await readShared(ctx, target, { place: false });
      if (read.state === "waiting") throw new ConvexError(REFUSALS.busy);
      if (read.state === "no_provider" || read.state === "unavailable")
        throw new ConvexError(REFUSALS[read.state]);
      return ctx.runMutation(internal.sharedCommentary.placeMore, target);
    }

    if (turn.state === "private") {
      const ai = await loadReaderAI(ctx, ctx.readerId, {
        roles: ["annotations"],
      });
      if (!ai.chain("annotations").length)
        throw new ConvexError(NO_PROVIDER_MESSAGE);
      const { object } = await annotate<CommentaryResult>({
        ai,
        schema: commentarySchemaFor("notes"),
        system: COMMENTARY_SYSTEM_PROMPT,
        prompt: buildMorePrompt(part, turn.material, turn.said, turn.add),
        maxOutputTokens: annotationOutputTokens(turn.material.words),
      });
      const { notes } = gateNotes(object.annotations, {
        content: turn.material.shown,
        offeredArticleIds: new Set(),
        cap: turn.add,
      });
      return ctx.runMutation(internal.sharedCommentary.placePrivateMore, {
        ...target,
        notes: notes.map(toSharedNote),
      });
    }

    const claim = { commentaryId: turn.commentaryId, run: turn.run };
    try {
      const ai = await loadReaderAI(ctx, ctx.readerId, {
        roles: ["annotations"],
      });
      if (!ai.chain("annotations").length)
        throw new ConvexError(NO_PROVIDER_MESSAGE);
      const { object, rank } = await annotate<CommentaryResult>({
        ai,
        schema: commentarySchemaFor("notes"),
        system: COMMENTARY_SYSTEM_PROMPT,
        prompt: buildMorePrompt(part, turn.material, turn.said, turn.add),
        maxOutputTokens: annotationOutputTokens(turn.material.words),
      });
      const { notes } = gateNotes(object.annotations, {
        content: turn.material.shown,
        offeredArticleIds: new Set(),
        cap: turn.add,
      });
      const result = await ctx.runMutation(
        internal.sharedCommentary.publishMore,
        {
          ...target,
          ...claim,
          rank,
          notes: notes.map(toSharedNote),
        },
      );
      if (result.state !== "added")
        throw new ConvexError(REFUSALS[result.state]);
      return result.added;
    } catch (error) {
      await ctx.runMutation(internal.sharedCommentary.endMore, claim);
      throw error;
    }
  },
});
