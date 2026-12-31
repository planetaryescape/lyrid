import { ConvexError, v } from "convex/values";
import { decodeHTML } from "entities";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { ownedArticleCard } from "./access";
import { markDismissedForReader, markViewedForReader } from "./annotations";
import {
  archiveForReader,
  restoreForReader,
  startAnnotation,
  startsOnOpen,
} from "./articles";
import * as threads from "./companionThreads";
import { articleHtml, paragraphHashes } from "./externalApi";
import {
  internalMutation,
  internalQuery,
  type MutationCtx,
  type QueryCtx,
} from "./functions";
import * as highlights from "./highlights";
import { plainNoteHtml } from "./lib/appleBooksImport";
import { SUMMARY_LEASE_MS, summaryState } from "./lib/fullSummaries";
import {
  MANUAL_ANNOTATION_LEASE_MS,
  manualInputUsed,
  manualLeaseActive,
  manualState,
} from "./lib/manualAnnotations";
import { colorFitsKind } from "./lib/markColours";
import {
  anchorQuoteInHtml,
  anchorQuoteInParagraphs,
  extractParagraphs,
  normalizeQuoteText,
} from "./lib/paragraphAnchor";
import { readerProviders } from "./lib/readerAI";
import { changeSchema } from "./lib/readingApi";
import { withText } from "./lib/sharedText";
import { siteUrl } from "./lib/tokens";
import { READER_LIMITS, refundReaderLimit, spendReaderLimit } from "./limits";
import { recordForReader, wordKeyOf } from "./lookups";
import { requestForReader } from "./manualAnnotations";
import { isReannotateClaimed } from "./reannotateBackfill";
import { claimFullForReader } from "./summaries";
import * as notes from "./userNotes";

const target = { userId: v.string(), articleId: v.string() };
const conflict = {
  status: 409,
  body: {
    code: "conflict",
    error: "This note key belongs to a different note.",
  },
} as const;
const missing = {
  status: 404,
  body: { code: "not_found", error: "This item is not in your library." },
} as const;
const unsupported = {
  status: 422,
  body: {
    code: "not_supported",
    error:
      "Reading tools need a saved article with text. They do not support books or Bible passages.",
  },
} as const;
const ready = { status: 200, body: { status: "ready" } } as const;
const writing = { status: 202, body: { status: "writing" } } as const;
const ok = { status: 200, body: { ok: true } } as const;
const deleted = { status: 200, body: { deleted: true } } as const;
const invalid = (error: string) => ({
  status: 400,
  body: { code: "invalid_request", error },
});
const noService = {
  status: 409,
  body: {
    code: "no_service",
    error: "Connect a service in your Lyrid account to use this feature.",
  },
} as const;

type Article = Doc<"articles">;
type Db = Pick<QueryCtx, "db">;

async function loadArticle(
  ctx: Db,
  { articleId, userId }: { articleId: string; userId: string },
) {
  const id = ctx.db.normalizeId("articles", articleId);
  const row = id ? await ctx.db.get("articles", id) : null;
  if (row?.userId !== userId) return missing;
  if (
    row.bookUnitCount !== undefined ||
    row.bible ||
    row.extractionStatus !== "extracted"
  )
    return unsupported;
  const article = await withText(ctx, row);
  if (!article.content?.trim() && !article.contentHtml?.trim())
    return unsupported;
  return { article };
}

function readUrl(id: string) {
  return `${siteUrl()}/read/${id}`;
}

async function connection(ctx: Db, note: Doc<"annotations">) {
  if (note.articleRefId) {
    const source = await ownedArticleCard(ctx, note.articleRefId, note.userId);
    return source
      ? {
          title: source.title,
          readUrl: readUrl(source._id),
          excerpt: note.noteExcerpt ?? null,
        }
      : null;
  }
  const title = note.notePath?.split("/").pop()?.replace(/\.md$/i, "");
  return title
    ? { title, excerpt: note.noteExcerpt ?? null, readUrl: null }
    : null;
}

function answerTurns(turns: Doc<"companionThreads">["turns"]) {
  return turns.flatMap(({ role, content }) => {
    const chunks = [];
    let start = 0;
    while (content.length - start > 12_000) {
      let end = start + 12_000;
      if (/[\uD800-\uDBFF]/.test(content[end - 1])) end--;
      chunks.push({ role, content: content.slice(start, end) });
      start = end;
    }
    chunks.push({ role, content: content.slice(start) });
    return chunks;
  });
}

function joinTurns(turns: Doc<"companionThreads">["turns"]) {
  const joined: typeof turns = [];
  for (const { role, content } of turns) {
    const last = joined.at(-1);
    if (role === "assistant" && last?.role === role) last.content += content;
    else joined.push({ role, content });
  }
  return joined;
}

function presentation(article: Article) {
  const paragraphs = extractParagraphs(articleHtml(article));
  const hash = paragraphHashes(paragraphs);
  const content = article.content ?? "";
  const joined = paragraphs.join(" ");
  const letters = joined.replace(/\s+/g, "");
  const encoded =
    article.contentHtml !== undefined &&
    content.replace(/\s+/g, "") !== letters;
  const decode = (text: string) => (encoded ? decodeHTML(text) : text);
  const aligned = decode(content).replace(/\s+/g, "") === letters;
  const positions = aligned
    ? Array.from(joined.matchAll(/\S/g), ({ index }) => index)
    : [];
  const starts: number[] = [];
  let start = 0;
  for (const p of paragraphs) {
    starts.push(start);
    start += p.length + 1;
  }

  function place(text: string, offset?: number) {
    const quote = normalizeQuoteText(decode(text));
    if (offset === undefined)
      return anchorQuoteInParagraphs(paragraphs, quote, {
        requireUnique: true,
      });
    if (aligned && quote) {
      const wanted = quote.replace(/\s+/g, "");
      const end = decode(content.slice(0, offset + text.length)).replace(
        /\s+/g,
        "",
      ).length;
      const first = end - wanted.length;
      if (letters.startsWith(wanted, first)) {
        const at = positions[first];
        const words = joined.slice(at, positions[end - 1] + 1);
        const paragraphIndex = starts.findLastIndex((pos) => pos <= at);
        const p = paragraphs[paragraphIndex];
        const local = at - starts[paragraphIndex];
        let occurrence = 0;
        for (
          let i = p.indexOf(words);
          i >= 0 && i < local;
          i = p.indexOf(words, i + 1)
        )
          occurrence++;
        return {
          text: words,
          paragraphIndex,
          occurrence: local + words.length <= p.length ? occurrence : undefined,
        };
      }
    }
    return anchorQuoteInParagraphs(paragraphs, quote, {
      prefix: decode(content.slice(Math.max(0, offset - 400), offset)),
      suffix: decode(
        content.slice(offset + text.length, offset + text.length + 400),
      ),
      requireUnique: true,
      minContext: 12,
    });
  }
  async function anchor(
    text: string,
    {
      paragraphIndex,
      occurrence,
      selectedStartOffset: start,
      selectedEndOffset: end,
    }: Pick<
      Doc<"userNotes">,
      | "paragraphIndex"
      | "occurrence"
      | "selectedStartOffset"
      | "selectedEndOffset"
    >,
  ) {
    const verified =
      start !== undefined &&
      end !== undefined &&
      start >= 0 &&
      end === start + text.length &&
      content.slice(start, end) === text;
    const placed =
      paragraphIndex === undefined
        ? place(text, verified ? start : undefined)
        : null;
    const index = paragraphIndex ?? placed?.paragraphIndex;
    return {
      text: placed?.text ?? text,
      paragraphIndex: index ?? null,
      occurrence: occurrence ?? placed?.occurrence ?? null,
      paragraphHash: (await hash(index)) ?? null,
    };
  }
  return {
    paragraphs,
    marginAnchor: (row: Doc<"annotations">) =>
      anchor(row.anchorText, {
        selectedStartOffset: row.anchorStartOffset,
        selectedEndOffset: row.anchorEndOffset,
      }),
    async mark(row: Doc<"highlights">) {
      return {
        id: row._id,
        kind: row.kind,
        color: row.color ?? (row.kind === "highlight" ? "yellow" : "cobalt"),
        anchor: await anchor(row.text, row),
        createdAt: row.createdAt,
      };
    },
    async note(row: Doc<"userNotes">) {
      return {
        id: row._id,
        body: row.contentPlain,
        formatted: formatted(row),
        anchor: row.selectedText ? await anchor(row.selectedText, row) : null,
        markId: row.highlightId ?? null,
        marginNoteId: row.annotationId ?? null,
        prompt: row.prompt ?? null,
        createdAt: row.createdAt,
        updatedAt: row.updatedAt,
      };
    },
    async answer(row: Doc<"companionThreads">) {
      return {
        id: row._id,
        answerId: row.answerId ?? null,
        mode: row.mode,
        question: row.question ?? null,
        anchor:
          row.selection && !row.summaryDefinition
            ? await anchor(row.selection, row)
            : null,
        marginNoteId: row.annotation?.id ?? null,
        turns: answerTurns([
          ...(row.question
            ? [{ role: "user" as const, content: row.question }]
            : []),
          ...row.turns,
        ]),
        keptAt: row.keptAt ?? row.createdAt,
      };
    },
  };
}

function formatted(row: Doc<"userNotes">) {
  return row.content !== plainNoteHtml(row.contentPlain);
}

function writingStatus(live: boolean, failed: boolean, available: boolean) {
  if (live) return "writing";
  if (failed) return "failed";
  return available ? "ready" : "none";
}

async function summaryFor(ctx: Db, article: Article) {
  const [row, claim] = await Promise.all([
    ctx.db
      .query("summaries")
      .withIndex("by_article", (q) => q.eq("articleId", article._id))
      .first(),
    summaryState(ctx, article._id),
  ]);
  const summary = row?.userId === article.userId ? row : null;
  const status = writingStatus(
    claim?.status === "running" && claim.leaseUntil > Date.now(),
    claim?.status === "failed" &&
      (!summary ||
        summary._id === claim.replacesSummaryId ||
        summary.createdAt < claim.leaseUntil - SUMMARY_LEASE_MS),
    !!summary,
  );
  return {
    status,
    thesis: summary?.thesis ?? null,
    gist: summary?.gist ?? null,
    flow: summary?.flow ?? null,
    ideas: summary?.ideas ?? [],
    links: summary?.links ?? [],
  };
}

const PERSONAL_NOTES_MS = 3 * 60_000;

async function marginFor(ctx: Db, article: Article) {
  const [state, rows] = await Promise.all([
    manualState(ctx, article._id),
    ctx.db
      .query("annotations")
      .withIndex("by_articleId_and_wasDismissed", (q) =>
        q.eq("articleId", article._id).eq("wasDismissed", false),
      )
      .order("desc")
      .take(200),
  ]);
  const own = rows.filter((row) => row.userId === article.userId);
  const available =
    own.length > 0 ||
    !!state?.published ||
    state?.status === "complete" ||
    article.annotationStatus === "annotated";
  const failed =
    state?.status === "failed"
      ? !own.some(
          (row) =>
            row.createdAt > state.leaseUntil - MANUAL_ANNOTATION_LEASE_MS,
        )
      : !available && article.annotationStatus === "failed";
  const status = writingStatus(
    manualLeaseActive(state) ||
      isReannotateClaimed(article) ||
      (article.annotationStatus === "pending" &&
        !(await manualInputUsed(ctx, article))),
    failed,
    available,
  );
  const settling =
    status === "ready" &&
    article.marginaliaFingerprint === undefined &&
    own.some(
      (row) =>
        row.commentaryId && row.createdAt > Date.now() - PERSONAL_NOTES_MS,
    );
  return { status, settling, rows: own };
}

export const read = internalQuery({
  args: target,
  handler: async (ctx, args) => {
    const loaded = await loadArticle(ctx, args);
    if (!("article" in loaded)) return loaded;
    const { article } = loaded;
    const { userId, _id: articleId } = article;
    const view = presentation(article);
    const [summary, margin, marks, userNotes, kept, services] =
      await Promise.all([
        summaryFor(ctx, article),
        marginFor(ctx, article),
        ctx.db
          .query("highlights")
          .withIndex("by_userId_and_articleId", (q) =>
            q.eq("userId", userId).eq("articleId", articleId),
          )
          .order("desc")
          .take(500),
        ctx.db
          .query("userNotes")
          .withIndex("by_article", (q) => q.eq("articleId", articleId))
          .order("desc")
          .take(200),
        ctx.db
          .query("companionThreads")
          .withIndex("by_userId_and_articleId_and_keptAt", (q) =>
            q.eq("userId", userId).eq("articleId", articleId).gt("keptAt", 0),
          )
          .order("desc")
          .take(200),
        readerProviders(ctx, userId),
      ]);
    return {
      status: 200,
      body: {
        articleId,
        title: article.title,
        readUrl: readUrl(articleId),
        minutes: article.estimatedReadMinutes ?? null,
        finished: article.finishedAt !== undefined,
        answers: {
          available: services.providers.length > 0,
          settingsUrl: `${siteUrl()}/account/services#ai-providers`,
        },
        paragraphs: view.paragraphs.map((p) =>
          p.slice(0, 160).replace(/[\uD800-\uDBFF]$/, ""),
        ),
        summary,
        margin: {
          status: margin.status,
          settling: services.providers.length > 0 && margin.settling,
          notes: await Promise.all(
            margin.rows.map(async (row) => ({
              id: row._id,
              kind: row.type,
              fallacyName: row.fallacyName ?? null,
              content: row.content,
              source: await connection(ctx, row),
              anchor: await view.marginAnchor(row),
              viewed: row.wasViewed,
            })),
          ),
        },
        marks: await Promise.all(
          (await highlights.presentLegacyColors(ctx, userId, marks)).map(
            view.mark,
          ),
        ),
        notes: await Promise.all(
          userNotes.filter((row) => row.userId === userId).map(view.note),
        ),
        kept: await Promise.all(kept.map(view.answer)),
      },
    };
  },
});

function locate(
  article: Article,
  passage?: { text: string; prefix?: string; suffix?: string },
) {
  if (!passage) return null;
  return anchorQuoteInHtml(articleHtml(article), passage.text, {
    prefix: passage.prefix,
    suffix: passage.suffix,
    requireUnique: true,
  });
}

export const context = internalQuery({
  args: {
    ...target,
    passage: v.optional(
      v.object({
        text: v.string(),
        prefix: v.optional(v.string()),
        suffix: v.optional(v.string()),
      }),
    ),
  },
  handler: async (ctx, args) => {
    const loaded = await loadArticle(ctx, args);
    if (!("article" in loaded)) return loaded;
    const { article } = loaded;
    const placed = locate(article, args.passage);
    return {
      title: article.title,
      paragraphs: extractParagraphs(articleHtml(article)),
      articleId: article._id,
      selection: placed?.text ?? args.passage?.text ?? "",
      paragraphIndex: placed?.paragraphIndex ?? null,
      occurrence: placed?.occurrence,
    };
  },
});

async function articleItem<
  T extends "annotations" | "userNotes" | "highlights" | "companionThreads",
>(ctx: Db, article: Article, table: T, id: string): Promise<Doc<T> | null> {
  const key = ctx.db.normalizeId(table, id);
  const row = key ? await ctx.db.get(table, key) : null;
  return row?.userId === article.userId && row.articleId === article._id
    ? row
    : null;
}

async function generate(ctx: MutationCtx, article: Article, summary: boolean) {
  const { userId, _id: articleId } = article;
  const current = summary
    ? await summaryFor(ctx, article)
    : await marginFor(ctx, article);
  if (current.status === "writing") return writing;
  if (
    current.status === "ready" &&
    (!("ideas" in current) || current.ideas.length)
  )
    return ready;
  if (!(await readerProviders(ctx, userId)).providers.length) return noService;
  const paragraphs = summary ? extractParagraphs(articleHtml(article)) : [];
  if (summary && (!paragraphs.length || paragraphs.length > 4000))
    return unsupported;
  if (!(await spendReaderLimit(ctx, userId, "ai")))
    return {
      status: 429,
      body: { code: "rate_limited", error: READER_LIMITS.ai.message },
    };
  if (!summary) {
    if (await startsOnOpen(ctx, article)) {
      await startAnnotation(ctx, article);
      return writing;
    }
    const result = await requestForReader(ctx, { userId, articleId });
    return result === "unchanged" ? ready : writing;
  }
  const claim = await claimFullForReader(ctx, {
    userId,
    articleId,
    title: article.title,
    paragraphs,
  });
  if (claim.kind === "best" || claim.kind === "complete") return ready;
  if (claim.kind === "claimed") {
    await ctx.scheduler.runAfter(
      0,
      internal.actions.summarize.generateForPage,
      { userId, articleId, paragraphs, run: claim.run, redo: claim.redo },
    );
  }
  return writing;
}

export const change = internalMutation({
  args: {
    ...target,
    operation: v.string(),
    itemId: v.optional(v.string()),
    body: v.string(),
  },
  handler: async (ctx, args) => {
    const loaded = await loadArticle(ctx, args);
    if (!("article" in loaded)) return loaded;
    const { article } = loaded;
    const { userId, _id: articleId } = article;
    let body: unknown;
    try {
      body = args.body ? JSON.parse(args.body) : undefined;
    } catch {
      return invalid("Send a valid JSON request.");
    }
    const parsed = changeSchema.safeParse({
      operation: args.operation,
      itemId: args.itemId,
      body,
    });
    if (!parsed.success)
      return invalid("Check the fields and lengths in your request.");
    const input = parsed.data;
    switch (input.operation) {
      case "PATCH reading": {
        const { finished } = input.body;
        if (finished) await archiveForReader(ctx, userId, { articleId });
        else await restoreForReader(ctx, userId, { articleId });
        return { status: 200, body: { finished } };
      }
      case "POST summary":
      case "POST margin": {
        if (
          input.operation === "POST margin" &&
          input.body?.ifDeferred &&
          !(await startsOnOpen(ctx, article))
        ) {
          const { status } = await marginFor(ctx, article);
          return { status: 200, body: { status } };
        }
        try {
          return await generate(
            ctx,
            article,
            input.operation === "POST summary",
          );
        } catch (error) {
          if (
            error instanceof ConvexError ||
            (error instanceof Error &&
              error.message === "Summary attempt limit reached for this input")
          ) {
            await refundReaderLimit(ctx, userId, "ai", Date.now());
            return {
              status: 409,
              body: {
                code: "unavailable",
                error:
                  "Lyrid could not start this request. Open the article in Lyrid to check your settings.",
              },
            };
          }
          throw error;
        }
      }
      case "PATCH margin": {
        const row = await articleItem(
          ctx,
          article,
          "annotations",
          input.itemId,
        );
        if (!row) return missing;
        const ref = { annotationId: row._id };
        if ("viewed" in input.body) await markViewedForReader(ctx, userId, ref);
        else
          await markDismissedForReader(ctx, userId, ref, input.body.dismissed);
        return ok;
      }
      case "POST reading-notes": {
        const { clientKey, note, marginNoteId } = input.body;
        const margin = marginNoteId
          ? await articleItem(ctx, article, "annotations", marginNoteId)
          : null;
        if (marginNoteId && !margin) return missing;
        const noteId = await notes
          .createForReader(ctx, userId, {
            articleId,
            clientKey,
            content: plainNoteHtml(note),
            contentPlain: note,
            annotationId: margin?._id,
            prompt: margin?.content,
            selectedText: margin?.anchorText ?? "",
            selectedStartOffset: margin?.anchorStartOffset,
            selectedEndOffset: margin?.anchorEndOffset,
          })
          .catch((error: unknown) => {
            if (error instanceof notes.NoteKeyConflict) return null;
            throw error;
          });
        if (!noteId) return conflict;
        const row = await ctx.db.get("userNotes", noteId);
        if (
          !row ||
          row.annotationId !== margin?._id ||
          row.highlightId ||
          (!margin && row.selectedText)
        )
          return conflict;
        return { status: 201, body: await presentation(article).note(row) };
      }
      case "PATCH reading-notes":
      case "DELETE reading-notes": {
        const row = await articleItem(ctx, article, "userNotes", input.itemId);
        if (!row) return missing;
        const noteId = row._id;
        if (input.operation === "DELETE reading-notes") {
          await notes.removeForReader(ctx, userId, { noteId });
          return deleted;
        }
        if (formatted(row))
          return {
            status: 409,
            body: {
              code: "formatted_note",
              error: "Edit this note in Lyrid to keep its formatting.",
            },
          };
        const { note } = input.body;
        await notes.updateForReader(ctx, userId, {
          noteId,
          content: plainNoteHtml(note),
          contentPlain: note,
        });
        const updated = await ctx.db.get(noteId);
        return updated
          ? { status: 200, body: await presentation(article).note(updated) }
          : missing;
      }
      case "PATCH reading-marks":
      case "DELETE reading-marks": {
        const row = await articleItem(ctx, article, "highlights", input.itemId);
        if (!row) return missing;
        const highlightId = row._id;
        if (input.operation === "DELETE reading-marks") {
          await highlights.removeForReader(ctx, userId, { highlightId });
          return deleted;
        }
        const { color } = input.body;
        if (!colorFitsKind(row.kind, color))
          return invalid("Choose a colour that fits this kind of mark.");
        await highlights.setColorForReader(ctx, userId, { highlightId, color });
        return {
          status: 200,
          body: await presentation(article).mark({ ...row, color }),
        };
      }
      case "POST kept": {
        const value = input.body;
        const view = presentation(article);
        let threadId: Id<"companionThreads">;
        if ("marginNoteId" in value) {
          const row = await articleItem(
            ctx,
            article,
            "annotations",
            value.marginNoteId,
          );
          if (!row) return missing;
          const anchor = await view.marginAnchor(row);
          threadId = await threads.keepAnnotationForReader(
            ctx,
            userId,
            {
              annotationId: row._id,
              paragraphIndex: anchor.paragraphIndex ?? undefined,
            },
            anchor.occurrence ?? undefined,
          );
        } else {
          const { passage, replaces, ...answer } = value;
          const placed = locate(article, passage);
          const all = joinTurns(answer.turns);
          const [first, ...rest] = all;
          const asked =
            rest.length > 0 &&
            first.role === "user" &&
            (answer.question ?? first.content) === first.content;
          const turns = asked ? rest : all;
          const question = asked ? first.content : answer.question;
          if (
            !(await threads.continuesKept(
              ctx,
              userId,
              articleId,
              answer.answerId,
              question,
              turns,
              replaces,
            ))
          )
            return {
              status: 409,
              body: {
                code: "answer_changed",
                error:
                  "This conversation changed in another tab. Copy what you need, then reload the page.",
              },
            };
          threadId = await threads.keepForReader(ctx, userId, {
            ...answer,
            turns,
            question,
            articleId,
            selection: placed?.text ?? passage?.text ?? "",
            paragraphIndex: placed?.paragraphIndex,
            occurrence: placed?.occurrence,
          });
        }
        const thread = await ctx.db.get("companionThreads", threadId);
        return thread
          ? { status: 201, body: await view.answer(thread) }
          : missing;
      }
      case "DELETE kept": {
        const row = await articleItem(
          ctx,
          article,
          "companionThreads",
          input.itemId,
        );
        if (!row || row.keptAt === undefined) return missing;
        await threads.removeForReader(ctx, userId, { threadId: row._id });
        return deleted;
      }
      case "POST lookups": {
        const { passage, sense, sentence } = input.body;
        if (!wordKeyOf(passage.text))
          return invalid("Select a word to look up.");
        const placed = locate(article, passage);
        await recordForReader(ctx, userId, {
          articleId,
          word: passage.text,
          sentence,
          sense,
          paragraphIndex: placed?.paragraphIndex,
          occurrence: placed?.occurrence,
        });
        return ok;
      }
    }
  },
});
