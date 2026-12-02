import { z } from "zod";
import {
  type appleBooksBatch,
  plainNoteHtml,
} from "../convex/lib/appleBooksImport";

export const attachedNote = z.object({
  selectedText: z.string(),
  unitIndex: z.number().optional(),
  content: z.string(),
  contentPlain: z.string().optional(),
  createdAt: z.number(),
  updatedAt: z.number(),
});

export function verifyAttachedNotes(
  annotations: z.infer<typeof appleBooksBatch>["annotations"],
  notes: readonly z.infer<typeof attachedNote>[],
) {
  const expected = annotations.filter(({ original }) => original.note?.trim());
  const remaining = [...notes];
  let matched = 0;
  for (const { original, unitIndex } of expected) {
    const date = original.createdAt ?? original.modifiedAt;
    if (!date || !original.note) continue;
    const index = remaining.findIndex(
      (note) =>
        note.selectedText === original.text &&
        note.unitIndex === unitIndex &&
        note.contentPlain === original.note &&
        note.content === plainNoteHtml(original.note) &&
        note.createdAt === Date.parse(date) &&
        note.updatedAt === Date.parse(original.modifiedAt ?? date),
    );
    if (index < 0) continue;
    remaining.splice(index, 1);
    matched++;
  }
  return { matched, complete: matched === expected.length };
}
