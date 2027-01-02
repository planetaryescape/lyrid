const AROUND = /^[\s.,;:!?"'“”‘’()[\]{}]+|[\s.,;:!?"'“”‘’()[\]{}]+$/g;

const squash = (text: string) => text.replace(/\s+/g, " ").trim();

function occurrences(word: string, text: string, before: number) {
  const haystack = text.toLowerCase();
  const needle = word.toLowerCase();
  let count = 0;
  let at = haystack.indexOf(needle);
  while (at >= 0 && at < before) {
    count += 1;
    at = haystack.indexOf(needle, at + 1);
  }
  return count;
}

function around(text: string, offset: number, limit: number) {
  if (text.length <= limit) return { part: text, start: 0 };
  const room = limit - 2;
  const start = Math.min(
    Math.max(0, offset - Math.floor(room / 4)),
    text.length - room,
  );
  const part = `${start > 0 ? "…" : ""}${text.slice(start, start + room)}${
    start + room < text.length ? "…" : ""
  }`;
  return { part, start };
}

function sentences(text: string) {
  const ranges: Array<{ start: number; end: number }> = [];
  const pattern = /[^.!?…]+(?:[.!?…]+["'”’)\]]*|$)\s*/g;
  for (const match of text.matchAll(pattern))
    ranges.push({ start: match.index, end: match.index + match[0].length });
  return ranges;
}

export function passageWords(paragraph: string) {
  return Array.from(squash(paragraph).matchAll(/\S+/g), (match) => ({
    word: match[0],
    offset: match.index,
  }));
}

export function definitionContext(
  paragraph: string,
  selection: string,
  after = 0,
) {
  const word = squash(selection.replace(AROUND, ""));
  if (word === "" || word.length > 200) return null;
  const text = squash(paragraph);
  const at = text.toLowerCase().indexOf(word.toLowerCase(), after);
  if (at < 0) return null;
  const end = at + word.length;
  const ranges = sentences(text);
  const from = ranges.find((range) => at >= range.start && at < range.end);
  const to = ranges.find((range) => end > range.start && end <= range.end);
  const start = from?.start ?? 0;
  const usage = text.slice(start, Math.max(to?.end ?? text.length, end));
  const excerpt = around(text, at, 20_000);
  const line = around(usage, at - start, 2_000);
  const leading = line.part.length - line.part.trimStart().length;
  const offset = Math.max(
    0,
    at - start - line.start + (line.start > 0 ? 1 : 0) - leading,
  );
  return {
    word,
    sentence: line.part.trim(),
    offset,
    occurrence: occurrences(word, text, at),
    excerpt: excerpt.part,
    contextOccurrence: occurrences(
      word,
      excerpt.part,
      at - excerpt.start + (excerpt.start > 0 ? 1 : 0),
    ),
  };
}

export function definitionSense(answer: string) {
  const first = answer.trim().split("\n\n")[0] ?? "";
  const plain = squash(
    first
      .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
      .replace(/[*`]|¶\s?\d+(?:\s*[–-]\s*\d+)?/g, ""),
  );
  return plain.slice(0, sentences(plain)[0]?.end).trim();
}
