import { v } from "convex/values";
import { internal } from "./_generated/api";
import { ownedArticleCard } from "./access";
import {
  EXPIRE_AFTER_MS,
  MAX_PDF_BYTES,
  STALE_AFTER_MS,
} from "./documentImports";
import { internalMutation, internalQuery } from "./functions";
import { findImportArticle } from "./lib/articleIdentity";
import {
  EXTENSION_EXTERNAL_PREFIX,
  EXTENSION_GUID_PREFIX,
  externalGuid,
} from "./lib/externalApi";
import { articleUse, deleteArticle } from "./lib/feedRemoval";
import { importLibraryActive } from "./lib/importJobs";
import { anchorQuoteInHtml, normalizeQuoteText } from "./lib/paragraphAnchor";
import { assertBytes } from "./lib/readerBodies";
import { withText } from "./lib/sharedText";
import { isHexSha256, storedSha256AsHex } from "./lib/uploadFingerprint";
import { READER_LIMITS, spendReaderLimit } from "./limits";

const MAX_ACTIVE_IMPORTS = 2;
const GRANT_TTL_MS = 60 * 60_000;
const MAX_FILE_NAME_CHARS = 200;

const PDF_FAILURE_MESSAGES: Record<string, string> = {
  scanned: "This PDF looks like scanned images without selectable text.",
  protected: "This PDF is password-protected.",
  too_long:
    "This PDF is over 1,500 pages, which is more than Marginalia can read.",
  empty: "No readable text was found in this PDF.",
  too_slow:
    "Reading this PDF timed out. Try opening it in Marginalia's add menu.",
  unreadable: "This PDF couldn't be read.",
  not_epub: "Marginalia reads PDF files here.",
};

export const articleByExternalId = internalQuery({
  args: { userId: v.string(), externalId: v.string() },
  handler: async (ctx, args) => {
    const article = await findImportArticle(
      ctx,
      args.userId,
      "",
      externalGuid(args.externalId),
    );
    return article?._id ?? null;
  },
});

export const articleByUrlOrExternalId = internalQuery({
  args: { userId: v.string(), url: v.string(), externalId: v.string() },
  handler: async (ctx, args) => {
    const article = await findImportArticle(
      ctx,
      args.userId,
      args.url,
      externalGuid(args.externalId),
    );
    if (!article) return null;
    const [notes, marks] = await Promise.all([
      ctx.db
        .query("userNotes")
        .withIndex("by_article", (q) => q.eq("articleId", article._id))
        .take(100),
      ctx.db
        .query("highlights")
        .withIndex("by_userId_and_articleId", (q) =>
          q.eq("userId", args.userId).eq("articleId", article._id),
        )
        .take(500),
    ]);
    return {
      articleId: article._id,
      title: article.title,
      extractionStatus: article.extractionStatus,
      notes: notes.filter((note) => note.userId === args.userId).length,
      marks: marks.filter((mark) => mark.userId === args.userId).length,
    };
  },
});

export const articleSummaryById = internalQuery({
  args: { userId: v.string(), articleId: v.id("articles") },
  handler: async (ctx, args) => {
    const article = await ownedArticleCard(ctx, args.articleId, args.userId);
    if (!article) return null;
    const [notes, marks] = await Promise.all([
      ctx.db
        .query("userNotes")
        .withIndex("by_article", (q) => q.eq("articleId", article._id))
        .take(100),
      ctx.db
        .query("highlights")
        .withIndex("by_userId_and_articleId", (q) =>
          q.eq("userId", args.userId).eq("articleId", article._id),
        )
        .take(500),
    ]);
    return {
      articleId: article._id,
      title: article.title,
      extractionStatus: article.extractionStatus,
      notes: notes.filter((note) => note.userId === args.userId).length,
      marks: marks.filter((mark) => mark.userId === args.userId).length,
    };
  },
});

export const highlightsForArticle = internalQuery({
  args: { userId: v.string(), articleId: v.string() },
  handler: async (ctx, args) => {
    const id = ctx.db.normalizeId("articles", args.articleId);
    if (!id) return null;
    const article = await ownedArticleCard(ctx, id, args.userId);
    if (!article) return null;
    const rows = await ctx.db
      .query("highlights")
      .withIndex("by_article", (q) => q.eq("articleId", id))
      .take(500);
    return {
      articleId: id,
      title: article.title,
      highlights: rows
        .filter((row) => row.userId === args.userId)
        .map((row) => ({
          id: row._id,
          kind: row.kind,
          text: row.text,
          paragraphIndex: row.paragraphIndex ?? null,
          createdAt: row.createdAt,
        })),
    };
  },
});

export const savedByUrl = internalQuery({
  args: { userId: v.string(), url: v.string() },
  handler: async (ctx, args) => {
    const article = await findImportArticle(ctx, args.userId, args.url);
    if (!article || article.extractionStatus === "pending") return null;
    const [notes, marks] = await Promise.all([
      ctx.db
        .query("userNotes")
        .withIndex("by_article", (q) => q.eq("articleId", article._id))
        .take(100),
      ctx.db
        .query("highlights")
        .withIndex("by_userId_and_articleId", (q) =>
          q.eq("userId", args.userId).eq("articleId", article._id),
        )
        .take(500),
    ]);
    return {
      saved: true as const,
      articleId: article._id,
      title: article.title,
      notes: notes.filter((note) => note.userId === args.userId).length,
      marks: marks.filter((mark) => mark.userId === args.userId).length,
      ...(article.extractionStatus === "failed" ? { needsText: true } : {}),
    };
  },
});

export const deleteExternalArticle = internalMutation({
  args: { userId: v.string(), articleId: v.string() },
  handler: async (ctx, args) => {
    const id = ctx.db.normalizeId("articles", args.articleId);
    const article = id ? await ctx.db.get(id) : null;
    if (
      !article ||
      article.userId !== args.userId ||
      !article.guid.startsWith(EXTENSION_GUID_PREFIX)
    )
      return { ok: false as const, reason: "not_found" as const };
    if ((await articleUse(ctx, article)).marked)
      return { ok: false as const, reason: "has_notes" as const };
    if (article.bookUnitCount !== undefined) {
      const book = await ctx.db
        .query("books")
        .withIndex("by_userId_and_articleId", (q) =>
          q.eq("userId", args.userId).eq("articleId", article._id),
        )
        .unique();
      if (book) await ctx.db.delete("books", book._id);
      await ctx.db.patch("articles", article._id, {
        extractionStatus: "pending",
      });
      await ctx.scheduler.runAfter(0, internal.books.discardBook, {
        userId: args.userId,
        articleId: article._id,
      });
      return { ok: true as const };
    }
    await deleteArticle(ctx, article);
    return { ok: true as const };
  },
});

export const createExternalHighlight = internalMutation({
  args: {
    userId: v.string(),
    articleId: v.string(),
    text: v.string(),
    kind: v.union(v.literal("highlight"), v.literal("underline")),
    prefix: v.optional(v.string()),
    suffix: v.optional(v.string()),
    clientKey: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const id = ctx.db.normalizeId("articles", args.articleId);
    const rawArticle = id ? await ctx.db.get("articles", id) : null;
    if (!rawArticle || rawArticle.userId !== args.userId)
      return { ok: false as const, reason: "not_found" as const };
    if (
      rawArticle.bookUnitCount !== undefined ||
      rawArticle.extractionStatus !== "extracted"
    )
      return { ok: false as const, reason: "passage_not_found" as const };

    const normalized = normalizeQuoteText(args.text);
    if (!normalized)
      return { ok: false as const, reason: "passage_not_found" as const };
    if (new TextEncoder().encode(normalized).byteLength > 32_000)
      return { ok: false as const, reason: "too_large" as const };
    assertBytes(normalized, 32_000, "Marked passage");

    if (args.clientKey !== undefined) {
      const existing = await ctx.db
        .query("highlights")
        .withIndex("by_user_client_key", (q) =>
          q.eq("userId", args.userId).eq("clientKey", args.clientKey),
        )
        .unique();
      if (existing) {
        if (existing.articleId !== rawArticle._id)
          return { ok: false as const, reason: "conflict" as const };
        return {
          ok: true as const,
          id: existing._id,
          articleId: rawArticle._id,
          title: rawArticle.title,
          kind: existing.kind,
          text: existing.text,
          paragraphIndex: existing.paragraphIndex ?? null,
          occurrence: existing.occurrence ?? null,
          created: false,
        };
      }
    }

    const article = await withText(ctx, rawArticle);
    const html =
      article.contentHtml ??
      (article.content
        ? article.content
            .split(/\n+/)
            .map((line) => line.trim())
            .filter(Boolean)
            .map((line) => `<p>${line}</p>`)
            .join("")
        : "");
    const anchored = anchorQuoteInHtml(html, normalized, {
      prefix: args.prefix,
      suffix: args.suffix,
    });
    if (!anchored)
      return { ok: false as const, reason: "passage_not_found" as const };

    const legacyDefault = await ctx.db
      .query("legacyMarkDefaults")
      .withIndex("by_userId_and_kind", (q) =>
        q.eq("userId", args.userId).eq("kind", args.kind),
      )
      .unique();

    const highlightId = await ctx.db.insert("highlights", {
      articleId: rawArticle._id,
      kind: args.kind,
      color: legacyDefault?.color,
      text: anchored.text,
      paragraphIndex: anchored.paragraphIndex,
      occurrence: anchored.occurrence,
      clientKey: args.clientKey,
      licensedQuote: rawArticle.bible?.displayVersionId ? true : undefined,
      userId: args.userId,
      source: "marginalia",
      createdAt: Date.now(),
    });
    await ctx.scheduler.runAfter(
      0,
      internal.actions.readwiseSync.pushHighlight,
      { highlightId },
    );
    await ctx.scheduler.runAfter(
      0,
      internal.actions.embedReaderActivity.embedHighlight,
      { highlightId },
    );
    return {
      ok: true as const,
      id: highlightId,
      articleId: rawArticle._id,
      title: rawArticle.title,
      kind: args.kind,
      text: anchored.text,
      paragraphIndex: anchored.paragraphIndex,
      occurrence: anchored.occurrence ?? null,
      created: true,
    };
  },
});

export const deleteExternalHighlight = internalMutation({
  args: {
    userId: v.string(),
    articleId: v.string(),
    highlightId: v.string(),
  },
  handler: async (ctx, args) => {
    const articleId = ctx.db.normalizeId("articles", args.articleId);
    const highlightId = ctx.db.normalizeId("highlights", args.highlightId);
    if (!articleId || !highlightId)
      return { ok: false as const, reason: "not_found" as const };
    const row = await ctx.db.get("highlights", highlightId);
    if (
      !row ||
      row.userId !== args.userId ||
      row.articleId !== articleId ||
      !row.clientKey?.startsWith(EXTENSION_EXTERNAL_PREFIX)
    )
      return { ok: false as const, reason: "not_found" as const };
    await ctx.db.delete("highlights", highlightId);
    if (row.readerHighlightId && row.source !== "reader") {
      await ctx.scheduler.runAfter(
        0,
        internal.actions.readwiseSync.deleteHighlight,
        {
          userId: row.userId,
          readerHighlightId: row.readerHighlightId,
        },
      );
    }
    return { ok: true as const };
  },
});

export const generateExternalPdfUploadUrl = internalMutation({
  args: {
    userId: v.string(),
    sha256: v.string(),
    size: v.number(),
  },
  handler: async (ctx, args) => {
    if (!(await importLibraryActive(ctx, args.userId)))
      return {
        ok: false as const,
        reason: "unavailable" as const,
        error: "This library is no longer active.",
      };
    if (
      !isHexSha256(args.sha256) ||
      !Number.isSafeInteger(args.size) ||
      args.size < 1
    )
      return {
        ok: false as const,
        reason: "invalid" as const,
        error: "That file couldn't be checked. Try again.",
      };
    if (args.size > MAX_PDF_BYTES)
      return {
        ok: false as const,
        reason: "too_large" as const,
        error: `That PDF is over ${MAX_PDF_BYTES / 1024 / 1024} MB, which is more than Marginalia can read.`,
      };
    if (!(await spendReaderLimit(ctx, args.userId, "pdfImport")))
      return {
        ok: false as const,
        reason: "rate_limited" as const,
        error: READER_LIMITS.pdfImport.message,
      };
    await ctx.db.insert("uploadGrants", {
      userId: args.userId,
      issuedAt: Date.now(),
      sha256: args.sha256.toLowerCase(),
      size: args.size,
    });
    const uploadUrl = await ctx.storage.generateUploadUrl();
    return { ok: true as const, uploadUrl };
  },
});

export const startExternalPdfImport = internalMutation({
  args: {
    userId: v.string(),
    externalId: v.string(),
    storageId: v.string(),
    fileName: v.string(),
    url: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    if (!(await importLibraryActive(ctx, args.userId)))
      return {
        ok: false as const,
        reason: "invalid" as const,
        error: "This library is no longer active.",
      };
    const guid = externalGuid(args.externalId);
    const existing = await findImportArticle(
      ctx,
      args.userId,
      args.url ?? "",
      guid,
    );
    if (existing && existing.extractionStatus === "extracted") {
      return {
        ok: true as const,
        status: "ready" as const,
        articleId: existing._id,
        title: existing.title,
        created: false,
      };
    }

    const storageId = ctx.db.system.normalizeId("_storage", args.storageId);
    const file = storageId
      ? await ctx.db.system.get("_storage", storageId)
      : null;
    if (!storageId || !file)
      return {
        ok: false as const,
        reason: "invalid" as const,
        error: "That upload didn't arrive. Try again.",
      };
    const claimed = await ctx.db
      .query("documentImports")
      .withIndex("by_storageId", (q) => q.eq("storageId", storageId))
      .first();
    if (claimed)
      return {
        ok: false as const,
        reason: "conflict" as const,
        error: "That upload is already being read.",
      };
    const imageOwner = await ctx.db
      .query("bookImages")
      .withIndex("by_storageId", (q) => q.eq("storageId", storageId))
      .first();
    if (imageOwner)
      return {
        ok: false as const,
        reason: "conflict" as const,
        error: "That upload is already being read.",
      };

    const now = Date.now();
    const storedHash = storedSha256AsHex(file.sha256);
    const unused = (
      await ctx.db
        .query("uploadGrants")
        .withIndex("by_userId_and_issuedAt", (q) =>
          q.eq("userId", args.userId).gt("issuedAt", now - GRANT_TTL_MS),
        )
        .take(50)
    ).filter((grant) => grant.usedAt === undefined);
    const grant = unused.find(
      (candidate) =>
        storedHash !== null &&
        candidate.sha256 === storedHash &&
        candidate.size === file.size,
    );
    if (!grant)
      return {
        ok: false as const,
        reason: "invalid" as const,
        error: "That upload didn't come from you.",
      };
    if (
      file.contentType !== undefined &&
      file.contentType !== "application/pdf"
    )
      return {
        ok: false as const,
        reason: "invalid" as const,
        error: "Marginalia reads PDF files.",
      };
    if (file.size > MAX_PDF_BYTES)
      return {
        ok: false as const,
        reason: "too_large" as const,
        error: `That PDF is over ${MAX_PDF_BYTES / 1024 / 1024} MB, which is more than Marginalia can read.`,
      };

    const reading = await ctx.db
      .query("documentImports")
      .withIndex("by_userId_and_status", (q) =>
        q.eq("userId", args.userId).eq("status", "reading"),
      )
      .take(MAX_ACTIVE_IMPORTS + 1);
    const active = reading.filter(
      (row) =>
        row.status === "reading" && now - row.updatedAt <= STALE_AFTER_MS,
    );
    if (active.length >= MAX_ACTIVE_IMPORTS)
      return {
        ok: false as const,
        reason: "busy" as const,
        error: "Two files are already being read. Wait for one to finish.",
      };

    const fileName =
      args.fileName
        .toWellFormed()
        .split(/[\\/]/)
        .pop()
        ?.trim()
        .slice(0, MAX_FILE_NAME_CHARS) || "Untitled.pdf";

    await ctx.db.patch("uploadGrants", grant._id, { usedAt: now });
    const importId = await ctx.db.insert("documentImports", {
      userId: args.userId,
      storageId,
      fileName,
      sourceUrl: args.url?.toWellFormed(),
      externalGuid: guid,
      format: "pdf",
      status: "reading",
      step: "text",
      createdAt: now,
      updatedAt: now,
    });
    await ctx.scheduler.runAfter(0, internal.actions.importPdf.run, {
      importId,
    });
    await ctx.scheduler.runAfter(
      EXPIRE_AFTER_MS,
      internal.documentImports.expire,
      { importId },
    );
    return {
      ok: true as const,
      status: "reading" as const,
      importId,
    };
  },
});

export const pdfImportStatus = internalQuery({
  args: { userId: v.string(), importId: v.string() },
  handler: async (ctx, args) => {
    const id = ctx.db.normalizeId("documentImports", args.importId);
    const row = id ? await ctx.db.get("documentImports", id) : null;
    if (!row || row.userId !== args.userId) return null;
    const stale =
      row.status === "reading" && Date.now() - row.updatedAt > STALE_AFTER_MS;
    const status = stale ? ("failed" as const) : row.status;
    const failure = stale ? ("too_slow" as const) : row.failure;
    return {
      importId: row._id,
      status,
      step: row.step,
      ...(row.pages !== undefined ? { pages: row.pages } : {}),
      ...(row.articleId ? { articleId: row.articleId } : {}),
      ...(row.title ? { title: row.title } : {}),
      ...(status === "ready" ? { created: row.created ?? true } : {}),
      ...(failure
        ? {
            failure,
            error:
              PDF_FAILURE_MESSAGES[failure] ?? "This PDF couldn't be read.",
          }
        : {}),
    };
  },
});
