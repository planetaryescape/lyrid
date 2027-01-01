import { Result, Schema } from "effect";
import type { Story } from "../story/StoryCodec";
import { NonNegativeInt, StoryId } from "../story/SwiftPrimitives";

export class GuestNarrationRejected extends Schema.TaggedError<
  GuestNarrationRejected,
  { readonly brand: unique symbol }
>()("GuestNarrationRejected", {
  reason: Schema.Literals([
    "account",
    "restricted",
    "scripture",
    "ambiguous",
    "empty",
  ]),
}) {}

export const GuestNarrationPlan = Schema.Struct({
  storyId: StoryId,
  paragraphs: Schema.Array(
    Schema.Struct({
      index: NonNegativeInt,
      text: Schema.String,
    }),
  ),
  startIndex: NonNegativeInt,
});
export interface GuestNarrationPlan extends Schema.Schema.Type<
  typeof GuestNarrationPlan
> {}

export function planGuestNarration(
  story: Story,
): Result.Result<GuestNarrationPlan, GuestNarrationRejected> {
  if (story.accountID !== undefined) {
    return Result.fail(new GuestNarrationRejected({ reason: "account" }));
  }
  if (story.scripture?.displayVersionId !== undefined) {
    return Result.fail(new GuestNarrationRejected({ reason: "restricted" }));
  }
  if (story.scripture !== undefined) {
    return Result.fail(new GuestNarrationRejected({ reason: "scripture" }));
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
    return Result.fail(new GuestNarrationRejected({ reason: "ambiguous" }));
  }
  if (story.paragraphs.length === 0) {
    return Result.fail(new GuestNarrationRejected({ reason: "empty" }));
  }
  const target = story.audioPosition > 0 ? story.audioPosition : story.position;
  return Result.succeed({
    storyId: story.id,
    paragraphs: story.paragraphs.map((text, index) => ({ index, text })),
    startIndex: Math.min(target, story.paragraphs.length - 1),
  });
}
