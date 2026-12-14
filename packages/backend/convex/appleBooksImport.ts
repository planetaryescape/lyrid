import { ConvexError, v } from "convex/values";
import { internalMutation } from "./functions";
import {
  appleBooksBatch,
  normalizeAppleQuote,
  plainNoteHtml,
} from "./lib/appleBooksImport";
import { DEFAULT_USER_ID } from "./lib/constants";
import { colorFitsKind } from "./lib/markColours";
import { withUnitText } from "./lib/sharedText";
import { sha256Hex } from "./lib/tokens";

export const importAnnotations = internalMutation({
  args: {
    expectedOrigin: v.string(),
    articleId: v.id("articles"),
    payload: v.string(),
  },
  handler: async (ctx, args) => {
    if (process.env.SITE_URL !== args.expectedOrigin)
      throw new ConvexError("Import target does not match this deployment.");
    const owner = await ctx.db
      .query("readerAccess")
      .withIndex("by_key", (q) => q.eq("key", "owner"))
      .unique();
    if (!owner?.authId) throw new ConvexError("Claim the owner first.");
    const article = await ctx.db.get("articles", args.articleId);
    if (
      article?.userId !== DEFAULT_USER_ID ||
      !article.bookUnitCount ||
      article.extractionStatus !== "extracted"
    )
      throw new ConvexError(
        "Import requires a readable book in the owner library.",
      );
    if (new TextEncoder().encode(args.payload).length > 500_000)
      throw new ConvexError("Annotation batch is too large.");
    let json: unknown;
    try {
      json = JSON.parse(args.payload);
    } catch {
      throw new ConvexError("Invalid annotation batch.");
    }
    const parsed = appleBooksBatch.safeParse(json);
    if (!parsed.success) throw new ConvexError("Invalid annotation batch.");
    const batch = parsed.data;
    const ids = batch.annotations.map(({ original }) => original.id);
    if (new Set(ids).size !== ids.length)
      throw new ConvexError("Duplicate source annotation IDs.");
    let created = 0;
    let skipped = 0;
    let notesCreated = 0;
    for (const { original, unitIndex } of batch.annotations) {
      const key = await sha256Hex(
        `apple-books:v1:${batch.assetId}:${original.id}`,
      );
      const receipt = await ctx.db
        .query("articleImportKeys")
        .withIndex("by_userId_and_key", (q) =>
          q.eq("userId", DEFAULT_USER_ID).eq("key", key),
        )
        .unique();
      if (receipt) {
        if (receipt.articleId !== article._id)
          throw new ConvexError(
            "Source annotation already belongs to another book.",
          );
        skipped++;
        continue;
      }
      if (unitIndex !== undefined) {
        const unit = await ctx.db
          .query("bookUnits")
          .withIndex("by_userId_and_articleId_and_index", (q) =>
            q
              .eq("userId", DEFAULT_USER_ID)
              .eq("articleId", article._id)
              .eq("index", unitIndex),
          )
          .unique();
        const quote = normalizeAppleQuote(original.text);
        const content = unit
          ? normalizeAppleQuote((await withUnitText(ctx, unit)).content)
          : "";
        const offset = content.indexOf(quote);
        if (!unit || offset < 0 || content.lastIndexOf(quote) !== offset)
          throw new ConvexError(
            "Source quote does not match the selected book part.",
          );
      }
      const kind = original.underline ? "underline" : "highlight";
      const color = original.underline ? "graphite" : original.color;
      if (
        (original.underline && original.sourceStyle !== 0) ||
        !colorFitsKind(kind, color)
      )
        throw new ConvexError(
          "Unsupported source colour; nothing was imported.",
        );
      const date = original.createdAt ?? original.modifiedAt;
      if (!date) throw new ConvexError("Source annotation has no timestamp.");
      await ctx.db.insert("highlights", {
        userId: DEFAULT_USER_ID,
        articleId: article._id,
        kind,
        color,
        text: original.text,
        unitIndex,
        createdAt: Date.parse(date),
        appleBooks: {
          assetId: batch.assetId,
          bookDigest: batch.bookDigest,
          annotationId: original.id,
          cfi: original.cfi,
          sourceLocation: original.sourceLocation,
          sourceStyle: original.sourceStyle,
          originalColor: original.color,
          originalNote: original.note,
          createdAt: original.createdAt,
          modifiedAt: original.modifiedAt,
        },
      });
      if (original.note?.trim()) {
        await ctx.db.insert("userNotes", {
          userId: DEFAULT_USER_ID,
          articleId: article._id,
          selectedText: original.text,
          unitIndex,
          content: plainNoteHtml(original.note),
          contentPlain: original.note,
          createdAt: Date.parse(date),
          updatedAt: Date.parse(original.modifiedAt ?? date),
        });
        notesCreated++;
      }
      await ctx.db.insert("articleImportKeys", {
        userId: DEFAULT_USER_ID,
        articleId: article._id,
        key,
      });
      created++;
    }
    for (const document of batch.documents) {
      if ((await sha256Hex(document.plain)) !== document.sha256)
        throw new ConvexError("Source document checksum does not match.");
      const key = await sha256Hex(
        `apple-books-document:v1:${batch.assetId}:${document.sha256}`,
      );
      const receipt = await ctx.db
        .query("articleImportKeys")
        .withIndex("by_userId_and_key", (q) =>
          q.eq("userId", DEFAULT_USER_ID).eq("key", key),
        )
        .unique();
      if (receipt) {
        if (receipt.articleId !== article._id)
          throw new ConvexError(
            "Source document already belongs to another book.",
          );
        continue;
      }
      await ctx.db.insert("userNotes", {
        userId: DEFAULT_USER_ID,
        articleId: article._id,
        selectedText: "",
        prompt: document.title,
        content: plainNoteHtml(document.plain),
        contentPlain: document.plain,
        createdAt: Date.now(),
        updatedAt: Date.now(),
        importedDocument: {
          key,
          sha256: document.sha256,
          paths: document.paths,
        },
      });
      await ctx.db.insert("articleImportKeys", {
        userId: DEFAULT_USER_ID,
        articleId: article._id,
        key,
      });
      notesCreated++;
    }
    return { created, skipped, notesCreated, unplaced: 0 };
  },
});
