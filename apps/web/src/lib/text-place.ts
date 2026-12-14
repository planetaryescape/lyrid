const OPENING_WORDS = 12;

export function textProgress(
  content: string,
  passage: string,
  near: number,
): number {
  const words = passage.split(/\s+/).filter(Boolean).slice(0, OPENING_WORDS);
  if (!content || !words.length) return near;
  const opening = new RegExp(
    words
      .map((word) => word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
      .join("\\s+"),
    "g",
  );
  const expected = near * content.length;
  let start: number | null = null;
  for (const match of content.matchAll(opening))
    if (
      start === null ||
      Math.abs(match.index - expected) < Math.abs(start - expected)
    )
      start = match.index;
  return start === null ? near : start / content.length;
}
