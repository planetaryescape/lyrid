"use node";
import { v } from "convex/values";
import { internal } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import { type ActionCtx, internalAction } from "../_generated/server";
import { generateObjectWithFallback } from "../lib/aiModels";
import type { SaidNote } from "../lib/alongsidePrompt";
import {
  annotationBudget,
  type GatedNote,
  gateNotes,
} from "../lib/annotationGate";
import { annotationOutputTokens } from "../lib/annotationOutputBudget";
import { assignTags, resolveNotePath } from "../lib/annotationTags";
import { buildMarginaliaContext } from "../lib/marginaliaContext";
import { annotate } from "../lib/readingPanel";
import { loadReaderAI, type ReaderAI } from "../lib/router";
import {
  ARTICLE_PART,
  type CommentaryMargin,
  type CommentaryPart,
  commentaryPart,
} from "../lib/sharedCommentary";
import {
  buildCommentaryPrompt,
  buildConnectionsPrompt,
  buildTagPrompt,
  COMMENTARY_SYSTEM_PROMPT,
  CONNECTIONS_SYSTEM_PROMPT,
  type CommentaryMaterial,
  type CommentaryResult,
  type ConnectionsResult,
  commentaryContents,
  commentarySchemaFor,
  connectionsCap,
  connectionsSchema,
  isPersonalKind,
  TAG_SYSTEM_PROMPT,
  type TagChoice,
  tagChoiceSchema,
} from "../lib/sharedCommentaryPrompt";
import { MAX_TAGS_PER_ARTICLE, normaliseTag } from "../lib/tagMatching";

interface Target {
  userId: string;
  articleId: Id<"articles">;
  part: CommentaryPart;
}
type Generation = { run: number } | undefined;
type Placed = { tags: CommentaryMargin["tags"]; first: boolean };
type Read =
  | { state: "placed"; placed: Placed; wrote: boolean }
  | { state: "waiting" | "no_provider" | "unavailable" | "refused" };

export const toSharedNote = (note: GatedNote) => ({
  type: note.type,
  fallacyName: note.fallacyName,
  anchorText: note.anchorText,
  start: note.startOffset,
  content: note.content,
  relevanceScore: note.relevanceScore,
});

export const toStoredNote = (
  note: GatedNote,
  vaultPaths: readonly string[],
  offset = 0,
) => ({
  type: note.type,
  fallacyName: note.fallacyName,
  articleRefId: note.articleRefId as Id<"articles"> | undefined,
  anchorText: note.anchorText,
  anchorStartOffset: offset + note.startOffset,
  anchorEndOffset: offset + note.startOffset + note.anchorText.length,
  content: note.content,
  notePath: resolveNotePath(note.notePath, vaultPaths),
  noteExcerpt: note.noteExcerpt,
  relevanceScore: note.relevanceScore,
});

async function write(
  ai: ReaderAI,
  { scope, index }: CommentaryPart,
  material: CommentaryMaterial,
): Promise<{ margin: CommentaryMargin; model: string; rank: number }> {
  if (scope !== "article" && scope !== "section" && scope !== "unit")
    throw new Error("Only an article, a section or a book part has a margin");
  const part = { scope, index };
  const { object, modelId, rank } = await annotate<CommentaryResult>({
    ai,
    schema: commentarySchemaFor(commentaryContents(part)),
    system: COMMENTARY_SYSTEM_PROMPT,
    prompt: buildCommentaryPrompt(part, material),
    maxOutputTokens: annotationOutputTokens(material.words),
  });
  const { notes, rejected } = gateNotes(object.annotations, {
    content: material.shown,
    offeredArticleIds: new Set(),
    cap: annotationBudget(material.words).cap,
  });
  console.log(
    `Wrote shared commentary (${scope} ${index}) with ${modelId}: ${notes.length} of ${object.annotations.length} candidates kept`,
    rejected,
  );
  return {
    model: modelId,
    rank,
    margin: {
      notes: notes.map(toSharedNote),
      reflection: object.reflection,
      thesis: object.thesis?.trim() || undefined,
      gist: object.gist?.trim() || undefined,
      tags: (object.tags ?? [])
        .filter((tag) => tag.name.trim())
        .slice(0, MAX_TAGS_PER_ARTICLE)
        .map((tag) => ({
          name: tag.name.trim(),
          description: tag.description?.trim() || undefined,
        })),
    },
  };
}

export async function readShared(
  ctx: ActionCtx,
  target: Target,
  options: { generation?: Generation; redo?: boolean; place: boolean },
): Promise<Read> {
  const redo = options.redo ?? false;
  const turn = await ctx.runMutation(internal.sharedCommentary.open, {
    ...target,
    redo,
    backgroundUpgrade: options.place && !redo,
  });
  const place = (): Promise<Placed | null> =>
    options.place
      ? ctx.runMutation(internal.sharedCommentary.place, {
          ...target,
          generation: options.generation,
        })
      : Promise.resolve(null);
  if (turn.state === "ready") {
    const placed = await place();
    return placed
      ? { state: "placed", placed, wrote: false }
      : { state: "refused" };
  }
  if (turn.state !== "claimed") return { state: turn.state };

  const claim = {
    ...target,
    commentaryId: turn.commentaryId,
    run: turn.run,
    wanted: turn.rank,
  };
  try {
    const ai = await loadReaderAI(ctx, target.userId, {
      roles: ["annotations"],
    });
    if (!ai.chain("annotations").length) {
      await ctx.runMutation(internal.sharedCommentary.fail, claim);
      return { state: "no_provider" };
    }
    if (
      options.place &&
      target.part.scope === "article" &&
      !(await ctx.runQuery(internal.manualAnnotations.canDispatch, {
        articleId: target.articleId,
        generation: options.generation,
      }))
    ) {
      await ctx.runMutation(internal.sharedCommentary.fail, claim);
      return { state: "refused" };
    }
    const written = await write(ai, target.part, turn.material);
    await ctx.runMutation(internal.sharedCommentary.publish, {
      ...claim,
      ...written,
      redo,
    });
  } catch (error) {
    await ctx.runMutation(internal.sharedCommentary.fail, claim);
    if (!turn.improves) throw error;
    console.error("Couldn't improve shared commentary:", error);
  }
  const placed = await place();
  return placed
    ? { state: "placed", placed, wrote: true }
    : { state: "refused" };
}

export async function personalNotes(
  ctx: ActionCtx,
  ai: ReaderAI,
  article: Doc<"articles"> & { content: string },
  options: {
    offset: number;
    said: readonly SaidNote[];
    background?: string;
    context?: Awaited<ReturnType<typeof buildMarginaliaContext>>;
  },
) {
  const { articleText, contextText, vaultPaths, libraryCandidates, sources } =
    options.context ??
    (await buildMarginaliaContext(ctx, article, ai.embedder()));
  if (!sources.length) return { notes: undefined, sources };
  const words = article.content.split(/\s+/).filter(Boolean).length;
  const { object, modelId } = await annotate<ConnectionsResult>({
    ai: { ...ai, panel: () => null },
    schema: connectionsSchema,
    system: CONNECTIONS_SYSTEM_PROMPT,
    prompt: buildConnectionsPrompt({
      title: article.title,
      author: article.author,
      text: articleText,
      truncated: article.content.length > articleText.length,
      contextText: options.background
        ? `${contextText}\n\n${options.background}`
        : contextText,
      said: options.said,
      words,
    }),
    maxOutputTokens: annotationOutputTokens(words),
  });
  const { notes } = gateNotes(
    object.annotations.filter((note) => isPersonalKind(note.type)),
    {
      content: articleText,
      offeredArticleIds: new Set(libraryCandidates.map((c) => c.id)),
      cap: connectionsCap(words),
    },
  );
  console.log(
    `Wrote personal notes for "${article.title}" with ${modelId}: ${notes.length} of ${object.annotations.length} candidates kept`,
  );
  return {
    sources,
    notes: notes.map((note) => toStoredNote(note, vaultPaths, options.offset)),
  };
}

async function ownTags(
  ai: ReaderAI,
  topics: CommentaryMargin["tags"],
  vocabulary: readonly { name: string; key: string; aliases: string[] }[],
): Promise<TagChoice["tags"]> {
  const asGiven = topics.map((tag) => ({
    ...tag,
    reason: "A topic of the text.",
  }));
  const known = new Set(vocabulary.flatMap((tag) => [tag.key, ...tag.aliases]));
  const targets = ai.chain("quick");
  if (
    !vocabulary.length ||
    !targets.length ||
    topics.every((topic) => known.has(normaliseTag(topic.name)))
  )
    return asGiven;
  try {
    const { object } = await generateObjectWithFallback<TagChoice>({
      schema: tagChoiceSchema,
      system: TAG_SYSTEM_PROMPT,
      prompt: buildTagPrompt(
        topics,
        vocabulary.map((tag) => tag.name),
      ),
      targets,
      maxOutputTokens: 300,
      onFailure: ai.noteFailure,
    });
    return object.tags.length ? object.tags : asGiven;
  } catch (error) {
    console.error("Couldn't match the topics to the reader's tags:", error);
    return asGiven;
  }
}

export async function addPersonalLayer(
  ctx: ActionCtx,
  target: Target,
  options: {
    placed: Placed;
    retag: boolean;
    generation?: Generation;
    sharedPersonalise?: boolean;
    expectedManualRun?: number;
  },
) {
  const { userId, articleId, part } = target;
  try {
    const found = await ctx.runQuery(internal.annotations.marginInput, target);
    if (!found) return;
    const ai = await loadReaderAI(ctx, userId, { roles: ["annotations"] });
    const writesTags =
      part.scope === "article" || (part.scope === "unit" && part.index === 0);
    if (writesTags && (options.placed.first || options.retag)) {
      const vocabulary: { name: string; key: string; aliases: string[] }[] =
        await ctx.runQuery(internal.tags.vocabulary, { userId });
      await assignTags(ctx, {
        userId,
        articleId,
        tags: await ownTags(ai, options.placed.tags, vocabulary),
        vocabulary,
        embedder: ai.embedder(),
        generation: options.generation,
        sharedPersonalise: options.sharedPersonalise,
        expectedManualRun: options.expectedManualRun,
      });
    }
    if (!ai.chain("annotations").length) return;
    const fingerprint = await ctx.runQuery(
      internal.alongside.currentFingerprint,
      { userId },
    );
    const { notes, sources } = await personalNotes(ctx, ai, found.article, {
      offset: 0,
      said: found.said,
      background: found.background,
    });
    await ctx.runMutation(internal.annotations.replacePersonal, {
      ...target,
      notes,
      ...(part.scope === "article" ? { fingerprint, sources } : {}),
      generation: options.generation,
      sharedPersonalise: options.sharedPersonalise,
      expectedManualRun: options.expectedManualRun,
    });
  } catch (error) {
    console.error(`Personal notes failed for ${articleId}:`, error);
  }
}

export const personalise = internalAction({
  args: {
    userId: v.string(),
    articleId: v.id("articles"),
    part: commentaryPart,
    expectedManualRun: v.optional(v.number()),
  },
  handler: async (ctx, args): Promise<void> => {
    const tags: CommentaryMargin["tags"] | null = await ctx.runQuery(
      internal.sharedCommentary.placedTags,
      {
        userId: args.userId,
        articleId: args.articleId,
        part: args.part,
      },
    );
    if (tags)
      await addPersonalLayer(
        ctx,
        {
          userId: args.userId,
          articleId: args.articleId,
          part: args.part,
        },
        {
          placed: { tags, first: true },
          retag: false,
          sharedPersonalise: true,
          expectedManualRun: args.expectedManualRun,
        },
      );
  },
});

export const resumeSection = internalAction({
  args: {
    userId: v.string(),
    articleId: v.id("articles"),
    sectionIndex: v.number(),
  },
  handler: async (ctx, args): Promise<void> => {
    const result = await readShared(
      ctx,
      {
        userId: args.userId,
        articleId: args.articleId,
        part: { scope: "section", index: args.sectionIndex },
      },
      { place: true },
    );
    if (result.state === "refused")
      await ctx.runMutation(internal.sharedCommentary.deferSectionResume, args);
  },
});

export const improve = internalAction({
  args: {
    userId: v.string(),
    articleId: v.id("articles"),
    part: commentaryPart,
  },
  handler: async (ctx, args): Promise<void> => {
    await readShared(ctx, args, { place: false });
  },
});

export async function runSharedMargin(
  ctx: ActionCtx,
  options: {
    target: Target;
    label: string;
    generation?: Generation;
    redo?: boolean;
    retag?: boolean;
    setStatus: (
      status: "failed" | "skipped",
      skipReason?: "no_provider",
    ) => Promise<void>;
  },
) {
  try {
    const read = await readShared(ctx, options.target, {
      generation: options.generation,
      redo: options.redo,
      place: true,
    });
    if (read.state === "no_provider") {
      console.warn(
        `Skipped marginalia for ${options.label}: no AI provider key`,
      );
      await options.setStatus("skipped", "no_provider");
    }
    if (read.state !== "placed") return;
    await addPersonalLayer(ctx, options.target, {
      placed: read.placed,
      retag: options.retag ?? false,
      generation: options.generation,
    });
  } catch (error) {
    console.error(`Annotation generation failed for ${options.label}:`, error);
    await options.setStatus("failed");
  }
}

export async function annotateWhole(
  ctx: ActionCtx,
  args: {
    article: Doc<"articles">;
    generation?: { run: number };
    asked: boolean;
  },
) {
  const { article, generation } = args;
  const reannotating = article.annotationStatus === "annotated";
  await runSharedMargin(ctx, {
    target: {
      userId: article.userId,
      articleId: article._id,
      part: ARTICLE_PART,
    },
    label: article.title,
    generation,
    redo: args.asked,
    retag: args.asked,
    setStatus: async (status, skipReason) => {
      if (!reannotating)
        await ctx.runMutation(internal.articles.updateAnnotationStatus, {
          articleId: article._id,
          status,
          generation,
          skipReason,
        });
    },
  });
}
