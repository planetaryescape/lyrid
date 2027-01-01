import { Context, Effect, Redacted, Schema } from "effect";
import type { GuestStoryDocument } from "../library/LibraryModels";

export const MAX_READER_MAP_PARAGRAPHS = 128;
export const MAX_READER_MAP_UTF16 = 262_144;

export class ReaderMapError extends Schema.TaggedError<
  ReaderMapError,
  { readonly brand: unique symbol }
>()("ReaderMapError", {
  reason: Schema.Literals([
    "unavailable",
    "failed",
    "invalid_response",
    "invalid_request",
    "too_large",
  ]),
}) {}

export class ReaderMapMatcher extends Context.Service<
  ReaderMapMatcher,
  {
    readonly match: (
      query: Redacted.Redacted<string>,
      paragraphs: Redacted.Redacted<ReadonlyArray<ReadonlyArray<string>>>,
    ) => Effect.Effect<ReadonlyArray<boolean>, ReaderMapError>;
  }
>()("ReaderMapMatcher") {}

export const matchReaderParagraphs = Effect.fn(
  "ReaderMap.matchReaderParagraphs",
)(function* (document: GuestStoryDocument, query: string, onlyMarks = false) {
  if (query.length > MAX_READER_MAP_UTF16) {
    return yield* new ReaderMapError({ reason: "too_large" });
  }
  const matcher = yield* ReaderMapMatcher;
  const landmarks = new Set([
    ...document.marks,
    ...Object.keys(document.notes).map(Number),
  ]);
  for (const mark of document.ink?.values() ?? []) {
    for (const paragraph of mark.pieces?.map((piece) => piece.paragraph) ?? [
      mark.paragraph,
    ]) {
      landmarks.add(paragraph);
    }
  }
  const eligible = Array.from(document.paragraphs.entries()).filter(
    ([index]) => !onlyMarks || landmarks.has(index),
  );
  const found: Array<number> = [];
  const protectedQuery = Redacted.make(query);
  let cursor = 0;
  while (cursor < eligible.length) {
    const indices: Array<number> = [];
    const paragraphs: Array<ReadonlyArray<string>> = [];
    let units = query.length;
    for (const [index, paragraph] of eligible.slice(
      cursor,
      cursor + MAX_READER_MAP_PARAGRAPHS,
    )) {
      const note = document.notes[String(index)];
      const size = paragraph.length + (note?.length ?? 0);
      if (query.length + size > MAX_READER_MAP_UTF16) {
        return yield* new ReaderMapError({ reason: "too_large" });
      }
      if (units + size > MAX_READER_MAP_UTF16) break;
      indices.push(index);
      paragraphs.push(note === undefined ? [paragraph] : [paragraph, note]);
      units += size;
    }
    const matches = yield* matcher.match(
      protectedQuery,
      Redacted.make(paragraphs),
    );
    for (const [offset, index] of indices.entries()) {
      if (matches[offset]) found.push(index);
    }
    cursor += indices.length;
  }
  return found;
});

export function readerRowIndex(
  rows: ReadonlyArray<ReadonlyArray<number>>,
  paragraphIndex: number,
): number | undefined {
  const index = rows.findIndex((row) => row.includes(paragraphIndex));
  return index < 0 ? undefined : index;
}
