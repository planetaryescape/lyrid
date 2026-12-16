import type { Id } from "../_generated/dataModel";
import type { MutationCtx } from "../functions";

export async function placeOverview(
  ctx: MutationCtx,
  args: {
    userId: string;
    articleId: Id<"articles">;
    thesis: string;
    gist: string;
    model: string;
    commentaryId?: Id<"sharedCommentaries">;
  },
) {
  const thesis = args.thesis.trim();
  const gist = args.gist.trim();
  if (!thesis || !gist) return null;
  const existing = await ctx.db
    .query("summaries")
    .withIndex("by_article", (q) => q.eq("articleId", args.articleId))
    .first();
  if (!existing)
    return ctx.db.insert("summaries", {
      ...args,
      thesis,
      gist,
      createdAt: Date.now(),
    });
  const hasMap = Boolean(existing.ideas?.length || existing.claims?.length);
  if (args.commentaryId && existing.commentaryId && !hasMap) {
    await ctx.db.patch("summaries", existing._id, {
      thesis,
      gist,
      model: args.model,
      commentaryId: args.commentaryId,
    });
    return existing._id;
  }
  if (existing.thesis?.trim()) return null;
  const keepGist = hasMap && existing.gist.trim() !== "";
  await ctx.db.patch("summaries", existing._id, {
    thesis,
    gist: keepGist ? existing.gist : gist,
  });
  return existing._id;
}
