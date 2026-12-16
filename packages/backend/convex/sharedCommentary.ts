import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { libraryIsActive, ownedArticle } from "./access";
import {
  answeredNotes,
  clearPasses,
  insertNotes,
  partRows,
  replaceReflection,
} from "./annotations";
import { setAnnotationStatus } from "./articles";
import { syncUnitMetadata } from "./books";
import {
  internalMutation,
  internalQuery,
  type MutationCtx,
  type QueryCtx,
} from "./functions";
import {
  CURRENT_ANNOTATION_VERSION,
  moreNotesBudget,
} from "./lib/annotationGate";
import { DEFAULT_USER_ID } from "./lib/constants";
import {
  annotationGeneration,
  annotationPublicationAllowed,
  annotationSourceActive,
  manualLeaseActive,
  manualState,
} from "./lib/manualAnnotations";
import { placeOverview } from "./lib/placeOverview";
import {
  COUNCIL_RANK,
  modelChain,
  modelRank,
  panelChosen,
} from "./lib/providers";
import { readerProviders, settingsRow } from "./lib/readerAI";
import { sectionPastImportAt } from "./lib/readingSections";
import { validSharedEmbedding } from "./lib/sharedCache";
import {
  ARTICLE_PART,
  BOOK_SUMMARY_LEASE_MS,
  COMMENTARY_LEASE_MS,
  type Commentary,
  type CommentaryMargin,
  type CommentaryPart,
  type CommentaryReader,
  commentariesFor,
  commentaryFor,
  commentaryMargin,
  commentaryOverview,
  commentaryPart,
  commentarySummary,
  hold,
  letGo,
  materialFor,
  promptVersionFor,
  readByAnother,
  readerOf,
  removeIfUnread,
  SUMMARY_PART,
  stronger,
} from "./lib/sharedCommentary";
import { bookUnitAt, heldByAnother, withText } from "./lib/sharedText";
import { sha256Hex } from "./lib/tokens";

const RESUME_AFTER_LEASE_MS = 1_000;
const BORROW_AGAIN_MS = 3_000;
const RELEASE_BATCH = 16;
const PARTS_PER_OPENING = 20;

async function readerRank(ctx: Pick<QueryCtx, "db">, userId: string) {
  const [settings, { providers, chatgptModels }] = await Promise.all([
    settingsRow(ctx, userId),
    readerProviders(ctx, userId),
  ]);
  const chosen = settings?.annotationModel;
  if (panelChosen(chosen, providers)) return COUNCIL_RANK;
  const [first] = modelChain(chosen, "annotations", providers, chatgptModels);
  return first ? modelRank(first.id) : null;
}

interface Turn {
  userId: string;
  articleId: Id<"articles">;
  part: CommentaryPart;
  source: string;
  address: string | null;
  best: Commentary | null;
  own: Commentary | null;
  running: Commentary | null;
  redo: boolean;
  backgroundUpgrade?: boolean;
}

async function mayRewrite(
  ctx: Pick<QueryCtx, "db">,
  userId: string,
  best: Commentary,
) {
  return (
    userId === DEFAULT_USER_ID || !(await readByAnother(ctx, best._id, userId))
  );
}

function mayRun(
  part: CommentaryPart,
  turn: { best: Commentary | null; redo: boolean },
  rank: number | null,
  tried: CommentaryReader["tried"],
) {
  if (rank === null) return false;
  const { best, redo } = turn;
  if (!best) return true;
  if (redo && rank >= best.rank) return true;
  const offer = { rank, promptVersion: promptVersionFor(part) };
  const alreadyTried =
    tried !== undefined &&
    !stronger(offer, tried) &&
    (best.publishedAt ?? 0) <= tried.at;
  return stronger(offer, best) && !alreadyTried;
}

async function takeTurn(ctx: MutationCtx, turn: Turn) {
  const rank = await readerRank(ctx, turn.userId);
  const { userId, articleId, part, source, best, running } = turn;
  const reader = { userId, articleId, part, source };
  const old = await readerOf(ctx, articleId, part);
  const redo =
    turn.redo && best !== null && (await mayRewrite(ctx, userId, best));
  const run = mayRun(part, { best, redo }, rank, old?.tried);
  if (best && (!run || running)) {
    await hold(ctx, { ...reader, commentaryId: best._id, waiting: false });
    return { state: "ready" as const, commentaryId: best._id };
  }
  if (
    turn.backgroundUpgrade &&
    best &&
    !old?.placed &&
    !redo &&
    part.scope !== "summary" &&
    run
  ) {
    await hold(ctx, { ...reader, commentaryId: best._id, waiting: false });
    await ctx.scheduler.runAfter(0, internal.actions.sharedCommentary.improve, {
      userId,
      articleId,
      part,
    });
    return { state: "ready" as const, commentaryId: best._id };
  }
  if (running) {
    const holderId = await hold(ctx, {
      ...reader,
      commentaryId: running._id,
      waiting: true,
    });
    if (part.scope !== "summary")
      await ctx.scheduler.runAt(
        (running.runningUntil ?? Date.now()) + RESUME_AFTER_LEASE_MS,
        internal.sharedCommentary.resume,
        { holderId },
      );
    return { state: "waiting" as const, commentaryId: running._id };
  }
  const commentaryId =
    turn.own?._id ??
    (await ctx.db.insert("sharedCommentaries", {
      source,
      address: turn.address ?? undefined,
      run: 0,
      version: 0,
      rank: 0,
      promptVersion: 0,
    }));
  await hold(ctx, {
    ...reader,
    commentaryId: best?._id ?? commentaryId,
    waiting: false,
  });
  if (!run || rank === null)
    return { state: "no_provider" as const, commentaryId };
  const number = (turn.own?.run ?? 0) + 1;
  await ctx.db.patch("sharedCommentaries", commentaryId, {
    run: number,
    runningUntil: Date.now() + COMMENTARY_LEASE_MS,
  });
  return {
    state: "claimed" as const,
    commentaryId,
    run: number,
    rank,
    improves: best !== null,
  };
}

export const open = internalMutation({
  args: {
    userId: v.string(),
    articleId: v.id("articles"),
    part: commentaryPart,
    redo: v.boolean(),
    backgroundUpgrade: v.optional(v.boolean()),
  },
  handler: async (ctx, args) => {
    const article = await ownedArticle(ctx, args.articleId, args.userId);
    const found =
      article && (await libraryIsActive(ctx, args.userId))
        ? await materialFor(ctx, article, args.part)
        : null;
    if (!found) return { state: "unavailable" as const };
    const turn = await takeTurn(ctx, {
      ...args,
      source: found.source,
      address: found.address,
      ...(await commentariesFor(ctx, found)),
    });
    if (turn.state !== "claimed") return turn;
    return {
      ...turn,
      material: {
        shown: found.shown,
        truncated: found.truncated,
        background: found.background,
        words: found.words,
      },
    };
  },
});

const summarySource = (paragraphs: readonly string[]) =>
  sha256Hex(JSON.stringify(["summary", paragraphs]));

export const checkSummary = internalQuery({
  args: { commentaryId: v.id("sharedCommentaries") },
  handler: async (ctx, args) => {
    const row = await ctx.db.get("sharedCommentaries", args.commentaryId);
    return {
      ready: Boolean(row?.summary && row.version > 0),
      runningUntil: row?.runningUntil ?? null,
    };
  },
});

export const openSummary = internalMutation({
  args: {
    userId: v.string(),
    articleId: v.id("articles"),
    paragraphs: v.array(v.string()),
    redo: v.boolean(),
  },
  handler: async (ctx, args) => {
    const article = await ownedArticle(ctx, args.articleId, args.userId);
    if (!article || !(await libraryIsActive(ctx, args.userId)))
      return { state: "unavailable" as const };
    const source = await summarySource(args.paragraphs);
    const own = await commentaryFor(ctx, source);
    const turn = await takeTurn(ctx, {
      userId: args.userId,
      articleId: args.articleId,
      part: SUMMARY_PART,
      source,
      address: null,
      own,
      best: own && own.version > 0 ? own : null,
      running: own?.runningUntil && own.runningUntil > Date.now() ? own : null,
      redo: args.redo,
    });
    if (turn.state !== "ready") return turn;
    return { ...turn, summary: own?.summary, model: own?.model ?? "" };
  },
});

export async function redoIsPointless(
  ctx: Pick<QueryCtx, "db">,
  args: {
    userId: string;
    articleId: Id<"articles">;
    paragraphs: readonly string[];
  },
) {
  const holder = await readerOf(ctx, args.articleId, SUMMARY_PART);
  const own = await commentaryFor(ctx, await summarySource(args.paragraphs));
  if (
    !own?.version ||
    holder?.placed?.commentaryId !== own._id ||
    holder.placed.version !== own.version
  )
    return false;
  return !mayRun(
    SUMMARY_PART,
    { best: own, redo: await mayRewrite(ctx, args.userId, own) },
    await readerRank(ctx, args.userId),
    undefined,
  );
}

const answer = {
  userId: v.string(),
  articleId: v.id("articles"),
  part: commentaryPart,
  source: v.string(),
};

export const borrow = internalMutation({
  args: { ...answer, wanted: v.number() },
  handler: async (ctx, { wanted, ...args }) => {
    const article = await ownedArticle(ctx, args.articleId, args.userId);
    if (!article || !(await libraryIsActive(ctx, args.userId)))
      return { state: "none" as const };
    const row = await commentaryFor(ctx, args.source);
    const offer = {
      rank: wanted,
      promptVersion: promptVersionFor(args.part),
    };
    if (row?.version && !stronger(offer, row)) {
      await hold(ctx, { ...args, commentaryId: row._id, waiting: false });
      return {
        state: "ready" as const,
        unitSummary: row.unitSummary,
        overview: row.overview,
        model: row.model ?? "",
      };
    }
    const now = Date.now();
    if (row?.runningUntil && row.runningUntil > now)
      return {
        state: "wait" as const,
        ms: Math.min(row.runningUntil - now, BORROW_AGAIN_MS),
      };
    if (!wanted) return { state: "none" as const };
    const run = (row?.run ?? 0) + 1;
    const taken = { run, runningUntil: now + BOOK_SUMMARY_LEASE_MS };
    const commentaryId =
      row?._id ??
      (await ctx.db.insert("sharedCommentaries", {
        source: args.source,
        version: 0,
        rank: 0,
        promptVersion: 0,
        ...taken,
      }));
    if (row) await ctx.db.patch("sharedCommentaries", row._id, taken);
    await hold(ctx, { ...args, commentaryId, waiting: false });
    return { state: "write" as const, run };
  },
});

export const lend = internalMutation({
  args: {
    source: v.string(),
    part: commentaryPart,
    run: v.number(),
    written: v.optional(
      v.object({
        rank: v.number(),
        model: v.string(),
        unitSummary: v.optional(v.string()),
        overview: v.optional(commentaryOverview),
      }),
    ),
  },
  handler: async (ctx, { source, part, run, written }) => {
    const row = await commentaryFor(ctx, source);
    if (!row) return;
    const offer = written && {
      rank: written.rank,
      promptVersion: promptVersionFor(part),
    };
    await ctx.db.patch("sharedCommentaries", row._id, {
      ...(row.run === run ? { runningUntil: undefined } : {}),
      ...(offer && (row.version === 0 || stronger(offer, row))
        ? {
            ...written,
            ...offer,
            publishedAt: Date.now(),
            version: row.version + 1,
          }
        : {}),
    });
    await removeIfUnread(ctx, row._id);
  },
});

const claim = {
  userId: v.string(),
  articleId: v.id("articles"),
  part: commentaryPart,
  commentaryId: v.id("sharedCommentaries"),
  run: v.number(),
  wanted: v.number(),
};

async function claimed(
  ctx: MutationCtx,
  args: { commentaryId: Id<"sharedCommentaries">; run: number },
) {
  const row = await ctx.db.get("sharedCommentaries", args.commentaryId);
  return row?.run === args.run && row.runningUntil !== undefined ? row : null;
}

async function settleClaim(
  ctx: MutationCtx,
  args: {
    articleId: Id<"articles">;
    part: CommentaryPart;
    commentaryId: Id<"sharedCommentaries">;
    wanted: number;
    published: boolean;
  },
) {
  const holder = await readerOf(ctx, args.articleId, args.part);
  if (holder) {
    if (args.published)
      await hold(ctx, {
        userId: holder.userId,
        articleId: holder.articleId,
        part: holder.part,
        source: holder.source,
        commentaryId: args.commentaryId,
        waiting: false,
      });
    await ctx.db.patch("commentaryReaders", holder._id, {
      tried: {
        rank: args.wanted,
        promptVersion: promptVersionFor(args.part),
        at: Date.now(),
      },
    });
  }
  await removeIfUnread(ctx, args.commentaryId);
  const readers = await ctx.db
    .query("commentaryReaders")
    .withIndex("by_commentaryId_and_source", (q) =>
      q.eq("commentaryId", args.commentaryId),
    )
    .collect();
  return readers.filter(
    (reader) => reader._id !== holder?._id && reader.part.scope !== "summary",
  );
}

export const publish = internalMutation({
  args: {
    ...claim,
    redo: v.boolean(),
    rank: v.number(),
    model: v.string(),
    margin: v.optional(commentaryMargin),
    summary: v.optional(commentarySummary),
  },
  handler: async (ctx, args) => {
    const row = await claimed(ctx, args);
    if (!row) return false;
    const offer = {
      rank: args.rank,
      promptVersion: promptVersionFor(args.part),
    };
    const wins =
      row.version === 0 ||
      stronger(offer, row) ||
      (args.redo && !stronger(row, offer));
    await ctx.db.patch("sharedCommentaries", row._id, {
      runningUntil: undefined,
      ...(wins
        ? {
            ...offer,
            version: row.version + 1,
            publishedAt: Date.now(),
            model: args.model,
            margin: args.margin,
            summary: args.summary,
          }
        : {}),
    });
    for (const reader of await settleClaim(ctx, {
      ...args,
      published: wins,
    }))
      if (!reader.placed)
        await ctx.scheduler.runAfter(0, internal.sharedCommentary.deliver, {
          holderId: reader._id,
        });
    return wins;
  },
});

export const fail = internalMutation({
  args: claim,
  handler: async (ctx, args) => {
    const row = await claimed(ctx, args);
    if (!row) return;
    await ctx.db.patch("sharedCommentaries", row._id, {
      runningUntil: undefined,
    });
    for (const reader of await settleClaim(ctx, {
      ...args,
      published: false,
    }))
      if (reader.waiting)
        await ctx.scheduler.runAfter(0, internal.sharedCommentary.resume, {
          holderId: reader._id,
        });
  },
});

interface Located {
  type: Doc<"annotations">["type"];
  fallacyName?: string;
  anchorText: string;
  anchorStartOffset: number;
  anchorEndOffset: number;
  content: string;
  relevanceScore: number;
}

function locate(
  margin: CommentaryMargin,
  text: string,
  offset: number,
): Located[] {
  const found: Located[] = [];
  for (const { start, ...note } of margin.notes) {
    const at = text.startsWith(note.anchorText, start)
      ? start
      : text.indexOf(note.anchorText);
    if (at === -1) continue;
    const anchorStartOffset = offset + at;
    const anchorEndOffset = anchorStartOffset + note.anchorText.length;
    if (
      found.some(
        (other) =>
          anchorStartOffset < other.anchorEndOffset &&
          anchorEndOffset > other.anchorStartOffset,
      )
    )
      continue;
    found.push({ ...note, anchorStartOffset, anchorEndOffset });
  }
  return found;
}

const noteKey = (
  note: Pick<
    Located,
    "anchorStartOffset" | "anchorEndOffset" | "type" | "content"
  >,
) =>
  JSON.stringify([
    note.anchorStartOffset,
    note.anchorEndOffset,
    note.type,
    note.content,
  ]);

async function replaceNotes(
  ctx: MutationCtx,
  article: Doc<"articles">,
  part: CommentaryPart,
  commentary: Commentary,
  notes: Located[],
  text: string,
  keepEarlier: boolean,
) {
  const existing = await partRows(ctx, article._id, part);
  const unchanged = new Set(notes.map(noteKey));
  const answered = await answeredNotes(ctx, article._id);
  const sections = new Set<string>();
  if (part.scope === "article")
    for await (const reader of ctx.db
      .query("commentaryReaders")
      .withIndex("by_articleId_and_part", (q) =>
        q.eq("articleId", article._id).eq("part.scope", "section"),
      ))
      if (reader.placed) sections.add(reader.placed.commentaryId);
  const wholeMargin = part.scope !== "section";
  const firstCommentary =
    wholeMargin &&
    !keepEarlier &&
    !existing.some((row) => row.commentaryId !== undefined);
  const stays = (row: Doc<"annotations">) => {
    if (answered.has(row._id)) return true;
    if (row.commentaryId === commentary._id && unchanged.has(noteKey(row)))
      return true;
    if (!wholeMargin) return row.commentaryId !== commentary._id;
    if (
      text.slice(row.anchorStartOffset, row.anchorEndOffset) !== row.anchorText
    )
      return false;
    if (row.commentaryId !== undefined) return sections.has(row.commentaryId);
    return (
      !firstCommentary ||
      row.notePath !== undefined ||
      row.articleRefId !== undefined
    );
  };
  const kept: Doc<"annotations">[] = [];
  for (const row of existing)
    if (stays(row)) kept.push(row);
    else await ctx.db.delete("annotations", row._id);
  await insertNotes(ctx, {
    article,
    notes,
    kept,
    commentaryId: commentary._id,
    ...(part.scope === "unit" ? { unitIndex: part.index } : {}),
  });
  if (firstCommentary && part.scope === "article")
    await clearPasses(ctx, article);
}

async function markAnnotated(
  ctx: MutationCtx,
  article: Doc<"articles">,
  part: CommentaryPart,
) {
  if (part.scope === "article") {
    await ctx.db.patch("articles", article._id, {
      annotationVersion: CURRENT_ANNOTATION_VERSION,
    });
    await setAnnotationStatus(ctx, article._id, "annotated");
    return;
  }
  if (part.scope !== "unit") return;
  const unit = await bookUnitAt(ctx, article.userId, article._id, part.index);
  if (!unit) return;
  const annotated = {
    annotationStatus: "annotated" as const,
    skipReason: undefined,
  };
  await ctx.db.patch("bookUnits", unit._id, annotated);
  await syncUnitMetadata(ctx, { ...unit, ...annotated });
}

async function placeMargin(
  ctx: MutationCtx,
  article: Doc<"articles">,
  part: CommentaryPart,
  keepEarlier = false,
) {
  const found = await materialFor(ctx, article, part);
  if (!found) return null;
  const { best } = await commentariesFor(ctx, found);
  if (!best?.margin) return null;
  const { margin } = best;
  const before = await readerOf(ctx, article._id, part);
  const holderId = await hold(ctx, {
    userId: article.userId,
    articleId: article._id,
    part,
    commentaryId: best._id,
    source: found.source,
    waiting: false,
  });
  const current =
    before?.source === found.source &&
    before.placed?.commentaryId === best._id &&
    before.placed.version === best.version;
  if (!current) {
    await ctx.db.patch("commentaryReaders", holderId, {
      placed: { commentaryId: best._id, version: best.version },
    });
    await replaceNotes(
      ctx,
      article,
      part,
      best,
      locate(margin, found.text, found.offset),
      found.text,
      keepEarlier,
    );
    if (part.scope === "article" && margin.reflection)
      await replaceReflection(ctx, article, margin.reflection);
    if (
      (part.scope === "article" ||
        (part.scope === "unit" && part.index === 0)) &&
      margin.thesis &&
      margin.gist
    )
      await placeOverview(ctx, {
        userId: article.userId,
        articleId: article._id,
        thesis: margin.thesis,
        gist: margin.gist,
        model: best.model ?? "",
        commentaryId: best._id,
      });
  }
  await markAnnotated(ctx, article, part);
  return { tags: margin.tags, first: !before?.placed };
}

export const place = internalMutation({
  args: {
    userId: v.string(),
    articleId: v.id("articles"),
    part: commentaryPart,
    generation: v.optional(annotationGeneration),
  },
  handler: async (ctx, args) => {
    const article = await ownedArticle(ctx, args.articleId, args.userId);
    if (!article || !(await libraryIsActive(ctx, args.userId))) return null;
    if (args.part.scope !== "article") {
      if (args.part.scope === "section" && (await beingRewritten(ctx, article)))
        return null;
      return placeMargin(ctx, article, args.part);
    }
    if (!(await annotationPublicationAllowed(ctx, article, args.generation)))
      return null;
    const manual = await manualState(ctx, article._id);
    if (manual?.published) return null;
    const placed = await placeMargin(ctx, article, args.part);
    if (placed && manual)
      await ctx.db.patch("manualAnnotationState", manual._id, {
        published: true,
      });
    return placed;
  },
});

export const placedTags = internalQuery({
  args: {
    userId: v.string(),
    articleId: v.id("articles"),
    part: commentaryPart,
  },
  handler: async (ctx, args) => {
    const holder = await readerOf(ctx, args.articleId, args.part);
    if (holder?.userId !== args.userId || !holder.placed) return null;
    const row = await ctx.db.get(
      "sharedCommentaries",
      holder.placed.commentaryId,
    );
    return row?.margin?.tags ?? [];
  },
});

async function beingRewritten(ctx: MutationCtx, article: Doc<"articles">) {
  return manualLeaseActive(await manualState(ctx, article._id));
}

async function placeForHolder(
  ctx: MutationCtx,
  holder: Pick<CommentaryReader, "userId" | "articleId" | "part">,
  keepEarlier = false,
) {
  const article = await ownedArticle(ctx, holder.articleId, holder.userId);
  if (
    !article ||
    !(await annotationSourceActive(ctx, article)) ||
    (await beingRewritten(ctx, article))
  )
    return null;
  return placeMargin(ctx, article, holder.part, keepEarlier);
}

export const deliver = internalMutation({
  args: { holderId: v.id("commentaryReaders") },
  handler: async (ctx, args) => {
    const holder = await ctx.db.get("commentaryReaders", args.holderId);
    if (!holder || holder.placed) return;
    const placed = await placeForHolder(ctx, holder);
    if (!placed || holder.part.scope === "section") return;
    const expectedManualRun =
      (await manualState(ctx, holder.articleId))?.run ?? 0;
    await ctx.scheduler.runAfter(
      0,
      internal.actions.sharedCommentary.personalise,
      {
        userId: holder.userId,
        articleId: holder.articleId,
        part: holder.part,
        expectedManualRun,
      },
    );
  },
});

export const resume = internalMutation({
  args: { holderId: v.id("commentaryReaders") },
  handler: async (ctx, args) => {
    const holder = await ctx.db.get("commentaryReaders", args.holderId);
    if (!holder?.waiting || holder.placed) return;
    const commentary = await ctx.db.get(
      "sharedCommentaries",
      holder.commentaryId,
    );
    if (commentary?.runningUntil && commentary.runningUntil > Date.now()) {
      await ctx.scheduler.runAt(
        commentary.runningUntil + RESUME_AFTER_LEASE_MS,
        internal.sharedCommentary.resume,
        args,
      );
      return;
    }
    const manual = await manualState(ctx, holder.articleId);
    if (manual && manualLeaseActive(manual)) {
      await ctx.scheduler.runAt(
        manual.leaseUntil + RESUME_AFTER_LEASE_MS,
        internal.sharedCommentary.resume,
        args,
      );
      return;
    }
    await ctx.db.patch("commentaryReaders", holder._id, { waiting: false });
    const { articleId, part } = holder;
    if (part.scope === "article")
      await ctx.scheduler.runAfter(
        0,
        internal.actions.generateAnnotations.generateForArticle,
        { articleId },
      );
    else if (part.scope === "unit")
      await ctx.scheduler.runAfter(0, internal.actions.annotateUnit.generate, {
        articleId,
        unitIndex: part.index,
      });
    else if (part.scope === "section")
      await ctx.scheduler.runAfter(
        0,
        internal.actions.sharedCommentary.resumeSection,
        { userId: holder.userId, articleId, sectionIndex: part.index },
      );
  },
});

export const deferSectionResume = internalMutation({
  args: {
    userId: v.string(),
    articleId: v.id("articles"),
    sectionIndex: v.number(),
  },
  handler: async (ctx, args) => {
    const holder = await readerOf(ctx, args.articleId, {
      scope: "section",
      index: args.sectionIndex,
    });
    if (!holder || holder.userId !== args.userId || holder.placed) return;
    const manual = await manualState(ctx, args.articleId);
    if (!manual || !manualLeaseActive(manual)) return;
    await ctx.db.patch("commentaryReaders", holder._id, { waiting: true });
    await ctx.scheduler.runAt(
      manual.leaseUntil + RESUME_AFTER_LEASE_MS,
      internal.sharedCommentary.resume,
      { holderId: holder._id },
    );
  },
});

interface OpenedPart {
  part: CommentaryPart;
  holder: CommentaryReader | null;
}

async function partsBeingOpened(
  ctx: MutationCtx,
  article: Doc<"articles">,
): Promise<OpenedPart[]> {
  if (article.bookUnitCount === undefined) {
    const holders = await ctx.db
      .query("commentaryReaders")
      .withIndex("by_articleId_and_part", (q) => q.eq("articleId", article._id))
      .take(PARTS_PER_OPENING);
    const parts: OpenedPart[] = holders.map((holder) => ({
      part: holder.part,
      holder,
    }));
    if (!holders.some((holder) => holder.part.scope === "article"))
      parts.push({ part: ARTICLE_PART, holder: null });
    return parts;
  }
  const book = await ctx.db
    .query("books")
    .withIndex("by_userId_and_articleId", (q) =>
      q.eq("userId", article.userId).eq("articleId", article._id),
    )
    .unique();
  if (!book) return [];
  const part: CommentaryPart = {
    scope: "unit",
    index: Math.min(book.finishedThrough + 1, book.unitCount - 1),
  };
  return [{ part, holder: await readerOf(ctx, article._id, part) }];
}

async function earlierMargin(
  ctx: MutationCtx,
  article: Doc<"articles">,
  part: CommentaryPart,
) {
  if (part.scope === "article")
    return article.annotationStatus === "annotated"
      ? { shared: await heldByAnother(ctx, "articles", article) }
      : null;
  if (part.scope !== "unit") return null;
  const unit = await bookUnitAt(ctx, article.userId, article._id, part.index);
  return unit?.annotationStatus === "annotated"
    ? { shared: await heldByAnother(ctx, "bookUnits", unit) }
    : null;
}

async function earlierRank(ctx: MutationCtx, article: Doc<"articles">) {
  if (article.bookUnitCount !== undefined) return 0;
  const row = await ctx.db
    .query("summaries")
    .withIndex("by_article", (q) => q.eq("articleId", article._id))
    .first();
  return row && row.commentaryId === undefined ? modelRank(row.model) : 0;
}

async function joinEarlierMargin(
  ctx: MutationCtx,
  article: Doc<"articles">,
  { part, holder }: OpenedPart,
  rank: number | null,
) {
  if (holder?.waiting) return;
  const earlier = await earlierMargin(ctx, article, part);
  const found = earlier && (await materialFor(ctx, article, part));
  if (!found) return;
  const target = { userId: article.userId, articleId: article._id, part };
  const { own, best, running, all } = await commentariesFor(ctx, found);
  const written = await earlierRank(ctx, article);
  if (best?.margin && best.rank >= written) {
    if (await placeForHolder(ctx, target))
      await ctx.scheduler.runAfter(
        0,
        internal.actions.sharedCommentary.personalise,
        target,
      );
    return;
  }
  if (running) return;
  if (found.address && holder?.source !== found.source)
    await hold(ctx, {
      ...target,
      source: found.source,
      waiting: false,
      commentaryId:
        own?._id ??
        (await ctx.db.insert("sharedCommentaries", {
          source: found.source,
          address: found.address,
          run: 0,
          version: 0,
          rank: 0,
          promptVersion: 0,
        })),
    });
  if (rank === null || rank < written) return;
  let met = earlier.shared;
  for (const row of all)
    met ||= await readByAnother(ctx, row._id, article.userId);
  if (!best && !met) return;
  const offer = { rank, promptVersion: promptVersionFor(part) };
  if (holder?.tried && !stronger(offer, holder.tried)) return;
  await ctx.scheduler.runAfter(
    0,
    internal.actions.sharedCommentary.improve,
    target,
  );
}

const more = {
  userId: v.string(),
  articleId: v.id("articles"),
  part: commentaryPart,
};

type MarginPart = { scope: "article" | "section" | "unit"; index: number };

async function partAt(
  ctx: MutationCtx,
  article: Doc<"articles">,
  part: MarginPart,
  progress: number | undefined,
): Promise<MarginPart> {
  if (part.scope !== "article" || progress === undefined) return part;
  const { content } = await withText(ctx, article);
  const index = content ? sectionPastImportAt(content, progress) : null;
  return index === null ? part : { scope: "section", index };
}

async function placeKeepingEarlier(
  ctx: MutationCtx,
  target: { userId: string; articleId: Id<"articles">; part: CommentaryPart },
) {
  const before = await partRows(ctx, target.articleId, target.part);
  await placeForHolder(ctx, target, true);
  const after = await partRows(ctx, target.articleId, target.part);
  return Math.max(0, after.length - before.length);
}

export const openMore = internalMutation({
  args: { ...more, progress: v.optional(v.number()) },
  handler: async (ctx, args) => {
    const { scope, index } = args.part;
    if (scope !== "article" && scope !== "unit")
      return { state: "unavailable" as const };
    const asked = { scope, index };
    const article = await ownedArticle(ctx, args.articleId, args.userId);
    const part = article
      ? await partAt(ctx, article, asked, args.progress)
      : asked;
    const found =
      article &&
      (await annotationSourceActive(ctx, article)) &&
      (part.scope === "section"
        ? article.annotationStatus === "annotated"
        : await earlierMargin(ctx, article, part))
        ? await materialFor(ctx, article, part)
        : null;
    if (!article || !found) return { state: "unavailable" as const };
    const { best, running } = await commentariesFor(ctx, found);
    if (running || (await beingRewritten(ctx, article)))
      return { state: "busy" as const };
    const rank = await readerRank(ctx, args.userId);
    if (rank === null) return { state: "no_provider" as const };
    if (!best?.margin) return { state: "first" as const, part };
    if (rank < best.rank) {
      const existing = await partRows(ctx, article._id, part);
      const add = moreNotesBudget(found.words, existing.length);
      if (!add) return { state: "full" as const };
      return {
        state: "private" as const,
        part,
        add,
        said: existing.map(({ type, anchorText, content }) => ({
          type,
          anchorText,
          content,
        })),
        material: {
          shown: found.shown,
          truncated: found.truncated,
          background: found.background,
          words: found.words,
        },
      };
    }
    const add = moreNotesBudget(found.words, best.margin.notes.length);
    if (!add) return { state: "full" as const };
    const run = best.run + 1;
    await ctx.db.patch("sharedCommentaries", best._id, {
      run,
      runningUntil: Date.now() + COMMENTARY_LEASE_MS,
    });
    return {
      state: "claimed" as const,
      part,
      commentaryId: best._id,
      run,
      add,
      said: best.margin.notes.map(({ type, anchorText, content }) => ({
        type,
        anchorText,
        content,
      })),
      material: {
        shown: found.shown,
        truncated: found.truncated,
        background: found.background,
        words: found.words,
      },
    };
  },
});

export const publishMore = internalMutation({
  args: {
    ...more,
    commentaryId: v.id("sharedCommentaries"),
    run: v.number(),
    rank: v.number(),
    notes: commentaryMargin.fields.notes,
  },
  handler: async (ctx, args) => {
    const row = await claimed(ctx, args);
    if (!row?.margin) return { state: "busy" as const };
    const article = await ownedArticle(ctx, args.articleId, args.userId);
    const found = article && (await materialFor(ctx, article, args.part));
    const weaker = args.rank < row.rank;
    const taken = found ? locate(row.margin, found.text, 0) : [];
    const added =
      found && !weaker
        ? args.notes
            .filter(
              (note) =>
                !taken.some(
                  (other) =>
                    note.start < other.anchorEndOffset &&
                    note.start + note.anchorText.length >
                      other.anchorStartOffset,
                ),
            )
            .slice(0, moreNotesBudget(found.words, row.margin.notes.length))
        : [];
    await ctx.db.patch("sharedCommentaries", row._id, {
      runningUntil: undefined,
      ...(added.length
        ? {
            version: row.version + 1,
            margin: { ...row.margin, notes: [...row.margin.notes, ...added] },
          }
        : {}),
    });
    if (weaker) {
      if (!article || !found || (await beingRewritten(ctx, article)))
        return { state: "added" as const, added: 0 };
      const existing = await partRows(ctx, article._id, args.part);
      const limit = moreNotesBudget(found.words, existing.length);
      if (!limit) return { state: "added" as const, added: 0 };
      const located = locate(
        { notes: args.notes, tags: [] },
        found.text,
        found.offset,
      ).slice(0, limit);
      const inserted = await insertNotes(ctx, {
        article,
        notes: located,
        kept: existing,
        ...(args.part.scope === "unit" ? { unitIndex: args.part.index } : {}),
        dedupeBatch: true,
      });
      return { state: "added" as const, added: inserted };
    }
    return {
      state: "added" as const,
      added: await placeKeepingEarlier(ctx, args),
    };
  },
});

export const placePrivateMore = internalMutation({
  args: {
    ...more,
    notes: commentaryMargin.fields.notes,
  },
  handler: async (ctx, args) => {
    const article = await ownedArticle(ctx, args.articleId, args.userId);
    if (
      !article ||
      !(await annotationSourceActive(ctx, article)) ||
      (await beingRewritten(ctx, article))
    )
      return 0;
    const found = await materialFor(ctx, article, args.part);
    if (!found) return 0;
    const existing = await partRows(ctx, article._id, args.part);
    const limit = moreNotesBudget(found.words, existing.length);
    if (!limit) return 0;
    const located = locate(
      { notes: args.notes, tags: [] },
      found.text,
      found.offset,
    ).slice(0, limit);
    return insertNotes(ctx, {
      article,
      notes: located,
      kept: existing,
      ...(args.part.scope === "unit" ? { unitIndex: args.part.index } : {}),
      dedupeBatch: true,
    });
  },
});

export const endMore = internalMutation({
  args: { commentaryId: v.id("sharedCommentaries"), run: v.number() },
  handler: async (ctx, args) => {
    if (await claimed(ctx, args))
      await ctx.db.patch("sharedCommentaries", args.commentaryId, {
        runningUntil: undefined,
      });
  },
});

export const placeMore = internalMutation({
  args: more,
  handler: async (ctx, args) => placeKeepingEarlier(ctx, args),
});

async function refreshSummary(ctx: MutationCtx, holder: CommentaryReader) {
  const commentary = await ctx.db.get(
    "sharedCommentaries",
    holder.commentaryId,
  );
  if (!commentary?.summary) return;
  if (holder.placed?.commentaryId !== commentary._id) return;
  if (holder.placed.version >= commentary.version) return;
  const row = await ctx.db
    .query("summaries")
    .withIndex("by_article", (q) => q.eq("articleId", holder.articleId))
    .first();
  if (row?.commentaryId !== commentary._id) return;
  await ctx.db.patch("summaries", row._id, {
    ...commentary.summary,
    model: commentary.model ?? row.model,
  });
  await ctx.db.patch("commentaryReaders", holder._id, {
    placed: { commentaryId: commentary._id, version: commentary.version },
  });
}

export const opened = internalMutation({
  args: { userId: v.string(), articleId: v.id("articles") },
  handler: async (ctx, args) => {
    const article = await ownedArticle(ctx, args.articleId, args.userId);
    if (!article || !(await annotationSourceActive(ctx, article))) return;
    const rank = await readerRank(ctx, args.userId);
    for (const opened of await partsBeingOpened(ctx, article)) {
      const { holder } = opened;
      if (holder?.part.scope === "summary") {
        await refreshSummary(ctx, holder);
        continue;
      }
      if (!holder?.placed) {
        await joinEarlierMargin(ctx, article, opened, rank);
        continue;
      }
      const found = await materialFor(ctx, article, holder.part);
      if (found?.source !== holder.source) continue;
      const { best, running } = await commentariesFor(ctx, found);
      if (!best) continue;
      if (
        holder.placed.commentaryId !== best._id ||
        holder.placed.version < best.version
      )
        await placeForHolder(ctx, holder);
      if (
        !running &&
        mayRun(holder.part, { best, redo: false }, rank, holder.tried)
      )
        await ctx.scheduler.runAfter(
          0,
          internal.actions.sharedCommentary.improve,
          {
            ...args,
            part: holder.part,
          },
        );
    }
  },
});

export const getSharedEmbeddings = internalQuery({
  args: { keys: v.array(v.string()), model: v.string() },
  handler: async (ctx, args) => {
    const keys = args.keys.slice(0, 64);
    return Promise.all(
      keys.map(async (key) => {
        const row = await ctx.db
          .query("sharedEmbeddings")
          .withIndex("by_key_and_model", (q) =>
            q.eq("key", key).eq("model", args.model),
          )
          .first();
        return row ? row.embedding : null;
      }),
    );
  },
});

export const putSharedEmbeddings = internalMutation({
  args: {
    model: v.string(),
    entries: v.array(
      v.object({
        key: v.string(),
        embedding: v.array(v.float64()),
      }),
    ),
  },
  handler: async (ctx, args) => {
    const now = Date.now();
    for (const entry of args.entries.slice(0, 64)) {
      if (!validSharedEmbedding(entry.embedding)) continue;
      const existing = await ctx.db
        .query("sharedEmbeddings")
        .withIndex("by_key_and_model", (q) =>
          q.eq("key", entry.key).eq("model", args.model),
        )
        .first();
      if (!existing)
        await ctx.db.insert("sharedEmbeddings", {
          key: entry.key,
          model: args.model,
          embedding: entry.embedding,
          createdAt: now,
        });
    }
  },
});

export const getSharedNarration = internalQuery({
  args: { key: v.string(), version: v.string() },
  handler: async (ctx, args) => {
    const row = await ctx.db
      .query("sharedNarrations")
      .withIndex("by_key_and_version", (q) =>
        q.eq("key", args.key).eq("version", args.version),
      )
      .first();
    return row ? row.text : null;
  },
});

export const putSharedNarration = internalMutation({
  args: { key: v.string(), version: v.string(), text: v.string() },
  handler: async (ctx, args) => {
    const existing = await ctx.db
      .query("sharedNarrations")
      .withIndex("by_key_and_version", (q) =>
        q.eq("key", args.key).eq("version", args.version),
      )
      .first();
    if (!existing)
      await ctx.db.insert("sharedNarrations", {
        key: args.key,
        version: args.version,
        text: args.text,
        createdAt: Date.now(),
      });
  },
});

export const release = internalMutation({
  args: { articleId: v.id("articles") },
  handler: async (ctx, args) => {
    const rows = await ctx.db
      .query("commentaryReaders")
      .withIndex("by_articleId_and_part", (q) =>
        q.eq("articleId", args.articleId),
      )
      .take(RELEASE_BATCH);
    for (const row of rows) await letGo(ctx, row);
    if (rows.length === RELEASE_BATCH)
      await ctx.scheduler.runAfter(0, internal.sharedCommentary.release, args);
  },
});
