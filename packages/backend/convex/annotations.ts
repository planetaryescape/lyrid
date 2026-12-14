import { paginationOptsValidator } from "convex/server";
import { type Infer, v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import { libraryIsActive, ownedArticle, ownedArticleCard } from "./access";
import { setAnnotationStatus } from "./articles";
import {
  internalMutation,
  internalQuery,
  type MutationCtx,
  mutation,
  type QueryCtx,
  query,
} from "./functions";
import { CURRENT_ANNOTATION_VERSION } from "./lib/annotationGate";
import { annotationType } from "./lib/annotationKinds";
import { bookBackground } from "./lib/bookBackground";
import {
  annotationGeneration,
  annotationPublicationAllowed,
  manualState,
} from "./lib/manualAnnotations";
import { marginaliaFingerprint } from "./lib/marginaliaFingerprint";
import { type CommentaryPart, commentaryPart } from "./lib/sharedCommentary";
import { withUnitText } from "./lib/sharedText";

export const listByArticle = query({
  args: {
    articleId: v.id("articles"),
    // For a book: only the notes written for the unit being read
    unitIndex: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    if (!(await ownedArticleCard(ctx, args.articleId, ctx.readerId))) return [];
    const unitIndex = args.unitIndex;
    if (unitIndex !== undefined)
      return ctx.db
        .query("annotations")
        .withIndex("by_article_and_unitIndex", (q) =>
          q.eq("articleId", args.articleId).eq("unitIndex", unitIndex),
        )
        .collect();
    return ctx.db
      .query("annotations")
      .withIndex("by_article", (q) => q.eq("articleId", args.articleId))
      .collect();
  },
});

export const markViewed = mutation({
  args: { annotationId: v.id("annotations") },
  handler: async (ctx, args) => {
    const annotation = await ctx.db.get("annotations", args.annotationId);
    if (annotation?.userId !== ctx.readerId)
      throw new Error("Annotation not found");
    if (!(await ownedArticleCard(ctx, annotation.articleId, ctx.readerId)))
      throw new Error("Annotation not found");
    if (!annotation.wasViewed)
      await ctx.db.patch(args.annotationId, { wasViewed: true });
  },
});

/** Stable presentation only: viewing/dismissing a card changes no DTO field.
 * Keep listByArticle for cached clients and bookkeeping consumers. */
export const listPresentationByArticle = query({
  args: {
    articleId: v.id("articles"),
    unitIndex: v.optional(v.number()),
    paginationOpts: paginationOptsValidator,
  },
  handler: async (ctx, args) => {
    if (!(await ownedArticleCard(ctx, args.articleId, ctx.readerId)))
      return { page: [], isDone: true, continueCursor: "" };
    const page = await ctx.db
      .query("annotations")
      .withIndex("by_article_and_unitIndex", (q) =>
        q.eq("articleId", args.articleId).eq("unitIndex", args.unitIndex),
      )
      .paginate({
        ...args.paginationOpts,
        numItems: Math.max(1, Math.min(50, args.paginationOpts.numItems)),
        maximumBytesRead: 2_000_000,
      });
    return {
      ...page,
      page: page.page
        .filter((row) => row.userId === ctx.readerId)
        .map((row) => ({
          _id: row._id,
          type: row.type,
          fallacyName: row.fallacyName,
          articleRefId: row.articleRefId,
          anchorText: row.anchorText,
          anchorStartOffset: row.anchorStartOffset,
          anchorEndOffset: row.anchorEndOffset,
          relevanceScore: row.relevanceScore,
          content: row.content,
          notePath: row.notePath,
          noteExcerpt: row.noteExcerpt,
        })),
    };
  },
});

export const markDismissed = mutation({
  args: { annotationId: v.id("annotations") },
  handler: async (ctx, args) => {
    const annotation = await ctx.db.get("annotations", args.annotationId);
    if (annotation?.userId !== ctx.readerId)
      throw new Error("Annotation not found");
    if (!(await ownedArticleCard(ctx, annotation.articleId, ctx.readerId)))
      throw new Error("Annotation not found");
    await ctx.db.patch(args.annotationId, { wasDismissed: true });
  },
});

export const deleteByArticle = internalMutation({
  args: { articleId: v.id("articles") },
  handler: async (ctx, args) => {
    if (!(await ctx.db.get(args.articleId))) return;
    // A pre-upgrade manual action may still be between its clear RPCs. It
    // cannot erase the retained/current margin after this source is adopted.
    if (await manualState(ctx, args.articleId)) return;
    const annotations = await ctx.db
      .query("annotations")
      .withIndex("by_article", (q) => q.eq("articleId", args.articleId))
      .collect();
    for (const ann of annotations) {
      await ctx.db.delete(ann._id);
    }
  },
});

/**
 * The other article a connection points at, for the margin: its title, length
 * and whether it is read or saved. Only from the signed-in reader's own
 * library; the margin offers Save for later and never a link.
 */
export const referencedArticle = query({
  args: { annotationId: v.id("annotations") },
  handler: async (ctx, args) => {
    const annotation = await ctx.db.get("annotations", args.annotationId);
    if (annotation?.userId !== ctx.readerId || !annotation.articleRefId)
      return null;
    if (!(await ownedArticleCard(ctx, annotation.articleId, ctx.readerId)))
      return null;
    const article = await ownedArticleCard(
      ctx,
      annotation.articleRefId,
      ctx.readerId,
    );
    if (!article) return null;
    const saved = await ctx.db
      .query("savedArticles")
      .withIndex("by_user_article", (q) =>
        q.eq("userId", ctx.readerId).eq("articleId", article._id),
      )
      .first();
    return {
      _id: article._id,
      title: article.title,
      estimatedReadMinutes: article.estimatedReadMinutes ?? null,
      read: article.finishedAt !== undefined,
      saved: saved !== null,
    };
  },
});

// --- Internal ---

const EXCERPT_CHARS = 280;

/** Title, length and a short excerpt of library articles, only the library's own. */
export const libraryCandidates = internalQuery({
  args: { userId: v.string(), articleIds: v.array(v.id("articles")) },
  handler: async (ctx, args) => {
    const found = await Promise.all(
      args.articleIds.map((id) => ownedArticle(ctx, id, args.userId)),
    );
    return found.flatMap((article) =>
      article
        ? [
            {
              id: article._id,
              title: article.title,
              minutes: article.estimatedReadMinutes ?? null,
              excerpt: (article.excerpt ?? article.content ?? "")
                .replace(/\s+/g, " ")
                .trim()
                .slice(0, EXCERPT_CHARS),
            },
          ]
        : [],
    );
  },
});

export const noteFields = v.object({
  type: annotationType,
  fallacyName: v.optional(v.string()),
  articleRefId: v.optional(v.id("articles")),
  anchorText: v.string(),
  anchorStartOffset: v.number(),
  anchorEndOffset: v.number(),
  content: v.string(),
  notePath: v.optional(v.string()),
  noteExcerpt: v.optional(v.string()),
  relevanceScore: v.number(),
});

export async function answeredNotes(
  ctx: Pick<QueryCtx, "db">,
  articleId: Id<"articles">,
) {
  const notes = await ctx.db
    .query("userNotes")
    .withIndex("by_article", (q) => q.eq("articleId", articleId))
    .collect();
  return new Set<string>(
    notes.flatMap((note) => (note.annotationId ? [note.annotationId] : [])),
  );
}

export async function clearPasses(
  ctx: MutationCtx,
  article: Pick<Doc<"articles">, "_id" | "userId">,
) {
  const passes = await ctx.db
    .query("marginaliaPasses")
    .withIndex("by_userId_and_articleId_and_sectionIndex", (q) =>
      q.eq("userId", article.userId).eq("articleId", article._id),
    )
    .collect();
  for (const pass of passes) await ctx.db.delete("marginaliaPasses", pass._id);
}

export async function insertNotes(
  ctx: MutationCtx,
  input: {
    article: Doc<"articles">;
    notes: Infer<typeof noteFields>[];
    kept: Pick<Doc<"annotations">, "anchorStartOffset" | "anchorEndOffset">[];
    unitIndex?: number;
    commentaryId?: Id<"sharedCommentaries">;
  },
) {
  const { article, notes, kept, unitIndex, commentaryId } = input;
  const refs = new Map<string, boolean>();
  const now = Date.now();
  for (const note of notes) {
    // A connection may only point into this library, whatever the caller says
    let articleRefId = note.articleRefId;
    if (articleRefId) {
      if (!refs.has(articleRefId))
        refs.set(
          articleRefId,
          Boolean(await ownedArticle(ctx, articleRefId, article.userId)),
        );
      if (!refs.get(articleRefId) || articleRefId === article._id)
        articleRefId = undefined;
    }
    if (note.articleRefId && !articleRefId && !note.notePath) continue;
    if (
      kept.some(
        (row) =>
          note.anchorStartOffset < row.anchorEndOffset &&
          note.anchorEndOffset > row.anchorStartOffset,
      )
    )
      continue;
    await ctx.db.insert("annotations", {
      ...note,
      articleRefId,
      articleId: article._id,
      userId: article.userId,
      unitIndex,
      commentaryId,
      wasViewed: false,
      wasDismissed: false,
      createdAt: now,
    });
  }
}

const partRows = (
  ctx: Pick<QueryCtx, "db">,
  articleId: Id<"articles">,
  part: CommentaryPart,
) =>
  ctx.db
    .query("annotations")
    .withIndex("by_article_and_unitIndex", (q) =>
      q
        .eq("articleId", articleId)
        .eq("unitIndex", part.scope === "unit" ? part.index : undefined),
    )
    .collect();

export const marginInput = internalQuery({
  args: {
    userId: v.string(),
    articleId: v.id("articles"),
    part: commentaryPart,
  },
  handler: async (ctx, { userId, articleId, part }) => {
    const article = await ownedArticle(ctx, articleId, userId);
    if (!article || !(await libraryIsActive(ctx, userId))) return null;
    const said = (await partRows(ctx, articleId, part))
      .filter((row) => row.commentaryId !== undefined)
      .map((row) => ({
        type: row.type,
        anchorText: row.anchorText,
        content: row.content,
        start: row.anchorStartOffset,
        end: row.anchorEndOffset,
      }));
    if (part.scope !== "unit")
      return article.content
        ? { article: { ...article, content: article.content }, said }
        : null;
    const unit = await ctx.db
      .query("bookUnits")
      .withIndex("by_userId_and_articleId_and_index", (q) =>
        q
          .eq("userId", userId)
          .eq("articleId", articleId)
          .eq("index", part.index),
      )
      .unique();
    if (!unit) return null;
    const summary = await ctx.db
      .query("summaries")
      .withIndex("by_article", (q) => q.eq("articleId", articleId))
      .first();
    return {
      article: {
        ...article,
        title: `${article.title}: ${unit.title}`,
        content: (await withUnitText(ctx, unit)).content,
        wordCount: unit.wordCount,
      },
      said,
      background: bookBackground({
        bookTitle: article.title,
        unitIndex: unit.index,
        outline: article.bookOutline ?? [],
        summary,
      }),
    };
  },
});

export const replacePersonal = internalMutation({
  args: {
    userId: v.string(),
    articleId: v.id("articles"),
    part: commentaryPart,
    notes: v.optional(v.array(noteFields)),
    fingerprint: v.optional(marginaliaFingerprint),
    sources: v.optional(v.array(v.string())),
    generation: v.optional(annotationGeneration),
  },
  handler: async (ctx, args) => {
    const { part } = args;
    const article = await ownedArticle(ctx, args.articleId, args.userId);
    if (!article || !(await libraryIsActive(ctx, args.userId))) return false;
    if (
      part.scope === "article" &&
      !(await annotationPublicationAllowed(ctx, article, args.generation))
    )
      return false;
    if (args.fingerprint)
      await ctx.db.patch("articles", article._id, {
        marginaliaFingerprint: args.fingerprint,
        marginaliaSources: [...new Set(args.sources)].sort(),
      });
    if (!args.notes) return true;
    const answered = await answeredNotes(ctx, article._id);
    const kept: Doc<"annotations">[] = [];
    for (const row of await partRows(ctx, article._id, part))
      if (row.commentaryId !== undefined || answered.has(row._id))
        kept.push(row);
      else await ctx.db.delete("annotations", row._id);
    await insertNotes(ctx, {
      article,
      notes: args.notes,
      kept,
      ...(part.scope === "unit" ? { unitIndex: part.index } : {}),
    });
    if (part.scope === "article") await clearPasses(ctx, article);
    return true;
  },
});

/**
 * Writes an article's margin in one transaction: the notes replace any the
 * article had, the reflection is replaced unless the reader has answered it,
 * and the article is marked annotated at the current version. A failed
 * generation never reaches here, so it can't leave a half-empty margin.
 */
export const replaceForArticle = internalMutation({
  args: {
    articleId: v.id("articles"),
    userId: v.string(),
    notes: v.array(noteFields),
    reflection: v.object({
      strongestPoint: v.string(),
      weakestAssumption: v.string(),
      credibleCounterview: v.string(),
      questionForYou: v.string(),
    }),
    // What the library held when this pass began (reading alongside, rung 2f)
    fingerprint: v.optional(marginaliaFingerprint),
    // The items the pass drew on, so a section's first reading pass can tell what is new since
    sources: v.optional(v.array(v.string())),
    generation: v.optional(annotationGeneration),
  },
  handler: async (ctx, args) => {
    const article = await ownedArticle(ctx, args.articleId, args.userId);
    if (!article && !args.generation) throw new Error("Article not found");
    if (
      !article ||
      !(await annotationPublicationAllowed(ctx, article, args.generation))
    )
      return false;
    const claim = await manualState(ctx, args.articleId);
    if (claim?.published) return false;

    const existing = await ctx.db
      .query("annotations")
      .withIndex("by_article", (q) => q.eq("articleId", args.articleId))
      .collect();
    // A reader may have answered a note while this was generating. Those
    // annotations stay, so the answer keeps its place in the margin; the new
    // notes go in around them, and any that overlap a kept anchor are dropped.
    const answered = await answeredNotes(ctx, args.articleId);
    const kept = existing.filter((row) => answered.has(row._id));
    for (const row of existing)
      if (!answered.has(row._id)) await ctx.db.delete(row._id);
    await insertNotes(ctx, { article, notes: args.notes, kept });
    const now = Date.now();

    const reflections = await ctx.db
      .query("reflections")
      .withIndex("by_article", (q) => q.eq("articleId", args.articleId))
      .collect();
    // What the reader wrote in answer is theirs; keep that reflection as it is
    if (!reflections.some((r) => r.userResponse !== undefined)) {
      for (const row of reflections) await ctx.db.delete(row._id);
      await ctx.db.insert("reflections", {
        ...args.reflection,
        articleId: args.articleId,
        userId: args.userId,
        createdAt: now,
      });
    }

    // The backfill's claim is released by the run that holds it
    // (releaseClaim), never here: this run may be older than a newer claim
    await ctx.db.patch("articles", args.articleId, {
      annotationVersion: CURRENT_ANNOTATION_VERSION,
      ...(args.fingerprint ? { marginaliaFingerprint: args.fingerprint } : {}),
      ...(args.sources
        ? { marginaliaSources: [...new Set(args.sources)].sort() }
        : {}),
    });
    // The margin was written afresh, so earlier section passes (and the
    // budget they used) belong to notes that no longer exist; an in-flight
    // pass loses its claim and writes nothing
    await clearPasses(ctx, article);
    await setAnnotationStatus(ctx, args.articleId, "annotated");
    if (claim) await ctx.db.patch(claim._id, { published: true });
    return true;
  },
});
