import { internal } from "../_generated/api";
import { metadataTriggers } from "./metadataTriggers";

metadataTriggers.register("articles", async (ctx, change) => {
  const gone = change.newDoc ? null : change.oldDoc;
  if (!gone) return;
  const reader = await ctx.innerDb
    .query("commentaryReaders")
    .withIndex("by_articleId_and_part", (q) => q.eq("articleId", gone._id))
    .first();
  if (reader)
    await ctx.scheduler.runAfter(0, internal.sharedCommentary.release, {
      articleId: gone._id,
    });
});
