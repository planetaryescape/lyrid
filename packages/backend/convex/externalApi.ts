import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc } from "./_generated/dataModel";
import type { MutationCtx } from "./_generated/server";
import { ownedArticle, ownedArticleCard } from "./access";
import {
  EXPIRE_AFTER_MS,
  MAX_PDF_BYTES,
  STALE_AFTER_MS,
} from "./documentImports";
import { internalMutation, internalQuery } from "./functions";
import { plainNoteHtml } from "./lib/appleBooksImport";
import { findImportArticle } from "./lib/articleIdentity";
import { hasOpenLinks } from "./lib/articleShares";
import {
  EXTENSION_EXTERNAL_PREFIX,
  EXTENSION_GUID_PREFIX,
  externalGuid,
} from "./lib/externalApi";
import { articleUse, deleteArticle } from "./lib/feedRemoval";
import { importLibraryActive } from "./lib/importJobs";
import { colorFitsKind, type MarkColor, markColor } from "./lib/markColours";
import { spendDocumentAllowance } from "./lib/openSignUpLimits";
import {
  anchorQuoteInHtml,
  extractParagraphs,
  normalizeQuoteText,
} from "./lib/paragraphAnchor";
import { sha256Hex } from "./lib/tokens";
import { isHexSha256, storedSha256AsHex } from "./lib/uploadFingerprint";
import { READER_LIMITS, spendReaderLimit } from "./limits";
import { insertNote } from "./userNotes";

const MAX_ACTIVE_IMPORTS = 2;
const GRANT_TTL_MS = 60 * 60_000;
const MAX_FILE_NAME_CHARS = 200;

const PDF_FAILURE_MESSAGES: Record<string, string> = {
  scanned: "This PDF looks like scanned images without selectable text.",
  protected: "This PDF is password-protected.",
  too_long: "This PDF is over 1,500 pages, which is more than Lyrid can read.",
  empty: "No readable text was found in this PDF.",
  too_slow: "Reading this PDF timed out. Try opening it in Lyrid's add menu.",
  unreadable: "This PDF couldn't be read.",
  not_epub: "Lyrid reads PDF files here.",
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

export function articleHtml(article: Doc<"articles">) {
  return (
    article.contentHtml ??
    (article.content ?? "")
      .split(/\n+/)
      .map((line) => line.trim())
      .filter(Boolean)
      .map(plainNoteHtml)
      .join("")
  );
}

export function paragraphHashes(paragraphs: readonly string[]) {
  const hashes = new Map<number, Promise<string>>();
  return function paragraphHash(index: number | undefined) {
    if (index === undefined || !paragraphs[index]) return;
    const hash = hashes.get(index) ?? sha256Hex(paragraphs[index]);
    hashes.set(index, hash);
    return hash;
  };
}

export const highlightsForArticle = internalQuery({
  args: {
    userId: v.string(),
    articleId: v.string(),
    anchors: v.optional(v.boolean()),
  },
  handler: async (ctx, args) => {
    const id = ctx.db.normalizeId("articles", args.articleId);
    if (!id) return null;
    const article = await ownedArticleCard(ctx, id, args.userId);
    if (!article) return null;
    const rows = await ctx.db
      .query("highlights")
      .withIndex("by_userId_and_articleId", (q) =>
        q.eq("userId", args.userId).eq("articleId", id),
      )
      .take(500);
    const source =
      args.anchors &&
      rows.length &&
      !article.bible &&
      article.bookUnitCount === undefined
        ? await ownedArticle(ctx, id, args.userId)
        : null;
    const paragraphs = source ? extractParagraphs(articleHtml(source)) : [];
    const paragraphHash = paragraphHashes(paragraphs);
    return {
      articleId: id,
      title: article.title,
      highlights: await Promise.all(
        rows.map(async (row) => ({
          id: row._id,
          kind: row.kind,
          text: row.text,
          paragraphIndex: row.paragraphIndex ?? null,
          createdAt: row.createdAt,
          occurrence: args.anchors ? (row.occurrence ?? null) : undefined,
          paragraphHash: args.anchors
            ? await paragraphHash(row.paragraphIndex)
            : undefined,
        })),
      ),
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
    if (await hasOpenLinks(ctx, article._id))
      return { ok: false as const, reason: "has_share_link" as const };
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

async function insertCaptureMark(
  ctx: MutationCtx,
  article: Doc<"articles">,
  kind: Doc<"highlights">["kind"],
  anchored: { text: string; paragraphIndex: number; occurrence?: number },
  clientKey?: string,
  color?: MarkColor,
) {
  const legacyDefault = await ctx.db
    .query("legacyMarkDefaults")
    .withIndex("by_userId_and_kind", (q) =>
      q.eq("userId", article.userId).eq("kind", kind),
    )
    .unique();
  const highlightId = await ctx.db.insert("highlights", {
    articleId: article._id,
    kind,
    color: color ?? legacyDefault?.color,
    ...anchored,
    clientKey,
    licensedQuote: article.bible?.displayVersionId ? true : undefined,
    userId: article.userId,
    source: "marginalia",
    createdAt: Date.now(),
  });
  await ctx.scheduler.runAfter(0, internal.actions.readwiseSync.pushHighlight, {
    highlightId,
  });
  await ctx.scheduler.runAfter(
    0,
    internal.actions.embedReaderActivity.embedHighlight,
    { highlightId },
  );
  const mark = await ctx.db.get("highlights", highlightId);
  if (!mark) throw new Error("The new highlight is missing.");
  return mark;
}

export const createExternalHighlight = internalMutation({
  args: {
    userId: v.string(),
    articleId: v.string(),
    text: v.string(),
    kind: v.union(v.literal("highlight"), v.literal("underline")),
    color: v.optional(markColor),
    prefix: v.optional(v.string()),
    suffix: v.optional(v.string()),
    clientKey: v.optional(v.string()),
    note: v.optional(
      v.object({ body: v.string(), highlightId: v.optional(v.string()) }),
    ),
  },
  handler: async (ctx, args) => {
    const id = ctx.db.normalizeId("articles", args.articleId);
    const article = id ? await ownedArticle(ctx, id, args.userId) : null;
    const missing = { ok: false, reason: "not_found" } as const;
    const conflict = { ok: false, reason: "conflict" } as const;
    const unplaced = { ok: false, reason: "passage_not_found" } as const;
    if (!article) return missing;
    if (
      article.bookUnitCount !== undefined ||
      article.extractionStatus !== "extracted"
    )
      return unplaced;
    const text = normalizeQuoteText(args.text);
    if (!text) return unplaced;
    if (new TextEncoder().encode(text).byteLength > 32_000)
      return { ok: false as const, reason: "too_large" as const };
    const { note, clientKey, userId } = args;
    if (note && (!clientKey || !note.body.trim() || note.body.length > 12_000))
      return conflict;
    const previous =
      note && clientKey
        ? await ctx.db
            .query("userNotes")
            .withIndex("by_user_client_key", (q) =>
              q.eq("userId", userId).eq("clientKey", clientKey),
            )
            .unique()
        : null;
    if (
      previous &&
      (previous.articleId !== article._id ||
        previous.selectedText !== text ||
        !previous.highlightId ||
        (note?.highlightId && previous.highlightId !== note.highlightId))
    )
      return conflict;
    if (previous && previous.contentPlain !== note?.body)
      return { ...conflict, noteId: previous._id };

    const requested = previous?.highlightId ?? note?.highlightId;
    let mark: Doc<"highlights"> | null = null;
    if (requested) {
      const markId = ctx.db.normalizeId("highlights", requested);
      mark = markId ? await ctx.db.get("highlights", markId) : null;
      if (
        !mark ||
        mark.userId !== userId ||
        mark.articleId !== article._id ||
        mark.unitIndex !== undefined
      )
        return missing;
      if (normalizeQuoteText(mark.text) !== text) return conflict;
    } else if (clientKey) {
      mark = await ctx.db
        .query("highlights")
        .withIndex("by_user_client_key", (q) =>
          q.eq("userId", userId).eq("clientKey", clientKey),
        )
        .unique();
      if (
        mark &&
        (mark.articleId !== article._id ||
          mark.text !== text ||
          mark.kind !== args.kind)
      )
        return conflict;
    }
    if (args.color && !colorFitsKind(mark?.kind ?? args.kind, args.color))
      return { ok: false as const, reason: "wrong_color" as const };
    const created = !mark;
    if (!mark) {
      const anchored = anchorQuoteInHtml(articleHtml(article), text, {
        prefix: args.prefix,
        suffix: args.suffix,
        requireUnique: Boolean(note || args.prefix || args.suffix),
      });
      if (!anchored) return unplaced;
      mark = await insertCaptureMark(
        ctx,
        article,
        args.kind,
        anchored,
        clientKey,
        args.color,
      );
    }
    let noteId = previous?._id;
    if (note && !noteId) {
      noteId = await insertNote(ctx, {
        userId,
        articleId: article._id,
        highlightId: mark._id,
        selectedText: text,
        paragraphIndex: mark.paragraphIndex,
        occurrence: mark.occurrence,
        licensedQuote: mark.licensedQuote,
        clientKey,
        content: plainNoteHtml(note.body),
        contentPlain: note.body,
      });
    }
    return {
      ok: true as const,
      id: mark._id,
      articleId: article._id,
      title: article.title,
      kind: mark.kind,
      color: mark.color,
      text,
      paragraphIndex: mark.paragraphIndex ?? null,
      occurrence: mark.occurrence ?? null,
      created,
      noteId,
      noteCreated: Boolean(noteId && !previous),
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
        error: `That PDF is over ${MAX_PDF_BYTES / 1024 / 1024} MB, which is more than Lyrid can read.`,
      };
    if (!(await spendReaderLimit(ctx, args.userId, "pdfImport")))
      return {
        ok: false as const,
        reason: "rate_limited" as const,
        error: READER_LIMITS.pdfImport.message,
      };
    if (!(await spendDocumentAllowance(ctx, args.userId)))
      return {
        ok: false as const,
        reason: "rate_limited" as const,
        error: READER_LIMITS.documentsMonthly.message,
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
        error: "Lyrid reads PDF files.",
      };
    if (file.size > MAX_PDF_BYTES)
      return {
        ok: false as const,
        reason: "too_large" as const,
        error: `That PDF is over ${MAX_PDF_BYTES / 1024 / 1024} MB, which is more than Lyrid can read.`,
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
