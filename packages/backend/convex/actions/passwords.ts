"use node";
import { hashPassword, verifyPassword } from "better-auth/crypto";
import { v } from "convex/values";
import { internalAction } from "../_generated/server";

export const hash = internalAction({
  args: { password: v.string() },
  returns: v.string(),
  handler: (_ctx, { password }) => hashPassword(password),
});

export const verify = internalAction({
  args: { hash: v.string(), password: v.string() },
  returns: v.boolean(),
  handler: (_ctx, args) => verifyPassword(args),
});
