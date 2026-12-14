import { vi } from "vitest";
import { internal } from "../../convex/_generated/api";
import type { Id } from "../../convex/_generated/dataModel";
import {
  addCell,
  cellWeights,
  coverageWords,
} from "../../convex/lib/readingPages";
import { at, OWNER, type SampleAccount } from "./harness";
import { type addArticles, ZONE } from "./library";

type Library = Awaited<ReturnType<typeof addArticles>>;
type Article = Id<"articles">;

async function paragraphs({ call }: SampleAccount, articleId: Article) {
  const opened = await call<{ article: { contentHtml: string } }>(
    "query",
    "readerBootstrap:get",
    { articleId },
  );
  return Array.from(
    opened.article.contentHtml.matchAll(/<(p|h2)>(.*?)<\/\1>/gsu),
    ([, , line]) => line.replace(/<[^>]+>/gu, "").trim(),
  );
}

function covered(words: number[], limit: number) {
  const weights = cellWeights(words);
  let coverage = "0".repeat(Math.ceil(weights.length / 4));
  for (let cell = 0; cell < weights.length; cell++) {
    const next = addCell(coverage, cell);
    if (coverageWords(next, weights) > limit) break;
    coverage = next;
  }
  return coverage;
}

function visit(
  articleId: Article,
  day: string,
  hour: number,
  minutes: number,
  rest: Record<string, unknown> = {},
) {
  const startedAt = Date.parse(
    `${day}T${String(hour).padStart(2, "0")}:00:00Z`,
  );
  const activeTimeMs = Math.round(minutes * 60_000);
  vi.setSystemTime(startedAt + activeTimeMs);
  return {
    articleId,
    visitId: crypto.randomUUID(),
    day,
    startedAt,
    updatedAt: startedAt + activeTimeMs,
    activeTimeMs,
    visibleTimeMs: activeTimeMs,
    timeSpentMs: activeTimeMs,
    maxScrollPercent: 41.37931034482759,
    annotationsOpened: [],
    finished: false,
    ...rest,
  } as never;
}

export async function readArticles(account: SampleAccount, library: Library) {
  const { t, reply, call, writes } = account;
  const { harbour, lanterns, seeds, tide, busy } = library;
  const text = await paragraphs(account, harbour);

  at("2026-05-05", "07:00");
  await reply("mutation", "readingPages:setGoal", { pages: 1, timeZone: ZONE });
  await reply("mutation", "readingPages:initializeDay", { timeZone: ZONE });
  const source = await account.inPage(() =>
    reply<{ sourceId: string; paragraphWords: number[] }>(
      "mutation",
      "readingPages:prepareSource",
      { articleId: harbour, paragraphs: text, timeZone: ZONE },
    ),
  );
  await reply(
    "mutation",
    "readingActivity:checkpoint",
    visit(harbour, "2026-05-05", 7, 6.25, {
      paragraphIndex: 12,
      pageCredit: {
        sourceId: source.sourceId,
        coverage: covered(source.paragraphWords, 1300),
        visualTimeMs: 360_000,
        timeZone: ZONE,
        goalWords: 300,
      },
    }),
  );
  await reply("mutation", "readingPages:claimCelebration", {
    day: "2026-05-05",
  });
  await call(
    "mutation",
    "readingActivity:checkpoint",
    visit(harbour, "2026-05-05", 18, 4.3, {
      dwell: Object.fromEntries(
        Array.from({ length: 9 }, (_, line) => [
          line + 1,
          8_450 + line * 4_100,
        ]),
      ),
      maxScrollPercent: 22.5,
    }),
  );

  writes({
    gist: "A harbour town stops fining its lock keepers once it writes their knowledge beside the gauge.",
    thesis:
      "A measurement is only useful when the people near it can correct it.",
    ideas: [
      {
        id: "a",
        label: "Two records",
        detail: "The printed table and the keepers’ memory disagree.",
        role: "premise",
        paragraphs: [1, 2],
      },
      {
        id: "b",
        label: "The gauge is questioned",
        detail: "The clerk records the number and the witness together.",
        role: "claim",
        paragraphs: [3, 5],
      },
      {
        id: "c",
        label: "Complaint or water",
        detail: "Engineers fear that a moving gauge measures complaint.",
        role: "counterpoint",
        paragraphs: [6],
      },
    ],
    links: [
      { from: "a", to: "b", relation: "leads_to" },
      { from: "c", to: "b", relation: "contrasts" },
    ],
    flow: "It starts with a disagreement, tests a remedy, and ends with a shared table.",
  });
  await reply("action", "actions/summarize:generate", {
    articleId: harbour,
    title: "The harbour that learned to listen",
    paragraphs: text,
  });

  const definition = {
    articleId: harbour,
    word: "sill",
    sentence: text[4],
    paragraphIndex: 4,
    occurrence: 0,
  };
  await reply("mutation", "lookups:record", {
    ...definition,
    sense: "The raised floor at the gate of a lock.",
  });
  at("2026-05-06", "06:40");
  await call("mutation", "lookups:record", {
    articleId: tide[0],
    word: "sill",
    sentence: "The barge cleared the sill by a hand.",
    paragraphIndex: 1,
    sense: "The lowest part of a lock entrance.",
  });
  await call("mutation", "lookups:record", {
    articleId: harbour,
    word: "barge",
    sentence: text[4],
    paragraphIndex: 4,
    sense: "A flat boat that carries heavy loads on a canal.",
  });

  const mark = await reply("mutation", "highlights:create", {
    articleId: harbour,
    kind: "highlight",
    color: "yellow",
    text: text[2],
    paragraphIndex: 2,
    clientKey: "sample-mark-1",
  });
  await reply("mutation", "highlights:setColor", {
    highlightId: mark,
    color: "green",
  });
  await call("mutation", "highlights:create", {
    articleId: harbour,
    kind: "underline",
    color: "cobalt",
    text: "A number you cannot question is only a rumour with a ruler.",
    paragraphIndex: 7,
    occurrence: 0,
  });
  await call("mutation", "highlights:create", {
    articleId: lanterns,
    kind: "highlight",
    color: "pink",
    text: "Measurement and care were the same task there.",
    paragraphIndex: 1,
  });

  const remarks = await call<{ _id: Id<"annotations">; type: string }[]>(
    "query",
    "annotations:listByArticle",
    { articleId: harbour },
  );
  const remark = (type: string) => {
    const found = remarks.find((row) => row.type === type);
    if (!found) throw new Error(`No ${type} note in the margin`);
    return found._id;
  };
  const note = await reply("mutation", "userNotes:create", {
    articleId: harbour,
    selectedText: text[2],
    content: "<p>The clerk asked first and measured second.</p>",
    contentPlain: "The clerk asked first and measured second.",
  });
  await reply("mutation", "userNotes:update", {
    noteId: note,
    content:
      "<p>The clerk asked first and measured second. That order is the whole method.</p>",
    contentPlain:
      "The clerk asked first and measured second. That order is the whole method.",
  });
  await call("mutation", "userNotes:create", {
    articleId: harbour,
    selectedText: "will a loaded barge touch the sill?",
    annotationId: remark("crux"),
    prompt: "Everything else in the essay turns on this one question.",
    content: "<p>Agreed, and the table never asked it.</p>",
    contentPlain: "Agreed, and the table never asked it.",
  });
  const lanternNote = await call("mutation", "userNotes:create", {
    articleId: lanterns,
    selectedText: "Measurement and care were the same task there.",
    content: "<p>Counting oil was a way to visit a neighbour.</p>",
    contentPlain: "Counting oil was a way to visit a neighbour.",
  });

  const answer = await reply("mutation", "companionThreads:keep", {
    articleId: harbour,
    answerId: "sample-answer-1",
    mode: "ask",
    selection: text[4],
    question: "Why did the table miss the sill?",
    paragraphIndex: 4,
    turns: [
      { role: "user", content: "Why did the table miss the sill?" },
      {
        role: "assistant",
        content: "It was printed for the open quay, not for the lock [¶5].",
      },
    ],
    model: "openai/gpt-6-luna",
  });
  await reply("mutation", "companionThreads:updateTurns", {
    threadId: answer,
    turns: [
      { role: "user", content: "Why did the table miss the sill?" },
      {
        role: "assistant",
        content: "It was printed for the open quay, not for the lock [¶5].",
      },
      { role: "user", content: "Who noticed first?" },
      { role: "assistant", content: "The keepers, eleven years earlier." },
    ],
    model: "openai/gpt-6-luna",
  });
  await call("mutation", "companionThreads:keep", {
    articleId: harbour,
    answerId: "sample-answer-2",
    mode: "simplify",
    selection: text[5],
    paragraphIndex: 5,
    turns: [
      { role: "assistant", content: "They kept the number and the story." },
    ],
  });
  await reply("mutation", "companionThreads:keepAnnotation", {
    annotationId: remark("crux"),
    paragraphIndex: text.findIndex((line) =>
      line.includes("will a loaded barge touch the sill?"),
    ),
  });

  const reflection = await call<{ _id: Id<"reflections"> }>(
    "query",
    "reflections:getByArticle",
    { articleId: harbour },
  );
  await reply("mutation", "reflections:saveResponse", {
    reflectionId: reflection._id,
    userResponse: "The water meter at home. I have never checked it.",
  });
  await reply("mutation", "annotations:markViewed", {
    annotationId: remark("cross_reference"),
  });

  for (const articleId of [harbour, lanterns])
    await (articleId === harbour ? reply : call)(
      "mutation",
      "savedArticles:save",
      { articleId },
    );
  await call("mutation", "savedArticles:save", { articleId: tide[0] });
  await reply("mutation", "lovedArticles:love", { articleId: lanterns });
  await call("mutation", "lovedArticles:love", { articleId: harbour });

  at("2026-05-07", "19:00");
  await call(
    "mutation",
    "readingActivity:checkpoint",
    visit(seeds, "2026-05-07", 18, 7.6, {
      maxScrollPercent: 100,
      finished: true,
    }),
  );
  await reply("mutation", "impressions:save", {
    articleId: seeds,
    rating: 4,
    tags: ["useful", "calm"],
    note: "The sentence of doubt is the part worth copying.",
  });
  await call(
    "mutation",
    "readingActivity:checkpoint",
    visit(lanterns, "2026-05-08", 5, 9.4, {
      maxScrollPercent: 100,
      finished: true,
    }),
  );
  await call("mutation", "impressions:save", {
    articleId: lanterns,
    rating: 5,
    note: "Read it to the end in one sitting.",
  });

  at("2026-05-09", "10:00");
  const session = await reply("mutation", "sessions:create", {
    requestedMinutes: 10,
    clientKey: crypto.randomUUID(),
  });
  await reply("mutation", "sessions:recordInteraction", {
    articleId: tide[1],
    sessionId: session,
    action: "opened",
  });
  await reply("mutation", "sessions:updateStatus", {
    sessionId: session,
    readingStatus: "reading",
    articleId: tide[1],
  });
  await call(
    "mutation",
    "readingActivity:checkpoint",
    visit(tide[1], "2026-05-09", 11, 3.7, {
      maxScrollPercent: 57.142857142857146,
      paragraphIndex: 2,
    }),
  );
  for (const articleId of busy)
    await call("mutation", "sessions:recordInteraction", {
      articleId,
      action: "presented",
    });
  await reply("mutation", "articles:archive", { articleId: tide[2] });
  await reply("mutation", "articles:restore", { articleId: tide[2] });

  await t.mutation(internal.tagMerge.compute, { userId: OWNER });
  await reply("query", "titleSearch:matchText", { query: "gauge" });
  return { text, mark, note, lanternNote, answer, session, remark, source };
}
