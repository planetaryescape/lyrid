import type { importBook } from "./book";
import { at, type SampleAccount } from "./harness";
import type { addArticles, followFeeds } from "./library";
import { ZONE } from "./library";
import type { studyScripture } from "./scripture";

type Of<T extends (...args: never[]) => Promise<unknown>> = Awaited<
  ReturnType<T>
>;
export type Sample = {
  feeds: Of<typeof followFeeds>;
  library: Of<typeof addArticles>;
  book: Of<typeof importBook>;
  bible: Of<typeof studyScripture>;
};

const page = (numItems: number) => ({
  paginationOpts: { numItems, cursor: null },
});

type Page<T> = { page: T[] };
type Graph = {
  centre: string | null;
  nodes: { key: string; via?: string }[];
  edges: { a: string; b: string; needsAi: boolean }[];
};

export async function openScreens(
  { reply, call, writes }: SampleAccount,
  { feeds, library, book, bible }: Sample,
) {
  at("2026-05-13", "08:00");
  const { harbour, lanterns } = library;
  const article = { articleId: harbour };
  const query = <T = unknown>(path: string, args = {}, which = "") =>
    reply<T>("query", path, args, which);

  for (const path of [
    "apiTokens:list",
    "articleMetadata:counts",
    "auth:currentReader",
    "bible:activeLicensedReading",
    "bible:preferences",
    "bible:translations",
    "catchUp:status",
    "documentImports:latest",
    "feedPolling:status",
    "feedStatus:status",
    "feedSuggestions:list",
    "feeds:list",
    "home:counts",
    "impressions:listRecent",
    "impressions:recentCount",
    "lovedArticles:getDueForReview",
    "providerCredentials:capabilities",
    "providerCredentials:list",
    "speechConnections:list",
    "readers:list",
    "readwise:status",
    "scriptureKeeps:count",
    "sessions:getContinue",
    "suggestions:shortestUnread",
    "tagMerge:pending",
    "userSettings:getModels",
    "userSettings:getSpeechVoice",
    "waitlist:listInvites",
    "waitlist:listRequests",
    "waitlist:pendingCount",
  ])
    await query(path);

  for (const path of [
    "alongside:workingSections",
    "annotations:listByArticle",
    "companionThreads:listByArticle",
    "highlights:listByArticle",
    "impressions:getByArticle",
    "lovedArticles:isLoved",
    "readerBootstrap:get",
    "readingActivity:furthestPlace",
    "reflections:getByArticle",
    "savedArticles:isSaved",
    "summaries:getByArticle",
    "tags:forArticle",
    "userNotes:listByArticle",
  ])
    await query(path, article);
  await query("impressions:getByArticle", { articleId: lanterns }, "finished");

  const part = { articleId: book.articleId, unitIndex: 1 };
  await query("books:get", { articleId: book.articleId });
  await query("books:get", article, "article");
  await query("readerBootstrap:progress", { articleId: book.articleId });
  await query("readerBootstrap:get", part, "book");
  for (const path of [
    "annotations:listByArticle",
    "companionThreads:listByArticle",
    "highlights:listByArticle",
    "userNotes:listByArticle",
  ])
    await query(path, part, "book");
  await query("offlineSync:manifest", page(25));
  await query(
    "offlineSync:manifest",
    {
      paginationOpts: { numItems: 25, cursor: "offline-articles-v1:" },
    },
    "articles",
  );
  await query("offlineSync:articleBundle", {
    articleId: book.articleId,
    paged: true,
  });
  await query("readerBootstrap:get", { articleId: bible.articleId }, "bible");
  await query("readerBootstrap:get", { articleId: library.tide[1] }, "feed");
  await query(
    "annotations:listByArticle",
    { articleId: bible.articleId },
    "bible",
  );

  const remarks = await call<{ _id: string; articleRefId?: string }[]>(
    "query",
    "annotations:listByArticle",
    article,
  );
  const reference = remarks.find((row) => row.articleRefId);
  if (!reference) throw new Error("No margin note points to an article");
  await query("annotations:referencedArticle", { annotationId: reference._id });
  await query("articles:findByUrl", {
    url: "https://slowlight.example.org/notes/lanterns-on-the-ridge",
  });
  await query("articleMetadata:headers", {
    articleIds: [harbour, lanterns, book.articleId],
  });
  await query("citedArticles:byIds", { ids: [harbour, lanterns] });
  await query("feeds:removalPreview", { feedId: feeds.tide });
  await query("articles:deletionPreview", { articleId: harbour });

  await query("home:upNextPage", page(8));
  await query("savedArticles:page", page(12));
  await query("lovedArticles:page", page(12));
  await query("scriptureKeeps:page", page(12));
  await query("tags:articlesForTopic", { topic: "measurement", ...page(12) });
  await query("titleSearch:matchTitles", { query: "harbour" });
  await query("notesSearch:find", { query: "clerk" });
  await query("suggestions:forWindow", { requestedMinutes: 10 });
  await query("suggestions:moreForWindow", {
    requestedMinutes: 10,
    ...page(10),
  });

  const notes = await query<Page<{ _id: string }>>(
    "userNotes:listPreviews",
    page(25),
  );
  const answers = await query<Page<{ _id: string }>>(
    "companionThreads:listKeptPreviews",
    page(25),
  );
  await query("highlights:listMine", page(50));
  await query("userNotes:getBody", { noteId: notes.page[0]._id });
  await query("userNotes:getPreviewById", { noteId: notes.page[0]._id });
  await query("companionThreads:getBody", { threadId: answers.page[0]._id });

  const graph = await query<Graph>("ideaGraph:graph");
  const [first, second] = graph.nodes;
  if (!first || !second) throw new Error("The idea map has no neighbours");
  const idea = (node: typeof first) => ({
    key: node.key,
    ...(node.via ? { via: node.via } : {}),
  });
  const centre = graph.nodes.find((node) => node.key === graph.centre) ?? first;
  await query("ideaGraph:node", idea(centre));
  await query("ideaGraph:search", { query: "clerk" });
  const similar = await reply<typeof graph.nodes>(
    "action",
    "actions/ideaNeighbours:similar",
    idea(centre),
  );
  await reply("action", "actions/ideaNeighbours:warm", {
    targets: [idea(second)],
  });
  const wider = await query<Graph>(
    "ideaGraph:graph",
    {
      centre: centre.key,
      ...(centre.via ? { centreVia: centre.via } : {}),
      similar,
    },
    "similar",
  );
  const unexplained = wider.edges.find((edge) => edge.needsAi);
  if (!unexplained) throw new Error("No connection needs an explanation");
  const ends = ({ a, b }: Graph["edges"][number]) => {
    const via = (key: string) => wider.nodes.find((n) => n.key === key)?.via;
    const [aVia, bVia] = [via(a), via(b)];
    return { a, b, ...(aVia ? { aVia } : {}), ...(bVia ? { bVia } : {}) };
  };
  await reply(
    "action",
    "actions/explainIdeaEdge:explain",
    ends(wider.edges.filter((edge) => !edge.needsAi)[0]),
    "known",
  );
  writes({
    reason: "Both treat a measurement as something people look after.",
  });
  await reply("action", "actions/explainIdeaEdge:explain", ends(unexplained));
  const other = graph.nodes.find((node) => node.key !== centre.key) ?? second;

  const { studyId, runId } = bible;
  await query("scriptureStudy:listByArticle", { articleId: bible.articleId });
  await query("scriptureStudy:get", { studyId });
  await query("scriptureStudy:findings", { runId, ...page(6) });
  await query("scriptureStudy:evidence", { runId, evidenceId: "web-1" });
  await query("scriptureStudyFollowUps:sources", { runId });
  await query("scriptureStudyFollowUps:list", { runId });

  const today = "2026-05-13";
  const room = { timeZone: ZONE, today, period: "30days" };
  for (const path of [
    "readingHabits:readingHabits",
    "readingHabits:readingLinger",
    "stats:readingEngagement",
    "stats:readingRoom",
    "stats:readingTopics",
  ])
    await query(path, room);
  await query("readingPages:overview", { timeZone: ZONE, today, days: 30 });
  const month = {
    monthStart: Date.parse("2026-04-30T22:00:00Z"),
    monthEnd: Date.parse("2026-05-31T22:00:00Z"),
  };
  await query("dictionary:summary", month);
  await query("dictionary:monthCount", { ...month, ...page(256) });
  await query("dictionary:headwords", { after: null, query: "" });
  await query("dictionary:page", page(40));
  await query("dictionary:senses", { wordKey: "sill", ...page(4) });
  return { centre, other };
}

export type Opened = Awaited<ReturnType<typeof openScreens>>;
