import { v } from "convex/values";
import { authBudgetLeft, spendAuthBudget } from "./access";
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

const ACCOUNT_BUDGETS = [
  {
    scope: "signup:hour",
    max: SIGN_UP_LIMITS.accountsPerHour,
    windowMs: HOUR_MS,
  },
  {
    scope: "signup:day",
    max: SIGN_UP_LIMITS.accountsPerDay,
    windowMs: 24 * HOUR_MS,
  },
];

export const admit = internalMutation({
  args: {},
  returns: v.union(v.literal("open"), v.literal("closed"), v.literal("busy")),
  handler: async (ctx) => {
    if (!(await signUpsOpen(ctx))) return "closed" as const;
    for (const { scope, max, windowMs } of ACCOUNT_BUDGETS)
      if (!(await authBudgetLeft(ctx, scope, max, windowMs)))
        return "busy" as const;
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
  for (const { scope, max, windowMs } of ACCOUNT_BUDGETS)
    if (!(await spendAuthBudget(ctx, scope, max, windowMs)))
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
