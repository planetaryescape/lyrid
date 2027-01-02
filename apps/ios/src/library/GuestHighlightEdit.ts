import { Result, Schema, Struct } from "effect";
import type { Story } from "../story/StoryCodec";
import type { PassageInk } from "../story/StoryParts";
import { NonNegativeInt, SwiftUuid } from "../story/SwiftPrimitives";
import { HighlightKind, isHighlightColor } from "../reader/HighlightPalette";
import { isValidUtf16Range } from "../reader/ParagraphView";

export const GuestHighlightEdit = Schema.Struct({
  start: NonNegativeInt,
  end: NonNegativeInt,
  on: Schema.Boolean,
});
export interface GuestHighlightEdit extends Schema.Schema.Type<
  typeof GuestHighlightEdit
> {}

export const GuestMarkEdit = Schema.Struct({
  paragraphIndex: NonNegativeInt,
  start: NonNegativeInt,
  length: NonNegativeInt,
  kind: HighlightKind,
  color: Schema.String,
});
export interface GuestMarkEdit extends Schema.Schema.Type<
  typeof GuestMarkEdit
> {}

export const GuestMarkRemoval = Schema.Struct({
  paragraphIndex: NonNegativeInt,
  start: NonNegativeInt,
  length: NonNegativeInt,
  kind: HighlightKind,
});
export interface GuestMarkRemoval extends Schema.Schema.Type<
  typeof GuestMarkRemoval
> {}

export class GuestHighlightRejected extends Schema.TaggedError<
  GuestHighlightRejected,
  { readonly brand: unique symbol }
>()("GuestHighlightRejected", {
  reason: Schema.Literals(["ineligible_story", "invalid_span"]),
}) {}

const isEligibleGuest = (story: Story) =>
  story.accountID === undefined &&
  story.scripture === undefined &&
  story.remoteID === undefined &&
  story.bookPart === undefined &&
  story.sync === undefined &&
  story.pageSource === undefined &&
  story.stamp === undefined &&
  story.feed === undefined &&
  story.parted !== true;

const newUuid = () =>
  "xxxxxxxx-xxxx-4xxx-8xxx-xxxxxxxxxxxx".replace(/x/g, () =>
    Math.floor(Math.random() * 16)
      .toString(16)
      .toUpperCase(),
  );

const decodeGuestEdit = <A>(
  story: Story,
  schema: Schema.Codec<A, unknown>,
  input: unknown,
): Result.Result<A, GuestHighlightRejected> => {
  if (!isEligibleGuest(story)) {
    return Result.fail(
      new GuestHighlightRejected({ reason: "ineligible_story" }),
    );
  }
  const edit = Schema.decodeResult(schema)(input);
  return Result.isFailure(edit)
    ? Result.fail(new GuestHighlightRejected({ reason: "invalid_span" }))
    : Result.succeed(edit.success);
};

const guestMarkText = (
  story: Story,
  paragraphIndex: number,
  start: number,
  length: number,
): string | undefined => {
  const paragraph = story.paragraphs[paragraphIndex];
  return paragraph !== undefined &&
    length > 0 &&
    isValidUtf16Range(paragraph, start, length)
    ? paragraph.slice(start, start + length)
    : undefined;
};

export function guestMarkRange(
  mark: PassageInk,
  paragraphIndex: number,
):
  | {
      readonly paragraph: number;
      readonly offset: number;
      readonly length: number;
    }
  | undefined {
  if (mark.pieces !== undefined) {
    return mark.pieces.find((piece) => piece.paragraph === paragraphIndex);
  }
  if (mark.paragraph !== paragraphIndex) return undefined;
  return {
    paragraph: paragraphIndex,
    offset: mark.offset,
    length: mark.text.length,
  };
}

const overlaps = (
  leftStart: number,
  leftLength: number,
  rightStart: number,
  rightLength: number,
) =>
  leftStart < rightStart + rightLength && rightStart < leftStart + leftLength;

export function guestMarksInRange(
  ink: ReadonlyMap<SwiftUuid, PassageInk> | undefined,
  paragraphIndex: number,
  start: number,
  length: number,
  kind?: HighlightKind,
): ReadonlyArray<PassageInk> {
  if (ink === undefined || length <= 0) return [];
  const found: Array<PassageInk> = [];
  for (const mark of ink.values()) {
    if (mark.imported) continue;
    if (kind !== undefined && mark.kind !== kind) continue;
    const range = guestMarkRange(mark, paragraphIndex);
    if (range === undefined) continue;
    if (overlaps(range.offset, range.length, start, length)) found.push(mark);
  }
  return found;
}

export function setGuestParagraphHighlight(
  story: Story,
  input: GuestHighlightEdit,
): Result.Result<Story, GuestHighlightRejected> {
  const edit = decodeGuestEdit(story, GuestHighlightEdit, input);
  if (Result.isFailure(edit)) return Result.fail(edit.failure);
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

export function applyGuestMark(
  story: Story,
  input: GuestMarkEdit,
): Result.Result<Story, GuestHighlightRejected> {
  const edit = decodeGuestEdit(story, GuestMarkEdit, input);
  if (Result.isFailure(edit)) return Result.fail(edit.failure);
  const { paragraphIndex, start, length, kind, color } = edit.success;
  const text = guestMarkText(story, paragraphIndex, start, length);
  if (text === undefined || !isHighlightColor(kind, color)) {
    return Result.fail(new GuestHighlightRejected({ reason: "invalid_span" }));
  }
  const ink = story.ink;
  for (const mark of ink?.values() ?? []) {
    if (
      mark.imported ||
      mark.pieces !== undefined ||
      mark.paragraph !== paragraphIndex ||
      mark.offset !== start ||
      mark.text !== text ||
      mark.kind !== kind
    ) {
      continue;
    }
    if (mark.color === color) return Result.succeed(story);
    const next = new Map(ink);
    next.set(mark.id, { ...mark, color });
    return Result.succeed(Struct.assign(story, { ink: next }));
  }
  const id = SwiftUuid.make(newUuid());
  const mark: PassageInk = {
    id,
    paragraph: paragraphIndex,
    text,
    offset: start,
    kind,
    color,
    imported: false,
  };
  const next = new Map<SwiftUuid, PassageInk>(ink ?? []);
  next.set(id, mark);
  return Result.succeed(Struct.assign(story, { ink: next }));
}

export function removeGuestMark(
  story: Story,
  input: GuestMarkRemoval,
): Result.Result<Story, GuestHighlightRejected> {
  const edit = decodeGuestEdit(story, GuestMarkRemoval, input);
  if (Result.isFailure(edit)) return Result.fail(edit.failure);
  const { paragraphIndex, start, length, kind } = edit.success;
  if (guestMarkText(story, paragraphIndex, start, length) === undefined) {
    return Result.fail(new GuestHighlightRejected({ reason: "invalid_span" }));
  }
  const ink = story.ink;
  if (ink === undefined) return Result.succeed(story);
  const next = new Map(ink);
  let changed = false;
  for (const mark of guestMarksInRange(
    ink,
    paragraphIndex,
    start,
    length,
    kind,
  )) {
    next.delete(mark.id);
    changed = true;
  }
  return Result.succeed(changed ? Struct.assign(story, { ink: next }) : story);
}
