import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { internalMutation, type MutationCtx } from "./functions";
import { retireImportKeys } from "./lib/articleIdentity";
import {
  articleUseWithoutReflections,
  finishFeedArticleProof,
  removes,
} from "./lib/feedRemoval";
import { resumeFeedRemoval } from "./lib/feedRemovalState";
import { nodeKey } from "./lib/ideaGraph";
import { metadataLibraryRetained } from "./lib/shelfCounts";
import { detachKeepArticleReferences } from "./scriptureKeeps";
import { purgeStudyArticle } from "./scriptureStudyCleanup";

/** A complete, unchanged scan is authority; a page cutoff is not. Only the
 * transient job is written. Generic reflection writers reset its cursor and
 * increment its revision atomically, including writes behind an old cursor.
 * One byte-bounded pagination per function, even when its page is empty. */
export const prepare = internalMutation({
  args: { jobId: v.id("feedArticleCleanup") },
  handler: async (ctx, { jobId }) => {
    const job = await ctx.db.get(jobId);
    if (job?.phase !== "checking") return;
    const run = await ctx.db.get(job.runId);
    if (
      run?.phase !== "feed" ||
      run.currentJobId !== jobId ||
      run.userId !== job.userId ||
      run.feedId !== job.feedId ||
      run.choice !== job.choice
    ) {
      await ctx.db.delete(jobId);
      return;
    }
    const article = await ctx.db.get(job.articleId);
    if (
      article?.userId !== job.userId ||
      article.feedId !== job.feedId ||
      !(await metadataLibraryRetained(ctx, job.userId))
    ) {
      await ctx.db.delete(jobId);
      await resumeFeedRemoval(ctx, job);
      return;
    }
    // These policy reads and the complete-proof consumption are one atomic
    // transaction. A late personal save either protects or sees no parent.
    const use = await articleUseWithoutReflections(ctx, article);
    if (!removes(job.choice, use)) {
      await ctx.db.delete(jobId);
      await resumeFeedRemoval(ctx, job);
      return;
    }
    const page = await ctx.db
      .query("reflections")
      .withIndex("by_article", (q) => q.eq("articleId", job.articleId))
      .paginate({
        cursor: job.cursor ?? null,
        numItems: 64,
        maximumRowsRead: 64,
        maximumBytesRead: 512 * 1024,
      });
    if (page.page.some((row) => row.userResponse !== undefined)) {
      await ctx.db.delete(jobId);
      await resumeFeedRemoval(ctx, job);
      return;
    }
    if (!page.isDone) {
      await ctx.db.patch(jobId, { cursor: page.continueCursor });
      await ctx.scheduler.runAfter(0, internal.feedRemovalCleanup.prepare, {
        jobId,
      });
      return;
    }
    const current = await ctx.db.get(jobId);
    if (current?.phase !== "checking" || current.revision !== job.revision)
      return;
    await finishFeedArticleProof(ctx, job, article);
  },
});

const nextPhase = {
  highlights: "userNotes",
  userNotes: "companionThreads",
  companionThreads: "impressions",
  impressions: "bookIndexState",
  bookIndexState: "bookIndexUnits",
  bookIndexUnits: "bookPassages",
  bookPassages: "bookUnits",
  bookUnits: "marginaliaPasses",
  marginaliaPasses: "annotations",
  annotations: "summaries",
  summaries: "reflections",
  reflections: "savedArticles",
  savedArticles: "lovedArticles",
  lovedArticles: "articleTags",
  articleTags: null,
} as const;

const IDEA_KINDS = {
  highlights: "highlight",
  userNotes: "note",
  companionThreads: "answer",
} as const;

const BOOK_TEXT_BATCH = 4;
const BOOK_ROW_BATCH = 64;

type BookPhase =
  | "bookIndexState"
  | "bookIndexUnits"
  | "bookPassages"
  | "bookUnits"
  | "marginaliaPasses";

function isBookPhase(
  phase: Doc<"feedArticleCleanup">["phase"],
): phase is BookPhase {
  return (
    phase === "bookIndexState" ||
    phase === "bookIndexUnits" ||
    phase === "bookPassages" ||
    phase === "bookUnits" ||
    phase === "marginaliaPasses"
  );
}

function bookRows(
  ctx: MutationCtx,
  phase: BookPhase,
  userId: string,
  articleId: Id<"articles">,
) {
  switch (phase) {
    case "bookIndexState":
      return ctx.db
        .query(phase)
        .withIndex("by_userId_and_articleId", (q) =>
          q.eq("userId", userId).eq("articleId", articleId),
        )
        .take(BOOK_ROW_BATCH);
    case "bookIndexUnits":
      return ctx.db
        .query(phase)
        .withIndex("by_userId_and_articleId_and_stage_and_unitIndex", (q) =>
          q.eq("userId", userId).eq("articleId", articleId),
        )
        .take(BOOK_ROW_BATCH);
    case "bookPassages":
      return ctx.db
        .query(phase)
        .withIndex("by_userId_and_articleId_and_unitIndex", (q) =>
          q.eq("userId", userId).eq("articleId", articleId),
        )
        .take(BOOK_ROW_BATCH);
    case "bookUnits":
      return ctx.db
        .query(phase)
        .withIndex("by_userId_and_articleId_and_index", (q) =>
          q.eq("userId", userId).eq("articleId", articleId),
        )
        .take(BOOK_TEXT_BATCH);
    case "marginaliaPasses":
      return ctx.db
        .query(phase)
        .withIndex("by_userId_and_articleId_and_sectionIndex", (q) =>
          q.eq("userId", userId).eq("articleId", articleId),
        )
        .take(BOOK_ROW_BATCH);
  }
}

async function discardUnitStatus(ctx: MutationCtx, unit: Doc<"bookUnits">) {
  const status = await ctx.db
    .query("bookUnitStatus")
    .withIndex("by_userId_and_articleId_and_index", (q) =>
      q
        .eq("userId", unit.userId)
        .eq("articleId", unit.articleId)
        .eq("index", unit.index),
    )
    .unique();
  if (status) await ctx.db.delete(status._id);
}

/** Only an absent immutable source ID is cleanup authority. No state row can
 * be recreated by an obsolete callback, and no network slot is touched here.
 * One child per transaction reserves room for generic writer amplification,
 * including a near-limit tag and its vocabulary maintenance.
 */
export const discard = internalMutation({
  args: { jobId: v.id("feedArticleCleanup") },
  handler: async (ctx, { jobId }) => {
    const args = await ctx.db.get(jobId);
    if (!args || args.phase === "checking" || args.phase === "feed") return;
    if (await ctx.db.get(args.articleId)) return;
    if (
      args.byReader &&
      (await retireImportKeys(ctx, args.userId, args.articleId))
    ) {
      await ctx.scheduler.runAfter(0, internal.feedRemovalCleanup.discard, {
        jobId,
      });
      return;
    }
    if (await detachKeepArticleReferences(ctx, args.userId, args.articleId)) {
      await ctx.scheduler.runAfter(0, internal.feedRemovalCleanup.discard, {
        jobId,
      });
      return;
    }
    if (await purgeStudyArticle(ctx, args.userId, args.articleId)) {
      await ctx.scheduler.runAfter(0, internal.feedRemovalCleanup.discard, {
        jobId,
      });
      return;
    }
    if (args.phase === "articleTags") {
      const link = await ctx.db
        .query("articleTags")
        .withIndex("by_article", (q) => q.eq("articleId", args.articleId))
        .first();
      if (!link) {
        await ctx.db.delete(jobId);
        return;
      }
      await ctx.db.delete(link._id);
      const tag = await ctx.db.get(link.tagId);
      if (tag)
        await ctx.db.patch(tag._id, { count: Math.max(0, tag.count - 1) });
    } else if (
      args.phase === "savedArticles" ||
      args.phase === "lovedArticles"
    ) {
      const row = await ctx.db
        .query(args.phase)
        .withIndex("by_user_article", (q) =>
          q.eq("userId", args.userId).eq("articleId", args.articleId),
        )
        .first();
      if (row) await ctx.db.delete(row._id);
      else {
        const next = nextPhase[args.phase];
        await ctx.db.patch(jobId, { phase: next });
        await ctx.scheduler.runAfter(0, internal.feedRemovalCleanup.discard, {
          jobId,
        });
        return;
      }
    } else if (isBookPhase(args.phase)) {
      const rows = await bookRows(ctx, args.phase, args.userId, args.articleId);
      for (const row of rows) {
        if ("wordCount" in row) await discardUnitStatus(ctx, row);
        await ctx.db.delete(row._id);
      }
      if (!rows.length)
        await ctx.db.patch(jobId, { phase: nextPhase[args.phase] });
    } else {
      const row = await ctx.db
        .query(args.phase)
        .withIndex("by_article", (q) => q.eq("articleId", args.articleId))
        .first();
      // This cannot arise from accepted saves: saveResponse checks the source
      // in the same transaction, and eligibility checks every answered row.
      // If an out-of-band writer broke that invariant, preserve private prose.
      if (
        !args.byReader &&
        row &&
        "userResponse" in row &&
        row.userResponse !== undefined
      )
        throw new Error("Cannot discard a reader's reflection response");
      if (row) {
        await ctx.db.delete(row._id);
        if (
          args.phase === "highlights" ||
          args.phase === "userNotes" ||
          args.phase === "companionThreads"
        )
          await ctx.scheduler.runAfter(0, internal.ideaLinks.sweep, {
            userId: args.userId,
            key: nodeKey(IDEA_KINDS[args.phase], row._id),
          });
      } else {
        await ctx.db.patch(jobId, { phase: nextPhase[args.phase] });
        await ctx.scheduler.runAfter(0, internal.feedRemovalCleanup.discard, {
          jobId,
        });
        return;
      }
    }
    await ctx.scheduler.runAfter(0, internal.feedRemovalCleanup.discard, {
      jobId,
    });
  },
});
