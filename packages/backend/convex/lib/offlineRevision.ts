import type { Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";

const PURGE_BATCH = 64;

export interface Place {
  userId: string;
  articleId: Id<"articles">;
  unitIndex?: number;
}

function revisionRow(
  ctx: Pick<QueryCtx, "db">,
  { userId, articleId, unitIndex }: Place,
) {
  return ctx.db
    .query("offlineRevisions")
    .withIndex("by_userId_and_articleId_and_unitIndex", (q) =>
      q
        .eq("userId", userId)
        .eq("articleId", articleId)
        .eq("unitIndex", unitIndex),
    )
    .unique();
}

async function bump(ctx: MutationCtx, place: Place) {
  const row = await revisionRow(ctx, place);
  if (row) await ctx.db.patch(row._id, { revision: row.revision + 1 });
  else await ctx.db.insert("offlineRevisions", { ...place, revision: 1 });
}

const advancedInMutation = new WeakMap<object, Set<string>>();

export async function advanceOfflineRevision(ctx: MutationCtx, place: Place) {
  const { userId, articleId, unitIndex } = place;
  const advanced = advancedInMutation.get(ctx.db) ?? new Set<string>();
  advancedInMutation.set(ctx.db, advanced);
  const wholeArticle = `${userId}:${articleId}`;
  const part = `${wholeArticle}:${unitIndex}`;
  if (advanced.has(unitIndex === undefined ? wholeArticle : part)) return;
  if (!advanced.has(wholeArticle)) {
    const card = await ctx.db
      .query("articleMetadata")
      .withIndex("by_articleId", (q) => q.eq("articleId", articleId))
      .unique();
    const owner = card ?? (await ctx.db.get("articles", articleId));
    if (owner?.userId !== userId) return;
    await bump(ctx, { userId, articleId });
    advanced.add(wholeArticle);
  }
  if (unitIndex === undefined) return;
  await bump(ctx, { userId, articleId, unitIndex });
  advanced.add(part);
}

export async function offlineRevision(
  ctx: Pick<QueryCtx, "db">,
  place: Place,
): Promise<number> {
  return (await revisionRow(ctx, place))?.revision ?? 0;
}

export async function offlineUnitRevisions(
  ctx: Pick<QueryCtx, "db">,
  userId: string,
  articleId: Id<"articles">,
): Promise<{ unitIndex: number; revision: number }[]> {
  const rows = await ctx.db
    .query("offlineRevisions")
    .withIndex("by_userId_and_articleId_and_unitIndex", (q) =>
      q.eq("userId", userId).eq("articleId", articleId).gte("unitIndex", 0),
    )
    .collect();
  return rows.flatMap(({ unitIndex, revision }) =>
    unitIndex === undefined ? [] : [{ unitIndex, revision }],
  );
}

export async function forgetOfflineRevisions(
  ctx: MutationCtx,
  userId: string,
  articleId: Id<"articles">,
) {
  const rows = await ctx.db
    .query("offlineRevisions")
    .withIndex("by_userId_and_articleId_and_unitIndex", (q) =>
      q.eq("userId", userId).eq("articleId", articleId),
    )
    .collect();
  for (const row of rows) await ctx.db.delete(row._id);
}

export async function purgeOfflineRevisions(ctx: MutationCtx, userId: string) {
  const rows = await ctx.db
    .query("offlineRevisions")
    .withIndex("by_userId_and_articleId_and_unitIndex", (q) =>
      q.eq("userId", userId),
    )
    .take(PURGE_BATCH);
  for (const row of rows) await ctx.db.delete(row._id);
  return rows.length;
}
