import type { PassageSource } from "./saved-passages";

interface PassageNote {
  _id: string;
  selectedText: string;
  contentPlain: string;
  paragraphIndex?: number;
  occurrence?: number;
  annotationId?: string;
}

/** The passages the reader's own notes quote; replies to margin notes have none of their own. */
export function notePassages(notes: PassageNote[]): PassageSource[] {
  return notes
    .filter(
      (note) =>
        !note.annotationId &&
        note.selectedText.trim() &&
        note.contentPlain.trim(),
    )
    .map((note) => ({
      _id: note._id,
      selection: note.selectedText,
      paragraphIndex: note.paragraphIndex,
      occurrence: note.occurrence,
      marked: true,
    }));
}
