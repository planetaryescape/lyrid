import { v } from "convex/values";
import { spendAuthBudget } from "./access";
import { internalMutation, type MutationCtx } from "./functions";
import { initializeEmptyMetadata } from "./lib/articleMetadata";
import { DEFAULT_USER_ID } from "./lib/constants";
import { initializeEmptyFeedStatus } from "./lib/feedStatus";
import { signUpsOpen } from "./lib/signUps";
import { normalizeEmail } from "./lib/tokens";

export const SIGN_UP_LIMITS = {
  attemptsPerMinute: 30,
  accountsPerHour: 20,
  accountsPerDay: 100,
};
const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;

async function windowIsFull(ctx: MutationCtx, max: number, windowMs: number) {
  const recent = await ctx.db.query("readers").order("desc").take(max);
  const oldest = recent.at(-1);
  return (
    recent.length === max &&
    oldest !== undefined &&
    oldest.createdAt > Date.now() - windowMs
  );
}

async function accountsAreFull(ctx: MutationCtx) {
  return (
    (await windowIsFull(ctx, SIGN_UP_LIMITS.accountsPerHour, HOUR_MS)) ||
    (await windowIsFull(ctx, SIGN_UP_LIMITS.accountsPerDay, 24 * HOUR_MS))
  );
}

export const admit = internalMutation({
  args: {},
  returns: v.union(v.literal("open"), v.literal("closed"), v.literal("busy")),
  handler: async (ctx) => {
    if (!(await signUpsOpen(ctx))) return "closed" as const;
    if (await accountsAreFull(ctx)) return "busy" as const;
    return (await spendAuthBudget(
      ctx,
      "signup-attempt",
      SIGN_UP_LIMITS.attemptsPerMinute,
      MINUTE_MS,
    ))
      ? ("open" as const)
      : ("busy" as const);
  },
});

export async function openLibrary(
  ctx: MutationCtx,
  user: { _id: string; email: string; name?: string | null },
): Promise<void> {
  if (user._id === DEFAULT_USER_ID || !(await signUpsOpen(ctx)))
    throw new Error("Sign-up is closed");
  if (
    (await accountsAreFull(ctx)) ||
    !(await spendAuthBudget(
      ctx,
      "signup",
      SIGN_UP_LIMITS.accountsPerHour,
      HOUR_MS,
    ))
  )
    throw new Error("Too many new accounts");
  const email = normalizeEmail(user.email);
  await ctx.db.insert("readers", {
    authId: user._id,
    libraryId: user._id,
    status: "active",
    email,
    name: user.name?.trim() || email,
    openSignUp: true,
    createdAt: Date.now(),
  });
  await initializeEmptyMetadata(ctx, user._id);
  await initializeEmptyFeedStatus(ctx, user._id);
}
