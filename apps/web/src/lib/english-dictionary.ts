import { termOf } from "./lookups";

const dictionary = "/dictionary/english-2026.tsv.gz?v=96973cb3a9fa";
const parts = new Map([
  ["n", "noun"],
  ["v", "verb"],
  ["a", "adjective"],
  ["s", "adjective"],
  ["r", "adverb"],
]);

const reach = 6;

function preferredPart(previous: string | undefined, next: string | undefined) {
  if (!previous) return;
  if (
    /^(i|he|she|it|we|they|you|who|must|to|will|would|can|could|might|shall|may|should)$/u.test(
      previous,
    )
  )
    return "verb";
  if (!next && /^(in|on|with|by|for|at|from|of|under|about)$/u.test(previous))
    return "noun";
  if (
    /^(the|a|an|my|his|her|its|our|their|your)$/u.test(previous) &&
    (!next ||
      /^(has|had|have|are|were|was|is|that|who|which|over|under|at|with|by|for|to|in|of|on|from|or|and)$/u.test(
        next,
      ))
  )
    return "noun";
}

export interface WordMeaning {
  id: string;
  part: string;
  sound: string;
  base: string;
  definition: string;
  score: number;
}

async function downloadWords() {
  const response = await fetch(dictionary, {
    cache: "force-cache",
    credentials: "omit",
    referrerPolicy: "no-referrer",
  });
  if (!response.ok) throw new Error("Dictionary unavailable");
  const file = await response.blob();
  const [first, second] = new Uint8Array(await file.slice(0, 2).arrayBuffer());
  const text =
    first === 31 && second === 139
      ? await new Response(
          file.stream().pipeThrough(new DecompressionStream("gzip")),
        ).text()
      : await file.text();
  if (!text.startsWith('"Open English Wordnet 2026'))
    throw new Error("Unknown dictionary edition");
  return text;
}

let dictionaryText: Promise<string> | undefined;

export async function englishMeanings(
  selection: string,
  sentence = "",
  offset?: number,
): Promise<WordMeaning[]> {
  const selected = selection.replace(/\s+/gu, " ").trim();
  const headword = termOf(selected);
  const term = headword.normalize().toLowerCase().replaceAll("’", "'");
  if (!term || term.length > 200) return [];
  dictionaryText ??= downloadWords().catch((error) => {
    dictionaryText = undefined;
    throw error;
  });
  const words = await dictionaryText;
  const key = `\n${term}\t`;
  let at = words.indexOf(key);
  const nearby = new Map<string, number>();
  let preferred: string | undefined;
  const index =
    offset === undefined
      ? sentence.toLowerCase().indexOf(headword.toLowerCase())
      : offset + selected.indexOf(headword);
  if (
    index >= 0 &&
    sentence.slice(index, index + headword.length).toLowerCase() ===
      headword.toLowerCase()
  ) {
    const before =
      sentence
        .slice(0, index)
        .toLowerCase()
        .match(/\p{L}+/gu) ?? [];
    const after =
      sentence
        .slice(index + headword.length)
        .toLowerCase()
        .match(/\p{L}+/gu) ?? [];
    preferred = preferredPart(before.at(-1), after[0]);
    for (const side of [before.reverse(), after]) {
      for (const [distance, word] of side.slice(0, reach).entries()) {
        if (word === term) break;
        nearby.set(word, Math.max(nearby.get(word) ?? 0, reach - distance));
      }
    }
  }
  const match = (words: string[]) =>
    Math.max(0, ...words.map((word) => nearby.get(word) ?? 0));
  const entries: WordMeaning[] = [];
  while (at !== -1 && words.startsWith(key, at)) {
    const end = words.indexOf("\n", at + key.length);
    if (end === -1) throw new Error("Incomplete dictionary");
    const [id, code, sound, base, definition, clues = ""] = words
      .slice(at + key.length, end)
      .split("\t");
    const part = parts.get(code);
    if (part && definition) {
      const evidence = Math.max(
        0,
        2 * match(clues.split(" ")) - entries.length,
      );
      entries.push({
        id,
        part,
        sound,
        base,
        definition,
        score: evidence + (part === preferred ? 2 * reach + 1 : 0),
      });
    }
    at = end;
  }
  return entries.sort((a, b) => b.score - a.score);
}
