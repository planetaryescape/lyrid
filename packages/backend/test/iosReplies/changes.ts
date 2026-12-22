import { internal } from "../../convex/_generated/api";
import type { Id } from "../../convex/_generated/dataModel";
import { storeCommentary } from "../sharedCommentary";
import type { readArticles } from "./activity";
import { at, OWNER, type SampleAccount } from "./harness";
import type { admitPeople } from "./people";
import type { Opened, Sample } from "./screens";

type Read = Awaited<ReturnType<typeof readArticles>>;

export async function keepBusy(
  account: SampleAccount,
  { feeds, library }: Sample,
) {
  const { t, reply } = account;
  at("2026-05-13", "07:58");
  await t.mutation(internal.feeds.updateError, {
    feedId: feeds.quiet,
    error: "The feed answered with an error (503)",
  });
  await reply("mutation", "alongside:requestAhead", {
    articleId: library.harbour,
    currentSection: 0,
  });
  await reply("mutation", "articles:annotateAhead", {
    articleIds: library.busy.slice(8, 10),
  });
  await reply("action", "feeds:pollNow");
}

export async function changeThings(
  account: SampleAccount,
  { feeds, library, book, bible }: Sample,
  read: Read,
  { centre, other }: Opened,
) {
  const { t, reply, call, writes } = account;
  await t.mutation(internal.readwise.recordSync, {
    userId: OWNER,
    syncedAt: Date.now(),
  });
  await reply("query", "readwise:status", {}, "synced");
  at("2026-05-14", "09:00");
  const change = <T = unknown>(path: string, args = {}) =>
    reply<T>("mutation", path, args);
  const { harbour, lanterns } = library;

  await change("ideaLinks:link", { from: centre.key, to: other.key });
  await change("ideaLinks:unlink", { a: centre.key, b: other.key });
  await change("ideaLinks:writeConnected", {
    from: centre.key,
    content: "<p>Ask first, then measure.</p>",
    contentPlain: "Ask first, then measure.",
  });
  const [pair] = await call<{ suggestionId: string }[]>(
    "query",
    "tagMerge:pending",
  );
  await change("tagMerge:keepBoth", { suggestionId: pair.suggestionId });
  const accepted = await t.run((ctx) =>
    ctx.db.query("tagMergeSuggestions").first(),
  );
  await change("tagMerge:accept", {
    suggestionId: accepted?._id ?? pair.suggestionId,
  });

  const { available } = await call<{ available: { id: string }[] }>(
    "query",
    "userSettings:getModels",
  );
  await change("userSettings:setModel", {
    role: "annotations",
    model: available[0].id,
  });
  await change("userSettings:setSpeechVoice", {
    voice: "openrouter:hexgrad/kokoro-82m#bm_george",
  });
  await change("feedSuggestions:keep", { feedId: feeds.busy });
  await change("feeds:toggleActive", { feedId: feeds.quiet });
  await change("feeds:remove", { feedId: feeds.quiet, articles: "keep" });
  await change("lovedArticles:snooze", { articleId: harbour });
  await change("lovedArticles:advanceReview", { articleId: lanterns });
  await change("lovedArticles:unlove", { articleId: lanterns });
  await change("savedArticles:unsave", { articleId: lanterns });
  await change("highlights:remove", { highlightId: read.mark });
  await change("userNotes:remove", { noteId: read.note });
  await change("companionThreads:remove", { threadId: read.answer });
  await change("annotations:markDismissed", {
    annotationId: read.remark("fallacy"),
  });
  await change("documentImports:dismiss", { importId: book.importId });
  await change("bible:resumeAnnotations", { articleId: bible.articleId });
  await storeCommentary(t, {
    articleId: harbour as Id<"articles">,
    part: { scope: "article", index: 0 },
  });
  writes({
    annotations: [
      {
        type: "unsupported",
        anchorText: "After a year the fines stopped.",
        content:
          "The fines stopped in the same year as the new column, but the essay gives no count of late openings before or after. The change could have another cause.",
        relevanceScore: 0.8,
        reasoning: "The result has no comparison.",
      },
      {
        type: "question",
        anchorText: "The lesson is small enough to carry home.",
        content:
          "Which instrument in your own work has no margin for the people who read it?",
        relevanceScore: 0.7,
        reasoning: "It turns the lesson towards the reader.",
      },
    ],
  });
  await reply("action", "actions/moreNotes:add", { articleId: harbour });
  await reply("action", "articles:requestReannotate", { articleId: harbour });

  const { studyId, runId } = bible;
  const asked = await call("mutation", "scriptureStudyFollowUps:ask", {
    runId,
    requestKey: crypto.randomUUID(),
    question: "What follows the second line?",
  });
  await change("scriptureStudyFollowUps:cancel", { id: asked });
  await change("scriptureStudy:refresh", {
    studyId,
    publishedRunId: runId,
    requestKey: crypto.randomUUID(),
  });
  await change("scriptureStudy:cancel", { studyId, runId });
  await change("scriptureStudy:remove", { studyId });
  await change("scriptureKeeps:remove", { keepId: bible.keepId });

  const readers = await call<{ _id: string }[]>("query", "readers:list");
  await change("readers:setStatus", {
    readerId: readers[0]._id,
    status: "active",
  });
  const tokens = await call<{ id: string }[]>("query", "apiTokens:list");
  await change("apiTokens:revoke", { tokenId: tokens[0].id });
  await change("speechConnections:remove", { provider: "xai" });
  await change("readwise:disconnect");
  await change("providerCredentials:remove", { provider: "openrouter" });
  const missing = await t.mutation(internal.articleExtraction.keepLink, {
    userId: OWNER,
    url: "https://tidewords.example.com/river",
  });
  await change("articleExtraction:saveText", {
    articleId: missing.articleId,
    title: "River",
    text: "A ferry follows the current.",
  });
  await reply("action", "actions/addText:add", {
    title: "Tea",
    text: "Green tea.\nBlack tea.",
  });
  await change("shares:create", {
    articleId: harbour,
    level: "margin",
    fullText: false,
  });
  await reply("query", "shares:links", { articleId: harbour });
  await reply("query", "shares:unchecked", {
    articleId: harbour,
    paginationOpts: { numItems: 50, cursor: null },
  });
  await reply("query", "shares:uncheckedQuestion", { articleId: harbour });
  await change("shares:allow", {
    articleId: harbour,
    noteIds: [],
    question: true,
    okToShare: true,
  });
  await change("shares:stop", { articleId: harbour, level: "margin" });
  await change("articles:remove", { articleId: harbour });
}

export async function leave(
  { reply, signIn }: SampleAccount,
  guest: Awaited<ReturnType<typeof admitPeople>>,
) {
  signIn(guest.client, guest.libraryId);
  await reply("mutation", "account:deleteMine", { confirmation: "DELETE" });
}
