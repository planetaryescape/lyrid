import { internal } from "../../convex/_generated/api";
import type { Id } from "../../convex/_generated/dataModel";
import { sourceHash } from "../../convex/lib/preparedRepresentation";
import { at, type SampleAccount } from "./harness";
import { writeMargin } from "./library";
import { YOUVERSION_VERSION } from "./network";
import { verse } from "./text";

export async function studyScripture(account: SampleAccount) {
  const { t, reply, call, writes } = account;
  at("2026-05-11", "06:30");
  await reply("action", "actions/bible:catalogue");
  writes({
    passages: [
      {
        reference: "Romans 8",
        title: "Nothing in the way",
        reason: "It speaks about holding on.",
      },
      {
        reference: "John 1:1-4",
        title: "The opening",
        reason: "It begins with listening.",
      },
    ],
  });
  await reply("action", "actions/bible:suggest", { question: "patience" });
  const articleId = await reply<Id<"articles">>(
    "action",
    "actions/bible:openReading",
    { reference: "John 1:1-4" },
  );
  await writeMargin(account, articleId, [
    {
      type: "context",
      quote: verse("JHN", 1, 2).slice(0, 20),
      content: "Psalm 23 uses the same quiet pace; read it beside this line.",
      relevanceScore: 0.8,
    },
  ]);
  const [note] = await call<{ _id: Id<"annotations"> }[]>(
    "query",
    "annotations:listByArticle",
    { articleId },
  );
  const { keepId } = await reply<{ keepId: Id<"scriptureKeeps"> }>(
    "mutation",
    "scriptureKeeps:keep",
    { annotationId: note._id, referenceKey: "PSA.23" },
  );

  const article = await t.run((ctx) => ctx.db.get(articleId));
  const source = await sourceHash(article?.content, article?.contentHtml);
  const start = {
    articleId,
    selection: {
      referenceKey: "JHN.1.1-JHN.1.2",
      startVerseId: "JHN.1.1",
      endVerseId: "JHN.1.2",
      versificationId: "web",
    },
    sourceHash: source,
    requestKey: crypto.randomUUID(),
  };
  const { studyId, runId } = await reply<{
    studyId: Id<"scriptureStudies">;
    runId: Id<"scriptureStudyRuns">;
  }>("mutation", "scriptureStudy:start", start);
  const point = (text: string) => ({ text, evidenceIds: ["web-1"] });
  writes({
    findings: [
      {
        findingId: "repeated-line",
        lens: "literary",
        anchor: {
          verseId: "JHN.1.1",
          referenceKey: "JHN.1.1-JHN.1.2",
          quote: verse("JHN", 1, 1),
        },
        observation: "The two lines share their first words.",
        consequence: "Read them as one sentence that continues.",
        interpretations: [
          {
            position: "Some readers pause between the two lines.",
            evidenceIds: ["source-4"],
            limitations: ["No reader is named."],
          },
        ],
        evidenceIds: ["web-1"],
        limitations: ["Only two lines were compared."],
        relatedPassages: [
          {
            evidenceId: "related-1",
            referenceKey: "ROM.8.1",
            relation: "thematic_parallel",
            explanation: "The invented note links these passages.",
          },
        ],
      },
    ],
    teaching: {
      title: "Two lines that belong together",
      centralReading: point("The second line continues the first."),
      context: point("The selection opens the chapter."),
      application: {
        principle: point("Hear the whole sentence before you answer it."),
        today: "Read both lines aloud before you decide what the first means.",
        boundary: point("Repetition alone does not prove one meaning."),
        derivedFromFindingIds: ["repeated-line"],
      },
    },
  });
  await t.action(internal.actions.scriptureStudy.generate, { runId });
  at("2026-05-11", "06:45");
  const followUp = await reply<Id<"scriptureStudyFollowUps">>(
    "mutation",
    "scriptureStudyFollowUps:ask",
    {
      runId,
      requestKey: crypto.randomUUID(),
      question: "Why are the two lines read together?",
    },
  );
  writes({ requestedReferences: ["Romans 8:2"] });
  writes({
    answer: "The second line repeats the first words and goes on from them.",
    evidenceCoverage: "in_saved_sources",
    evidenceIds: ["web-1"],
  });
  await t.action(internal.actions.scriptureStudyFollowUps.generate, {
    id: followUp,
  });

  await reply("action", "actions/bible:originalWords", {
    reference: "John 1:1",
  });
  writes({ explanation: "Here the word names what was there at the start." });
  await reply("action", "actions/bible:explainOriginalWord", {
    reference: "John 1:1",
    wordIndex: 0,
  });
  await reply("action", "actions/bible:defineEnglishWord", { word: "sill" });
  await reply("action", "bibleReading:readComparison", {
    reference: "John 1:1-4",
    versionIds: [YOUVERSION_VERSION],
    displayToken: crypto.randomUUID(),
  });
  return { articleId, studyId, runId, keepId, followUp, start };
}
