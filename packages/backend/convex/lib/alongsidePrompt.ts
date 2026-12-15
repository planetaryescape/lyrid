export interface SaidNote {
  type: string;
  anchorText: string;
  content: string;
  /** Where the anchor sits in the whole article. */
  start: number;
  end: number;
}

// "Already said" shares the prompt with the section and the reader's context,
// so it is held to a few screens of notes
const MAX_SAID_CHARS = 5_000;
const MAX_SAID_NOTE_CHARS = 280;

/** The notes the margin already has on a section, newest context last, within a character budget. */
export function alreadySaid(
  notes: readonly SaidNote[],
  section: { start: number; end: number },
): SaidNote[] {
  const inSection = notes
    .filter((n) => n.start < section.end && n.end > section.start)
    .sort((a, b) => a.start - b.start);
  const kept: SaidNote[] = [];
  let used = 0;
  for (const note of inSection) {
    used +=
      Math.min(note.content.length, MAX_SAID_NOTE_CHARS) +
      note.anchorText.length;
    if (used > MAX_SAID_CHARS) break;
    kept.push(note);
  }
  return kept;
}

export function formatUtcDate(timestamp: number): string {
  return new Date(timestamp).toLocaleDateString("en-GB", {
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  });
}

export function formatSaidNotes(
  said: readonly { type: string; anchorText: string; content: string }[],
): string {
  return said.length
    ? said
        .map(
          (n) =>
            `- On "${n.anchorText}" (${n.type}): ${n.content.slice(0, MAX_SAID_NOTE_CHARS)}`,
        )
        .join("\n")
    : "Nothing yet.";
}
