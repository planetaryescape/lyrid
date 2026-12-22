import { ConvexError } from "convex/values";
import type { MutationCtx } from "../_generated/server";
import { READER_LIMITS, spendReaderLimit } from "../limits";
import { metadataTriggers } from "./metadataTriggers";
import { joinedByOpenSignUp } from "./signUps";

export const MAX_OPEN_FEEDS = 50;

metadataTriggers.register("articles", async (ctx, change) => {
  if (change.operation !== "insert") return;
  const { userId } = change.newDoc;
  if (!(await joinedByOpenSignUp(ctx, userId))) return;
  if (!(await spendReaderLimit(ctx, userId, "newArticles")))
    throw new ConvexError(READER_LIMITS.newArticles.message);
});

metadataTriggers.register("feeds", async (ctx, change) => {
  if (change.operation !== "insert") return;
  const { userId } = change.newDoc;
  if (!(await joinedByOpenSignUp(ctx, userId))) return;
  const feeds = await ctx.innerDb
    .query("feeds")
    .withIndex("by_user", (q) => q.eq("userId", userId))
    .take(MAX_OPEN_FEEDS + 1);
  if (feeds.length > MAX_OPEN_FEEDS)
    throw new ConvexError(
      `You can follow up to ${MAX_OPEN_FEEDS} feeds. Remove one to add another.`,
    );
});

export async function spendDocumentAllowance(
  ctx: MutationCtx,
  userId: string,
): Promise<boolean> {
  return (
    !(await joinedByOpenSignUp(ctx, userId)) ||
    (await spendReaderLimit(ctx, userId, "documentsMonthly"))
  );
}
