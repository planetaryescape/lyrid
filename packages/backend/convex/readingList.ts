import { ConvexError, v } from "convex/values";
import { wakeExtraction } from "./articleExtraction";
import { mutation } from "./functions";
import { plainNoteHtml } from "./lib/appleBooksImport";
import {
  findImportArticle,
  rememberImportIdentity,
} from "./lib/articleIdentity";
import { importLibraryActive } from "./lib/importJobs";
import { cleanReadingEntry, READING_LIST_BATCH } from "./lib/readingList";
import { updateQueueStats } from "./readingQueue";

export const importBatch = mutation({
  args: {
    source: v.string(),
    entries: v.array(
      v.object({
        url: v.string(),
        title: v.optional(v.string()),
        author: v.optional(v.string()),
        archived: v.optional(v.boolean()),
        savedAt: v.optional(v.number()),
        tags: v.optional(v.array(v.string())),
        folder: v.optional(v.string()),
        note: v.optional(v.string()),
      }),
    ),
  },
  returns: v.object({
    added: v.number(),
    existing: v.number(),
    skipped: v.number(),
  }),
  handler: async (ctx, { source, entries }) => {
    const userId = ctx.readerId;
    if (
      !source.trim() ||
      source.length > 60 ||
      entries.length > READING_LIST_BATCH
    )
      throw new ConvexError("Choose a smaller batch of links.");
    if (!(await importLibraryActive(ctx, userId)))
      throw new ConvexError("This library is no longer active.");
    let added = 0;
    let existing = 0;
    let skipped = 0;
    for (const item of entries) {
      const entry = cleanReadingEntry(item);
      if (!entry) {
        skipped++;
        continue;
      }
      if (await findImportArticle(ctx, userId, entry.url)) {
        existing++;
        continue;
      }
      const savedAt = entry.savedAt ?? Date.now();
      const articleId = await ctx.db.insert("articles", {
        userId,
        guid: entry.url,
        url: entry.url,
        title: entry.title ?? new URL(entry.url).hostname,
        author: entry.author,
        readingList: {
          source,
          folder: entry.folder,
          tags: entry.tags,
          archived: entry.archived,
        },
        annotationStatus: "deferred",
        extractionStatus: "pending",
        createdAt: savedAt,
        finishedAt: entry.archived ? savedAt : undefined,
      });
      const article = await ctx.db.get(articleId);
      if (!article) throw new Error("Could not save the link.");
      await rememberImportIdentity(ctx, article, entry.url, entry.url);
      await updateQueueStats(ctx, null, article);
      await ctx.db.insert("savedArticles", { userId, articleId, savedAt });
      if (entry.note) {
        await ctx.db.insert("userNotes", {
          userId,
          articleId,
          selectedText: "",
          content: plainNoteHtml(entry.note),
          contentPlain: entry.note,
          createdAt: savedAt,
          updatedAt: savedAt,
        });
      }
      added++;
    }
    if (added) await wakeExtraction(ctx, userId);
    return { added, existing, skipped };
  },
});
