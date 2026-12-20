import type { Doc } from "../_generated/dataModel";
import type { MutationCtx } from "../_generated/server";
import { metadataTriggers } from "./metadataTriggers";
import {
  advanceOfflineRevision,
  forgetOfflineRevisions,
  type Place,
} from "./offlineRevision";

const FIELDS = {
  annotations: [
    "unitIndex",
    "type",
    "fallacyName",
    "articleRefId",
    "anchorText",
    "anchorStartOffset",
    "anchorEndOffset",
    "relevanceScore",
    "content",
    "notePath",
    "noteExcerpt",
  ],
  highlights: [
    "unitIndex",
    "kind",
    "color",
    "text",
    "occurrence",
    "paragraphIndex",
  ],
  userNotes: [
    "unitIndex",
    "highlightId",
    "paragraphIndex",
    "occurrence",
    "selectedText",
    "selectedStartOffset",
    "selectedEndOffset",
    "annotationId",
    "prompt",
    "content",
    "contentPlain",
    "updatedAt",
  ],
  companionThreads: [
    "unitIndex",
    "answerId",
    "mode",
    "selection",
    "question",
    "paragraphIndex",
    "occurrence",
    "turns",
    "keptAt",
    "summaryDefinition",
    "updatedAt",
  ],
} as const satisfies {
  annotations: readonly (keyof Doc<"annotations">)[];
  highlights: readonly (keyof Doc<"highlights">)[];
  userNotes: readonly (keyof Doc<"userNotes">)[];
  companionThreads: readonly (keyof Doc<"companionThreads">)[];
};

function sameFields<T extends object>(
  before: T | null,
  after: T | null,
  fields: readonly (keyof T)[],
) {
  return (
    before !== null &&
    after !== null &&
    fields.every(
      (field) =>
        before[field] === after[field] ||
        JSON.stringify(before[field]) === JSON.stringify(after[field]),
    )
  );
}

const placeOf = ({ userId, articleId, unitIndex }: Place): Place => ({
  userId,
  articleId,
  unitIndex,
});

async function moved(
  ctx: MutationCtx & { innerDb: MutationCtx["db"] },
  before: Place | null,
  after: Place | null,
) {
  const inner = { ...ctx, db: ctx.innerDb };
  const row = after ?? before;
  if (row) await advanceOfflineRevision(inner, placeOf(row));
  if (before && after && before.unitIndex !== after.unitIndex)
    await advanceOfflineRevision(inner, placeOf(before));
}

metadataTriggers.register("annotations", async (ctx, { oldDoc, newDoc }) => {
  if (!sameFields(oldDoc, newDoc, FIELDS.annotations))
    await moved(ctx, oldDoc, newDoc);
});
metadataTriggers.register("highlights", async (ctx, { oldDoc, newDoc }) => {
  if (!sameFields(oldDoc, newDoc, FIELDS.highlights))
    await moved(ctx, oldDoc, newDoc);
});
metadataTriggers.register("userNotes", async (ctx, { oldDoc, newDoc }) => {
  if (!sameFields(oldDoc, newDoc, FIELDS.userNotes))
    await moved(ctx, oldDoc, newDoc);
});
metadataTriggers.register(
  "companionThreads",
  async (ctx, { oldDoc, newDoc }) => {
    if (!sameFields(oldDoc, newDoc, FIELDS.companionThreads))
      await moved(ctx, oldDoc, newDoc);
  },
);

for (const table of ["summaries", "reflections"] as const)
  metadataTriggers.register(table, async (ctx, { oldDoc, newDoc }) => {
    const row = newDoc ?? oldDoc;
    if (row)
      await advanceOfflineRevision(
        { ...ctx, db: ctx.innerDb },
        { userId: row.userId, articleId: row.articleId },
      );
  });

metadataTriggers.register("lovedArticles", async (ctx, { oldDoc, newDoc }) => {
  const row = oldDoc ? (newDoc ? null : oldDoc) : newDoc;
  if (row)
    await advanceOfflineRevision(
      { ...ctx, db: ctx.innerDb },
      { userId: row.userId, articleId: row.articleId },
    );
});

metadataTriggers.register("bookIndexUnits", async (ctx, { oldDoc, newDoc }) => {
  const shown = (row: Doc<"bookIndexUnits"> | null) =>
    row?.stage === "summary" && row.status === "done" ? row.summary : undefined;
  const row = newDoc ?? oldDoc;
  if (row && shown(oldDoc) !== shown(newDoc))
    await advanceOfflineRevision(
      { ...ctx, db: ctx.innerDb },
      { userId: row.userId, articleId: row.articleId },
    );
});

metadataTriggers.register("bookUnits", async (ctx, { oldDoc, newDoc }) => {
  if (
    !oldDoc ||
    !newDoc ||
    sameFields(oldDoc, newDoc, [
      "title",
      "chapter",
      "content",
      "contentHtml",
      "annotationStatus",
    ])
  )
    return;
  await advanceOfflineRevision(
    { ...ctx, db: ctx.innerDb },
    {
      userId: newDoc.userId,
      articleId: newDoc.articleId,
      unitIndex: newDoc.index,
    },
  );
});

metadataTriggers.register("articles", async (ctx, { oldDoc, newDoc }) => {
  if (!oldDoc) return;
  const inner = { ...ctx, db: ctx.innerDb };
  if (!newDoc) return forgetOfflineRevisions(inner, oldDoc.userId, oldDoc._id);
  if (
    sameFields(oldDoc, newDoc, [
      "title",
      "author",
      "url",
      "content",
      "contentHtml",
      "extractionStatus",
      "estimatedReadMinutes",
      "bookOutline",
      "bible",
      "skipReason",
    ])
  )
    return;
  await advanceOfflineRevision(inner, {
    userId: newDoc.userId,
    articleId: newDoc._id,
  });
});
