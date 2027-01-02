export interface SpokenVoice {
  readonly id: string;
  readonly name: string;
  readonly detail: string;
}

export function curateVoices(
  voices: ReadonlyArray<SpokenVoice>,
  query: string,
): ReadonlyArray<SpokenVoice> {
  const seen = new Set<string>();
  const unique = voices.filter((item) => {
    if (seen.has(item.id)) return false;
    seen.add(item.id);
    return true;
  });
  const needle = query.trim().toLowerCase();
  if (needle.length === 0) return unique;
  return unique.filter((item) =>
    `${item.name} ${item.detail}`.toLowerCase().includes(needle),
  );
}
