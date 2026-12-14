import { defineTable } from "convex/server";
import { v } from "convex/values";

export const offlineRevisions = defineTable({
  userId: v.string(),
  articleId: v.id("articles"),
  unitIndex: v.optional(v.number()),
  revision: v.number(),
}).index("by_userId_and_articleId_and_unitIndex", [
  "userId",
  "articleId",
  "unitIndex",
]);
