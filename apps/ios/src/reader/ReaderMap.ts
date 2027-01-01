import type { GuestStoryDocument } from "../library/LibraryModels";

const foldSearchText = (text: string): string =>
  text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

/**
 * Finds guest paragraphs or own notes using case- and accent-insensitive substrings.
 * Returns ordered paragraph indices, not character offsets. Foundation localized
 * matching differs for some Unicode text, as recorded in ReaderMap.test.ts.
 */
export function matchReaderParagraphs(
  document: GuestStoryDocument,
  query: string,
  onlyMarks = false,
): ReadonlyArray<number> {
  const needle = foldSearchText(query.trim());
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
  const found: Array<number> = [];
  for (const [index, paragraph] of document.paragraphs.entries()) {
    if (onlyMarks && !landmarks.has(index)) continue;
    const note = document.notes[String(index)];
    if (
      needle.length === 0 ||
      foldSearchText(paragraph).includes(needle) ||
      (note !== undefined && foldSearchText(note).includes(needle))
    ) {
      found.push(index);
    }
  }
  return found;
}

export function readerRowIndex(
  rows: ReadonlyArray<ReadonlyArray<number>>,
  paragraphIndex: number,
): number | undefined {
  const index = rows.findIndex((row) => row.includes(paragraphIndex));
  return index < 0 ? undefined : index;
}
