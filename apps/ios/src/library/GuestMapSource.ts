import { Redacted, Result, Schema } from "effect";
import type { Story } from "../story/StoryCodec";
import { NonNegativeInt, StoryId } from "../story/SwiftPrimitives";

export class GuestMapRejected extends Schema.TaggedError<
  GuestMapRejected,
  { readonly brand: unique symbol }
>()("GuestMapRejected", {
  reason: Schema.Literals(["account", "restricted", "scripture", "ambiguous"]),
}) {}

export const GuestMapSource = Schema.Struct({
  storyId: StoryId,
  paragraphs: Schema.Array(
    Schema.Struct({
      index: NonNegativeInt,
      body: Schema.String,
      note: Schema.optionalKey(Schema.String),
      keptAnswer: Schema.optionalKey(Schema.String),
      assistantTranscripts: Schema.Array(Schema.Array(Schema.String)),
      highlighted: Schema.Boolean,
      landmark: Schema.Boolean,
    }),
  ),
});
export interface GuestMapSource extends Schema.Schema.Type<
  typeof GuestMapSource
> {}

export function projectGuestMapSource(
  story: Story,
): Result.Result<Redacted.Redacted<GuestMapSource>, GuestMapRejected> {
  if (story.accountID !== undefined) {
    return Result.fail(new GuestMapRejected({ reason: "account" }));
  }
  if (story.scripture?.displayVersionId !== undefined) {
    return Result.fail(new GuestMapRejected({ reason: "restricted" }));
  }
  if (story.scripture !== undefined) {
    return Result.fail(new GuestMapRejected({ reason: "scripture" }));
  }
  if (
    story.remoteID !== undefined ||
    story.bookPart !== undefined ||
    story.sync !== undefined ||
    story.pageSource !== undefined ||
    story.stamp !== undefined ||
    story.feed !== undefined ||
    story.parted === true
  ) {
    return Result.fail(new GuestMapRejected({ reason: "ambiguous" }));
  }

  const highlighted = new Set(story.marks);
  for (const mark of story.ink?.values() ?? []) {
    for (const paragraph of mark.pieces?.map((piece) => piece.paragraph) ?? [
      mark.paragraph,
    ]) {
      highlighted.add(paragraph);
    }
  }
  const transcripts = new Map<number, Array<ReadonlyArray<string>>>();
  const keptThreads = new Set<number>();
  for (const thread of story.threads ?? []) {
    if (
      thread.localOnly !== true ||
      thread.remoteID !== undefined ||
      thread.annotation !== undefined ||
      thread.mode === "article" ||
      thread.inSummary === true ||
      thread.paragraph === undefined ||
      thread.paragraph >= story.paragraphs.length
    ) {
      continue;
    }
    if (thread.kept) keptThreads.add(thread.paragraph);
    const answers = thread.turns
      .filter((turn) => turn.role === "assistant")
      .map((turn) => turn.content);
    if (answers.length === 0) continue;
    const held = transcripts.get(thread.paragraph) ?? [];
    held.push(answers);
    transcripts.set(thread.paragraph, held);
  }

  return Result.succeed(
    Redacted.make({
      storyId: story.id,
      paragraphs: story.paragraphs.map((body, index) => {
        const note = story.notes[String(index)];
        const keptAnswer = story.keptAnswers?.[String(index)];
        return {
          index,
          body,
          ...(note !== undefined ? { note } : {}),
          ...(keptAnswer !== undefined ? { keptAnswer } : {}),
          assistantTranscripts: transcripts.get(index) ?? [],
          highlighted: highlighted.has(index),
          landmark:
            highlighted.has(index) ||
            note !== undefined ||
            keptAnswer !== undefined ||
            keptThreads.has(index),
        };
      }),
    }),
  );
}
