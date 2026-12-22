import { v } from "convex/values";
import { mutation as publicMutation } from "./_generated/server";
import { ownerQuery } from "./functions";
import { siteUrl } from "./lib/tokens";

export const request = publicMutation({
  args: {
    email: v.string(),
    name: v.string(),
    note: v.optional(v.string()),
  },
  returns: v.object({ message: v.string() }),
  handler: async () => ({
    message: `You don't need an invite any more. Create your account at ${siteUrl()}, then sign in here.`,
  }),
});

export const listRequests = ownerQuery({
  args: {},
  returns: v.object({ pending: v.array(v.null()), recent: v.array(v.null()) }),
  handler: async () => ({ pending: [], recent: [] }),
});

export const pendingCount = ownerQuery({
  args: {},
  returns: v.number(),
  handler: async () => 0,
});

export const listInvites = ownerQuery({
  args: {},
  returns: v.array(v.null()),
  handler: async () => [],
});
