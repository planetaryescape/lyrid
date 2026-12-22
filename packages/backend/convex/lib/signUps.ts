import type { QueryCtx } from "../_generated/server";
import { DEFAULT_USER_ID } from "./constants";

export async function signUpsOpen(ctx: Pick<QueryCtx, "db">): Promise<boolean> {
  if (process.env.SIGN_UPS?.trim() === "closed") return false;
  const owner = await ctx.db
    .query("readerAccess")
    .withIndex("by_key", (q) => q.eq("key", "owner"))
    .unique();
  return Boolean(owner?.authId);
}

export async function joinedByOpenSignUp(
  ctx: Pick<QueryCtx, "db">,
  userId: string,
): Promise<boolean> {
  if (userId === DEFAULT_USER_ID) return false;
  const reader = await ctx.db
    .query("readers")
    .withIndex("by_libraryId", (q) => q.eq("libraryId", userId))
    .first();
  return reader?.openSignUp === true;
}
