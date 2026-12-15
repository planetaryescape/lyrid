const tokens = (text: string) =>
  new Set(text.toLowerCase().match(/[a-z]{4,}/gu));

export function buildClues(
  lines: string[],
  forms: ReadonlyMap<string, string | null>,
) {
  const frequency = new Map<string, number>();
  for (const line of lines) {
    for (const word of tokens(line))
      frequency.set(word, (frequency.get(word) ?? 0) + 1);
  }

  const counts = new Map(frequency);
  const minimum = 4;
  for (const [word, count] of frequency) {
    if (count < minimum || count > lines.length / 200) frequency.delete(word);
  }
  const neighbours = new Map<string, Map<string, number>>();
  for (const line of lines) {
    const words = [...tokens(line)];
    for (const [index, word] of words.entries()) {
      if (!frequency.has(word)) continue;
      const counts = neighbours.get(word) ?? new Map<string, number>();
      neighbours.set(word, counts);
      for (const other of words.slice(Math.max(0, index - 6), index + 7)) {
        if (other !== word && frequency.has(other))
          counts.set(other, (counts.get(other) ?? 0) + 1);
      }
    }
  }

  const strongest = new Map<string, string>();
  for (const [word, counts] of neighbours) {
    for (const [other, count] of counts) {
      const expected =
        ((frequency.get(word) ?? 0) * (frequency.get(other) ?? 0)) /
        lines.length;
      if (count < minimum || count < expected * 8) counts.delete(other);
    }
    const [first, second] = [...counts].sort((a, b) => b[1] - a[1]);
    if (first && first[1] > (second?.[1] ?? 0)) strongest.set(word, first[0]);
  }

  return (definition: string, usage: string) => {
    const original = tokens(definition);
    const terms = new Set(original);
    for (const word of original) {
      const lemma = forms.get(word);
      if (lemma) terms.add(lemma);
    }
    const found = new Set<string>();
    const shared = new Set<string>();
    for (const word of terms) {
      for (const neighbour of neighbours.get(word)?.keys() ?? []) {
        const inflection =
          !original.has(word) && strongest.get(neighbour) === word;
        if ((found.has(neighbour) || inflection) && !terms.has(neighbour))
          shared.add(neighbour);
        found.add(neighbour);
      }
    }
    for (const word of tokens(usage)) {
      if ((counts.get(word) ?? 0) > lines.length / 500) continue;
      shared.add(word);
      if (word.endsWith("ed") && counts.has(word.slice(0, -2)))
        shared.add(word.slice(0, -2));
    }
    for (const word of terms) {
      shared.add(word);
      if (word.endsWith("s") && counts.has(word.slice(0, -1)))
        shared.add(word.slice(0, -1));
    }
    return [...shared]
      .filter((word) => (counts.get(word) ?? 0) < lines.length / 100)
      .join(" ");
  };
}
