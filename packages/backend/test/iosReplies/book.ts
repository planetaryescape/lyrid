import { internal } from "../../convex/_generated/api";
import type { Id } from "../../convex/_generated/dataModel";
import { storedSha256AsHex } from "../../convex/lib/uploadFingerprint";
import { makeEpub } from "../epub";
import { at, OWNER, type SampleAccount } from "./harness";
import { CHAPTERS } from "./text";

const userId = OWNER;

export async function importBook(
  { t, reply, call }: SampleAccount,
  feedArticle: Id<"articles">,
) {
  at("2026-05-10", "16:00");
  const storageId = await t.run((ctx) =>
    ctx.storage.store(
      new Blob([new Uint8Array(makeEpub())], { type: "application/epub+zip" }),
    ),
  );
  const file = await t.run((ctx) => ctx.db.system.get("_storage", storageId));
  if (!file) throw new Error("The sample book was not stored");
  await reply("mutation", "documentImports:generateUploadUrl", {
    sha256: storedSha256AsHex(file.sha256),
    size: file.size,
    format: "epub",
  });
  const { importId } = await reply<{ importId: Id<"documentImports"> }>(
    "mutation",
    "documentImports:start",
    { storageId, fileName: "the-unmarked-valley.epub", format: "epub" },
  );
  const title = "The unmarked valley";
  const articleId = await t.mutation(internal.books.createBookArticle, {
    importId,
    userId,
    guid: `upload:${importId}`,
    title,
    author: "Sample Author Three",
    excerpt: CHAPTERS[0].content.slice(0, 160),
    fileName: "the-unmarked-valley.epub",
    wordCount: CHAPTERS.reduce((sum, part) => sum + part.wordCount, 0),
    estimatedReadMinutes: 12,
    outline: CHAPTERS.map(({ title, chapter, estimatedReadMinutes }) => ({
      title,
      chapter,
      minutes: estimatedReadMinutes,
    })),
  });
  if (!articleId) throw new Error("The sample book was refused");
  await t.mutation(internal.books.addUnits, {
    importId,
    userId,
    articleId,
    units: CHAPTERS.map(({ summary: _summary, ...unit }) => unit),
  });
  await t.mutation(internal.books.finishBook, {
    importId,
    userId,
    articleId,
    title,
    units: CHAPTERS.length,
    firstUnitTitle: CHAPTERS[0].title,
    firstUnitMinutes: CHAPTERS[0].estimatedReadMinutes,
  });
  await t.run(async (ctx) => {
    for (const { index, summary } of CHAPTERS)
      if (summary)
        await ctx.db.insert("bookIndexUnits", {
          userId,
          articleId,
          stage: "summary",
          unitIndex: index,
          status: "done",
          claimedAt: Date.now(),
          attempts: 1,
          summary,
        });
  });
  const quote = "they correct the paper";
  const anchorStartOffset = CHAPTERS[1].content.indexOf(quote);
  await t.mutation(internal.annotations.replaceForUnit, {
    userId,
    articleId,
    unitIndex: 1,
    notes: [
      {
        type: "strong_point",
        anchorText: quote,
        anchorStartOffset,
        anchorEndOffset: anchorStartOffset + quote.length,
        content: "The map gives way to the ground here.",
        relevanceScore: 0.81,
      },
    ],
  });
  const part = await call<{ unitKey: string }>("query", "readerBootstrap:get", {
    articleId,
    unitIndex: 1,
  });
  await call("mutation", "books:recordProgress", {
    articleId,
    unitIndex: 0,
    scrollPercent: 100,
    paragraphIndex: 5,
  });
  at("2026-05-10", "16:20");
  await reply("mutation", "books:recordProgress", {
    articleId,
    unitIndex: 1,
    unitKey: part.unitKey,
    scrollPercent: 33.333333333333336,
    paragraphIndex: 2,
  });
  await call("mutation", "userNotes:create", {
    articleId,
    unitIndex: 1,
    selectedText: CHAPTERS[1].content.split("\n\n")[1],
    content: "<p>Correct the paper, never the path.</p>",
    contentPlain: "Correct the paper, never the path.",
  });
  await call("mutation", "highlights:create", {
    articleId,
    unitIndex: 1,
    kind: "highlight",
    color: "blue",
    text: quote,
    paragraphIndex: 0,
  });
  await call("mutation", "companionThreads:keep", {
    articleId,
    unitIndex: 1,
    answerId: "sample-answer-3",
    mode: "explain",
    selection: quote,
    paragraphIndex: 0,
    turns: [{ role: "assistant", content: "They trust the ground first." }],
    model: "openai/gpt-6-luna",
  });
  await call("mutation", "sessions:recordInteraction", {
    articleId,
    action: "opened",
  });
  await reply("query", "sessions:getContinue", {}, "book");
  at("2026-05-10", "16:40");
  await call("mutation", "sessions:recordInteraction", {
    articleId: feedArticle,
    action: "opened",
  });
  return { articleId, importId };
}
