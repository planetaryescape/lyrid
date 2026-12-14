// A long outline is shown around the unit being read, not in full
const OUTLINE_WINDOW = 40;

/**
 * What the model is told about the book around the unit it reads (D-DES-054):
 * the outline near it and any summary, as background. The unit's own text is
 * the only text it may anchor a note to.
 */
export function bookBackground(input: {
  bookTitle: string;
  unitIndex: number;
  outline: readonly { title: string }[];
  summary: { thesis?: string; gist: string } | null;
}): string {
  const from = Math.max(0, input.unitIndex - OUTLINE_WINDOW);
  const to = Math.min(input.outline.length, input.unitIndex + OUTLINE_WINDOW);
  const lines = input.outline
    .slice(from, to)
    .map((unit, i) => `${from + i + 1}. ${unit.title}`);
  return [
    "## This text is one part of a longer work",
    `It is part ${input.unitIndex + 1} of ${input.outline.length} of "${input.bookTitle}". Only this part is given above; write notes about this part and anchor them only to its text.`,
    input.summary
      ? `What is known of the work so far: ${[input.summary.thesis, input.summary.gist].filter(Boolean).join(" ")}`
      : "",
    "Outline:",
    ...(from > 0 ? ["…"] : []),
    ...lines,
    ...(to < input.outline.length ? ["…"] : []),
  ]
    .filter(Boolean)
    .join("\n");
}
