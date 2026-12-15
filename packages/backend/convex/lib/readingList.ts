import { normalizeArticleUrl } from "./articleUrl";

export interface ReadingListEntry {
  url: string;
  title?: string;
  author?: string;
  savedAt?: number;
  archived?: boolean;
  tags?: string[];
  note?: string;
  folder?: string;
}

export const READING_LIST_LIMIT = 50_000;
export const READING_LIST_BATCH = 8;
export const INSTAPAPER_PAGE_SIZE = 100;

export function readingListUrl(raw: string) {
  const normalized = normalizeArticleUrl(raw);
  if (!normalized || normalized.length > 4096) return null;
  const parsed = new URL(raw.trim());
  parsed.hash = "";
  if (parsed.href.length > 4096) return null;
  if (parsed.username || parsed.password || parsed.port) return null;
  for (const name of parsed.searchParams.keys()) {
    if (
      /^(?:access_token|refresh_token|id_token|api_?key|password|signature|x-amz-signature|x-goog-signature|auth_token)$/iu.test(
        name,
      )
    )
      return null;
  }
  const host = parsed.hostname.replace(/\.$/u, "");
  if (
    !host.includes(".") ||
    !/[a-z]$/iu.test(host) ||
    /\.(?:local|localhost|home|internal|lan|onion)$/iu.test(host)
  )
    return null;
  return parsed.href;
}

function field(value: string | undefined, limit: number) {
  return (
    value
      ?.trim()
      .slice(0, limit)
      .replace(/[\uD800-\uDBFF]$/, "") || undefined
  );
}

export function cleanReadingEntry(
  input: ReadingListEntry,
): ReadingListEntry | null {
  const url = readingListUrl(input.url);
  if (!url) return null;
  const tags = new Set<string>();
  for (const value of input.tags ?? []) {
    const tag = field(value, 96);
    if (tag) tags.add(tag);
    if (tags.size === 32) break;
  }
  const savedAt = input.savedAt;
  return {
    url,
    title: field(input.title, 500),
    author: field(input.author, 300),
    note: field(input.note, 12_000),
    folder: field(input.folder, 200),
    savedAt:
      savedAt &&
      Number.isSafeInteger(savedAt) &&
      savedAt > 0 &&
      savedAt <= Date.now()
        ? savedAt
        : undefined,
    archived: input.archived || undefined,
    tags: tags.size ? [...tags] : undefined,
  };
}

export function uniqueReadingList(entries: ReadingListEntry[]) {
  const unique = new Map<string, ReadingListEntry>();
  let skipped = 0;
  let duplicates = 0;
  for (const entry of entries) {
    const clean = cleanReadingEntry(entry);
    if (!clean) {
      skipped++;
      continue;
    }
    const key = normalizeArticleUrl(clean.url) ?? clean.url;
    const prior = unique.get(key);
    if (prior) {
      duplicates++;
      if (Boolean(prior.archived) !== Boolean(clean.archived)) {
        if (prior.archived) unique.set(key, clean);
        continue;
      }
      prior.title ??= clean.title;
      prior.author ??= clean.author;
      prior.folder ??= clean.folder;
      prior.note ??= clean.note;
      prior.savedAt ??= clean.savedAt;
      if (clean.tags)
        prior.tags = [...new Set([...(prior.tags ?? []), ...clean.tags])].slice(
          0,
          32,
        );
      continue;
    }
    unique.set(key, clean);
    if (unique.size > READING_LIST_LIMIT)
      throw new Error("Choose a file with at most 50,000 links.");
  }
  return {
    entries: [...unique.values()].sort(
      (a, b) => (a.savedAt ?? 0) - (b.savedAt ?? 0),
    ),
    skipped,
    duplicates,
  };
}
