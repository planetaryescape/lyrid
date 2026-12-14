import { v } from "convex/values";
import { internal } from "./_generated/api";
import { internalMutation } from "./_generated/server";
import { adoptText } from "./lib/sharedText";
import { storedSha256AsHex } from "./lib/uploadFingerprint";

const BATCH = 4;
const IMAGE_BATCH = 50;
const ORDER = ["bookImages", "articles", "bookUnits"] as const;

export const run = internalMutation({
  args: {
    table: v.optional(
      v.union(
        v.literal("bookImages"),
        v.literal("articles"),
        v.literal("bookUnits"),
      ),
    ),
    cursor: v.optional(v.union(v.string(), v.null())),
  },
  handler: async (ctx, { table = "bookImages", cursor = null }) => {
    let next: { isDone: boolean; continueCursor: string };
    if (table === "bookImages") {
      const page = await ctx.db
        .query("bookImages")
        .paginate({ numItems: IMAGE_BATCH, cursor });
      for (const row of page.page) {
        if (row.sha256 !== undefined) continue;
        const file = await ctx.db.system.get(row.storageId);
        const sha256 = file && storedSha256AsHex(file.sha256);
        if (sha256) await ctx.db.patch("bookImages", row._id, { sha256 });
      }
      next = page;
    } else {
      const page =
        table === "articles"
          ? await ctx.db.query("articles").paginate({ numItems: BATCH, cursor })
          : await ctx.db
              .query("bookUnits")
              .paginate({ numItems: BATCH, cursor });
      for (const row of page.page) await adoptText(ctx.db, table, row);
      next = page;
    }
    const after = ORDER[ORDER.indexOf(table) + 1];
    if (!next.isDone)
      await ctx.scheduler.runAfter(0, internal.sharedTextBackfill.run, {
        table,
        cursor: next.continueCursor,
      });
    else if (after)
      await ctx.scheduler.runAfter(0, internal.sharedTextBackfill.run, {
        table: after,
      });
  },
});
