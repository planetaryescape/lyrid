import type { Reading, ReadingNote } from "@lyrid/capture/reading";
import type { AnchoredItem } from "../bridge";
import { kindOf } from "./kinds";

export type FrameSyncMessage =
  | { type: "reading"; reading: Reading }
  | { type: "tops"; tops: Record<string, number | null> }
  | { type: "open"; id: string }
  | { type: "refetch" }
  | { type: "joined" }
  | { type: "deleting"; noteId: string; on: boolean }
  | { type: "saved"; note: ReadingNote }
  | { type: "writing"; busy: boolean };

export function channelName(articleId: string, tabId?: number): string {
  return tabId !== undefined
    ? `lyrid-reading:${tabId}:${articleId}`
    : `lyrid-reading:${articleId}`;
}

export function standaloneNotes(reading: Reading) {
  const shown = new Set(reading.margin.notes.map((note) => note.id));
  return reading.notes.filter(
    (note) => !note.marginNoteId || !shown.has(note.marginNoteId),
  );
}

export function buildAnchoredItems(reading: Reading): AnchoredItem[] {
  const items: AnchoredItem[] = [];
  for (const mark of reading.marks) {
    items.push({
      id: `mark:${mark.id}`,
      anchor: mark.anchor,
      look: { kind: "mark", mark: mark.kind, color: mark.color },
    });
  }
  for (const note of reading.margin.notes) {
    items.push({
      id: `margin:${note.id}`,
      anchor: note.anchor,
      look: {
        kind: "margin",
        family: kindOf(note.kind)?.family ?? "connection",
      },
    });
  }
  for (const note of standaloneNotes(reading)) {
    if (!note.anchor) continue;
    items.push({
      id: `note:${note.id}`,
      anchor: note.anchor,
      look: { kind: "note" },
    });
  }
  for (const kept of reading.kept) {
    if (!kept.anchor) continue;
    items.push({
      id: `kept:${kept.id}`,
      anchor: kept.anchor,
      look: { kind: "answer" },
    });
  }
  return items;
}
