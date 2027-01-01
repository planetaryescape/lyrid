import { Result, Schema, Struct } from "effect";
import type { Story } from "../story/StoryCodec";
import { NonNegativeInt } from "../story/SwiftPrimitives";

export const GuestHighlightEdit = Schema.Struct({
  start: NonNegativeInt,
  end: NonNegativeInt,
  on: Schema.Boolean,
});
export interface GuestHighlightEdit extends Schema.Schema.Type<
  typeof GuestHighlightEdit
> {}

export class GuestHighlightRejected extends Schema.TaggedError<
  GuestHighlightRejected,
  { readonly brand: unique symbol }
>()("GuestHighlightRejected", {
  reason: Schema.Literals(["ineligible_story", "invalid_span"]),
}) {}

export function setGuestParagraphHighlight(
  story: Story,
  input: GuestHighlightEdit,
): Result.Result<Story, GuestHighlightRejected> {
  if (
    story.accountID !== undefined ||
    story.scripture !== undefined ||
    story.remoteID !== undefined ||
    story.bookPart !== undefined ||
    story.sync !== undefined ||
    story.pageSource !== undefined ||
    story.stamp !== undefined ||
    story.feed !== undefined ||
    story.parted === true
  ) {
    return Result.fail(
      new GuestHighlightRejected({ reason: "ineligible_story" }),
    );
  }

  const edit = Schema.decodeResult(GuestHighlightEdit)(input);
  if (Result.isFailure(edit)) {
    return Result.fail(new GuestHighlightRejected({ reason: "invalid_span" }));
  }
  const { start, end, on } = edit.success;
  if (start > end || end >= story.paragraphs.length) {
    return Result.fail(new GuestHighlightRejected({ reason: "invalid_span" }));
  }

  const marks = new Set(story.marks);
  for (let index = start; index <= end; index += 1) {
    if (on) marks.add(index);
    else marks.delete(index);
  }
  return Result.succeed(
    marks.size === story.marks.size ? story : Struct.assign(story, { marks }),
  );
}
