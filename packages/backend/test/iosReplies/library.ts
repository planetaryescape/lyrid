import { internal } from "../../convex/_generated/api";
import type { Doc, Id } from "../../convex/_generated/dataModel";
import { OWNER, type SampleAccount } from "./harness";
import { embedding } from "./network";
import { HARBOUR, LANTERNS, SEEDS } from "./text";

export const ZONE = "Europe/Warsaw";

const userId = OWNER;

export async function openAccount({ t, reply }: SampleAccount) {
  for (const step of [
    internal.articleMetadata.backfill,
    internal.feedStatus.backfill,
    internal.readingResume.backfill,
    internal.fingerprintMetadata.backfill,
  ]) {
    let complete = false;
    while (!complete) ({ complete } = await t.mutation(step, { userId }));
  }
  await t.mutation(internal.readingQueue.initialize, { userId });
  for (let step = 0; step < 5; step++)
    await t.mutation(internal.feedStats.backfill, { userId });
  await reply("mutation", "dictionary:preparePage");
  await reply("mutation", "ownerSetup:begin");
  await reply("mutation", "ownerSetup:reviewSecurity");
  await reply("query", "ownerSetup:status");
  await reply("mutation", "ownerSetup:finish");
  await reply("action", "providerCredentials:save", {
    allowProcessing: true,
    provider: "openrouter",
    apiKey: "sample-openrouter-key-for-tests-7Qx2",
  });
  const key = await t.run((ctx) =>
    ctx.db
      .query("providerCredentials")
      .withIndex("by_userId_and_provider", (q) => q.eq("userId", userId))
      .first(),
  );
  if (!key) throw new Error("Missing saved test key");
  await reply("mutation", "providerCredentials:allowSaved", {
    provider: "openrouter",
    updatedAt: key.updatedAt,
    allowProcessing: true,
  });
  await reply("mutation", "bible:setPreferences", {
    enabled: true,
    scope: "mixed",
  });
}

export async function followFeeds({ reply, call }: SampleAccount) {
  const feeds = [
    {
      url: "https://tidewords.example.com/feed.xml",
      title: "Tide Words",
      siteUrl: "https://tidewords.example.com",
      description: "Short essays about work beside the water.",
    },
    { url: "https://manyposts.example.com/rss", title: "Many Posts Daily" },
    { url: "https://quietpress.example.com/atom.xml", title: "Quiet Press" },
  ];
  await reply("mutation", "feeds:addBatch", {
    entries: [...feeds, feeds[0], { url: "not a feed", title: "Broken entry" }],
  });
  const rows = await call<Doc<"feeds">[]>("query", "feeds:list");
  const id = (title: string) => {
    const found = rows.find((row) => row.title === title);
    if (!found) throw new Error(`${title} was not added`);
    return found._id;
  };
  return {
    tide: id("Tide Words"),
    busy: id("Many Posts Daily"),
    quiet: id("Quiet Press"),
  };
}

async function postToFeed(
  { t }: SampleAccount,
  feedId: Id<"feeds">,
  post: { slug: string; title: string; lines: string[]; minutes: number },
) {
  const url = `https://feeds.example.com/${post.slug}`;
  const articleId = await t.mutation(internal.articles.insert, {
    userId,
    feedId,
    guid: url,
    url,
    title: post.title,
    author: "Sample Contributor",
    publishedAt: Date.now() - 3_600_000,
    extractionStatus: "pending",
    annotationStatus: "pending",
    createdAt: Date.now(),
  });
  const content = post.lines.join("\n\n");
  await t.mutation(internal.articles.updateExtracted, {
    articleId,
    content,
    contentHtml: post.lines.map((line) => `<p>${line}</p>`).join(""),
    excerpt: post.lines[0],
    wordCount: content.split(/\s+/).length,
    estimatedReadMinutes: post.minutes,
    embedding: embedding(`${post.title} ${content}`),
  });
  return articleId;
}

type Note = {
  type: Doc<"annotations">["type"];
  quote: string;
  content: string;
  relevanceScore: number;
  fallacyName?: string;
  articleRefId?: Id<"articles">;
  notePath?: string;
  noteExcerpt?: string;
};

export async function writeMargin(
  { t }: SampleAccount,
  articleId: Id<"articles">,
  notes: Note[],
) {
  const article = await t.run((ctx) => ctx.db.get(articleId));
  const fingerprint = await t.query(internal.alongside.currentFingerprint, {
    userId,
  });
  await t.mutation(internal.annotations.replaceForArticle, {
    articleId,
    userId,
    notes: notes.map(({ quote, ...note }) => {
      const anchorStartOffset = article?.content?.indexOf(quote) ?? -1;
      if (anchorStartOffset < 0) throw new Error(`${quote} is not in the text`);
      return {
        ...note,
        anchorText: quote,
        anchorStartOffset,
        anchorEndOffset: anchorStartOffset + quote.length,
      };
    }),
    reflection: {
      strongestPoint: "The instrument and the witness correct each other.",
      weakestAssumption: "Every town has someone who will keep the notebook.",
      credibleCounterview: "A moving gauge may follow complaint, not water.",
      questionForYou: "Where do you trust a number you have never checked?",
    },
    fingerprint,
  });
}

export async function assignTags(
  { t }: SampleAccount,
  articleId: Id<"articles">,
  proposals: { name: string; description: string; theme: string }[],
) {
  await t.mutation(internal.tags.assign, {
    userId,
    articleId,
    proposals: proposals.map(({ theme, ...proposal }) => ({
      ...proposal,
      embedding: embedding(theme),
    })),
  });
}

export async function addArticles(
  account: SampleAccount,
  feeds: Awaited<ReturnType<typeof followFeeds>>,
) {
  const { t, reply, call } = account;
  type Added = { articleId: Id<"articles"> };
  const harbour = await reply<Added>("action", "actions/addArticleByUrl:add", {
    url: HARBOUR.url,
    html: HARBOUR.html,
  });
  const lanterns = await call<Added>("action", "actions/addArticleByUrl:add", {
    url: LANTERNS.url,
    html: LANTERNS.html,
  });
  const seeds = await call<Added>("action", "actions/addArticleByUrl:add", {
    url: SEEDS.url,
    html: SEEDS.html,
  });
  const ids = {
    harbour: harbour.articleId,
    lanterns: lanterns.articleId,
    seeds: seeds.articleId,
  };
  const tide: Id<"articles">[] = [];
  for (let i = 1; i <= 3; i++)
    tide.push(
      await postToFeed(account, feeds.tide, {
        slug: `tide-${i}`,
        title: `Notes from lock number ${i}`,
        minutes: 2 + i * 3,
        lines: Array.from(
          { length: 5 },
          (_, line) =>
            `Entry ${line + 1} from lock ${i}: the keeper read the gauge at dawn and wrote that the tide table was ${line + i} minutes early.`,
        ),
      }),
    );
  const busy: Id<"articles">[] = [];
  for (let i = 1; i <= 16; i++)
    busy.push(
      await postToFeed(account, feeds.busy, {
        slug: `busy-${i}`,
        title: `Daily round-up ${i}`,
        minutes: 1 + (i % 4),
        lines: [
          `Round-up ${i} lists four small things that happened on the same day.`,
          `The third item in round-up ${i} is about a path that was closed and then opened again.`,
        ],
      }),
    );
  await postToFeed(account, feeds.quiet, {
    slug: "quiet-1",
    title: "A single careful page",
    minutes: 4,
    lines: ["One page was printed this month, and it was proofread twice."],
  });
  await t.mutation(internal.noteChunks.insertBatch, {
    userId,
    chunks: [
      {
        userId,
        filePath: "Notebook/Counting and caring.md",
        fileName: "Counting and caring.md",
        chunkIndex: 0,
        content:
          "A gauge is a promise to look again. The number matters less than who reads it and what they do next.",
        tags: ["measurement"],
        embedding: embedding("a promise to look again"),
        fileHash: "sample-hash-1",
        indexedAt: Date.now(),
      },
    ],
  });
  await writeMargin(account, ids.lanterns, [
    {
      type: "strong_point",
      quote: "Measurement and care were the same task there.",
      content: "The notebook counts oil and neighbours on one page.",
      relevanceScore: 0.82,
    },
  ]);
  await writeMargin(account, ids.seeds, [
    {
      type: "question",
      quote: "one sentence of doubt",
      content: "Who reads the doubt when the gardener is gone?",
      relevanceScore: 0.71,
    },
  ]);
  for (const articleId of [...tide, ...busy.slice(0, 8)])
    await writeMargin(account, articleId, []);
  await writeMargin(account, ids.harbour, [
    {
      type: "crux",
      quote: "will a loaded barge touch the sill?",
      content: "Everything else in the essay turns on this one question.",
      relevanceScore: 0.94,
    },
    {
      type: "cross_reference",
      quote: "She put a gauge at the lock",
      content: "The ridge road kept the same kind of shared notebook.",
      relevanceScore: 0.9,
      articleRefId: ids.lanterns,
    },
    {
      type: "cross_reference",
      quote: "leave room in the margin",
      content: "You wrote something close to this before.",
      relevanceScore: 0.88,
      notePath: "Notebook/Counting and caring.md",
      noteExcerpt: "A gauge is a promise to look again.",
    },
    {
      type: "fallacy",
      fallacyName: "False dilemma",
      quote: "it measures complaint and not water",
      content: "It can measure both, and the notebook shows how.",
      relevanceScore: 0.77,
    },
  ]);
  const measuring = {
    name: "measurement",
    description: "How people count things and what counting changes",
    theme: "gauge measure number",
  };
  const metrics = {
    name: "metrics",
    description: "Numbers that steer decisions",
    theme: "gauge measure number quay keeper",
  };
  const water = {
    name: "working waterfronts",
    description: "Labour beside harbours and canals",
    theme: "harbour keeper lock",
  };
  const care = {
    name: "care",
    description: "Looking after people and places",
    theme: "care lantern neighbour household",
  };
  await assignTags(account, ids.harbour, [measuring, water, care]);
  await assignTags(account, ids.lanterns, [measuring, care]);
  await assignTags(account, ids.seeds, [care]);
  for (const articleId of tide)
    await assignTags(account, articleId, [measuring, water, metrics]);
  return { ...ids, tide, busy };
}

export async function indexLibrary({ t }: SampleAccount) {
  const waiting = await t.run(async (ctx) => {
    const missing = <T extends { embedding?: number[] }>(rows: T[]) =>
      rows.filter((row) => !row.embedding);
    return {
      articles: missing(await ctx.db.query("articles").collect()),
      notes: missing(await ctx.db.query("userNotes").collect()),
      marks: missing(await ctx.db.query("highlights").collect()),
      threads: missing(await ctx.db.query("companionThreads").collect()),
      impressions: missing(await ctx.db.query("impressions").collect()),
    };
  });
  const { embedReaderActivity } = internal.actions;
  for (const { _id, title, content } of waiting.articles)
    await t.mutation(internal.articles.setEmbedding, {
      articleId: _id,
      embedding: embedding(`${title} ${content}`),
    });
  for (const { _id, contentPlain } of waiting.notes)
    await t.run((ctx) =>
      ctx.db.patch(_id, { embedding: embedding(contentPlain) }),
    );
  for (const { _id } of waiting.marks)
    await t.action(embedReaderActivity.embedHighlight, { highlightId: _id });
  for (const { _id } of waiting.threads)
    await t.action(embedReaderActivity.embedThread, { threadId: _id });
  for (const { _id, updatedAt } of waiting.impressions)
    await t.action(embedReaderActivity.embedImpression, {
      impressionId: _id,
      updatedAt,
    });
}
