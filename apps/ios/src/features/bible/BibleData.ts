export interface BibleBook {
  readonly id: string;
  readonly name: string;
  readonly chapters: number;
  readonly testament: "old" | "new";
}

export interface ParsedBibleReference {
  readonly bookId: string;
  readonly bookName: string;
  readonly chapter: number;
  readonly endChapter: number;
  readonly verse: number | null;
  readonly endVerse: number | null;
  readonly reference: string;
  readonly passageId: string;
}

export interface ParsedVerse {
  readonly id: string;
  readonly verseId: string;
  readonly chapter: number;
  readonly verse: number;
  readonly label: string;
  readonly text: string;
  readonly webText?: string;
  readonly heading: string | null;
  readonly notes: ReadonlyArray<string>;
  readonly paragraphIndex: number;
}

export interface EditionVerse {
  readonly places: ReadonlyArray<string>;
  readonly heading: string | null;
  readonly text: string;
  readonly notes: ReadonlyArray<string>;
}

export interface StarterPassage {
  readonly reference: string;
  readonly topic: string;
  readonly minutes: number;
}

const RAW_BOOKS: ReadonlyArray<
  readonly [string, string, number, "old" | "new"]
> = [
  ["GEN", "Genesis", 50, "old"],
  ["EXO", "Exodus", 40, "old"],
  ["LEV", "Leviticus", 27, "old"],
  ["NUM", "Numbers", 36, "old"],
  ["DEU", "Deuteronomy", 34, "old"],
  ["JOS", "Joshua", 24, "old"],
  ["JDG", "Judges", 21, "old"],
  ["RUT", "Ruth", 4, "old"],
  ["1SA", "1 Samuel", 31, "old"],
  ["2SA", "2 Samuel", 24, "old"],
  ["1KI", "1 Kings", 22, "old"],
  ["2KI", "2 Kings", 25, "old"],
  ["1CH", "1 Chronicles", 29, "old"],
  ["2CH", "2 Chronicles", 36, "old"],
  ["EZR", "Ezra", 10, "old"],
  ["NEH", "Nehemiah", 13, "old"],
  ["EST", "Esther", 10, "old"],
  ["JOB", "Job", 42, "old"],
  ["PSA", "Psalms", 150, "old"],
  ["PRO", "Proverbs", 31, "old"],
  ["ECC", "Ecclesiastes", 12, "old"],
  ["SNG", "Song of Solomon", 8, "old"],
  ["ISA", "Isaiah", 66, "old"],
  ["JER", "Jeremiah", 52, "old"],
  ["LAM", "Lamentations", 5, "old"],
  ["EZK", "Ezekiel", 48, "old"],
  ["DAN", "Daniel", 12, "old"],
  ["HOS", "Hosea", 14, "old"],
  ["JOL", "Joel", 3, "old"],
  ["AMO", "Amos", 9, "old"],
  ["OBA", "Obadiah", 1, "old"],
  ["JON", "Jonah", 4, "old"],
  ["MIC", "Micah", 7, "old"],
  ["NAM", "Nahum", 3, "old"],
  ["HAB", "Habakkuk", 3, "old"],
  ["ZEP", "Zephaniah", 3, "old"],
  ["HAG", "Haggai", 2, "old"],
  ["ZEC", "Zechariah", 14, "old"],
  ["MAL", "Malachi", 4, "old"],
  ["MAT", "Matthew", 28, "new"],
  ["MRK", "Mark", 16, "new"],
  ["LUK", "Luke", 24, "new"],
  ["JHN", "John", 21, "new"],
  ["ACT", "Acts", 28, "new"],
  ["ROM", "Romans", 16, "new"],
  ["1CO", "1 Corinthians", 16, "new"],
  ["2CO", "2 Corinthians", 13, "new"],
  ["GAL", "Galatians", 6, "new"],
  ["EPH", "Ephesians", 6, "new"],
  ["PHP", "Philippians", 4, "new"],
  ["COL", "Colossians", 4, "new"],
  ["1TH", "1 Thessalonians", 5, "new"],
  ["2TH", "2 Thessalonians", 3, "new"],
  ["1TI", "1 Timothy", 6, "new"],
  ["2TI", "2 Timothy", 4, "new"],
  ["TIT", "Titus", 3, "new"],
  ["PHM", "Philemon", 1, "new"],
  ["HEB", "Hebrews", 13, "new"],
  ["JAS", "James", 5, "new"],
  ["1PE", "1 Peter", 5, "new"],
  ["2PE", "2 Peter", 3, "new"],
  ["1JN", "1 John", 5, "new"],
  ["2JN", "2 John", 1, "new"],
  ["3JN", "3 John", 1, "new"],
  ["JUD", "Jude", 1, "new"],
  ["REV", "Revelation", 22, "new"],
];

export const BIBLE_BOOKS: ReadonlyArray<BibleBook> = RAW_BOOKS.map(
  ([id, name, chapters, testament]) => ({ id, name, chapters, testament }),
);

export const MOBILE_EDITIONS: Readonly<Record<number, string>> = {
  3034: "BSB",
  2692: "NASB 2020",
  100: "NASB 1995",
  1588: "AMP",
  89: "LBLA",
  103: "NBLA",
};

export const STARTER_PASSAGES: ReadonlyArray<StarterPassage> = [
  { reference: "Psalms 23", topic: "Rest and trust", minutes: 1 },
  { reference: "John 3", topic: "Born again and light", minutes: 4 },
  { reference: "Romans 8", topic: "Hope and belonging", minutes: 6 },
  { reference: "Philippians 4", topic: "Peace in hard times", minutes: 3 },
  { reference: "James 1", topic: "Wisdom through trials", minutes: 4 },
  { reference: "Genesis 1", topic: "Creation", minutes: 4 },
];

export const STUDY_VERSE_LIMIT = 40;

export function editionShortName(id: number, title: string): string {
  const known = MOBILE_EDITIONS[id];
  if (known !== undefined) return known;
  return title
    .split(/\s+/)
    .map((word) => word[0] ?? "")
    .join("");
}

const LANGUAGE_NAMES: Readonly<Record<string, string>> = {
  en: "English",
  es: "Spanish",
  fr: "French",
  de: "German",
  pt: "Portuguese",
  it: "Italian",
  nl: "Dutch",
  ko: "Korean",
  zh: "Chinese",
  ja: "Japanese",
  ar: "Arabic",
  ru: "Russian",
  he: "Hebrew",
  el: "Greek",
  la: "Latin",
};

export function languageName(code: string): string {
  const trimmed = code.trim();
  if (trimmed.length === 0) return "All languages";
  const lower = trimmed.toLowerCase();
  const known = LANGUAGE_NAMES[lower];
  if (known !== undefined) return known;
  try {
    if (typeof Intl.DisplayNames === "function") {
      const names = new Intl.DisplayNames(["en"], { type: "language" });
      const label = names.of(trimmed);
      if (label !== undefined && label.length > 0) return label;
    }
  } catch {}
  return trimmed;
}

export function editionMatches(
  edition: {
    readonly id: number;
    readonly title: string;
    readonly shortName: string;
    readonly language: string;
  },
  phrase: string,
  languageTag: string,
): boolean {
  const term = phrase.trim().toLowerCase();
  if (languageTag.length > 0 && edition.language !== languageTag) {
    return false;
  }
  if (term.length === 0) return true;
  const haystack =
    `${edition.shortName} ${edition.title} ${edition.language} ${edition.id}`.toLowerCase();
  return haystack.includes(term);
}

export function findBookById(bookId: string): BibleBook | undefined {
  return BIBLE_BOOKS.find((book) => book.id === bookId);
}

function foldBookName(text: string): string {
  return text.toLowerCase().replace(/[.\s]/g, "");
}

function singleLetters(text: string): string {
  return text.replace(/([a-z])\1+/g, "$1");
}

function nearBookName(a: string, b: string): boolean {
  const aNum = /^[1-3]/.exec(a)?.[0];
  const bNum = /^[1-3]/.exec(b)?.[0];
  if (aNum !== bNum) return false;
  if (singleLetters(a) === singleLetters(b)) return true;
  if (Math.abs(a.length - b.length) > 1) return false;
  if (a.length !== b.length) {
    const short = a.length < b.length ? a : b;
    const long = a.length < b.length ? b : a;
    for (let i = 0; i < long.length; i++) {
      if (long.slice(0, i) + long.slice(i + 1) === short) return true;
    }
    return false;
  }
  const diffs: number[] = [];
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) diffs.push(i);
  }
  if (diffs.length === 1) return true;
  const firstDiff = diffs[0];
  const secondDiff = diffs[1];
  return (
    diffs.length === 2 &&
    firstDiff !== undefined &&
    secondDiff !== undefined &&
    secondDiff === firstDiff + 1 &&
    a[firstDiff] === b[secondDiff] &&
    a[secondDiff] === b[firstDiff]
  );
}

const BOOK_ALIASES = new Map([
  ["psalm", "psalms"],
  ["songofsongs", "songofsolomon"],
]);

function matchBook(rawName: string): BibleBook | undefined {
  const folded = foldBookName(rawName);
  const wanted = BOOK_ALIASES.get(folded) ?? folded;
  const exact = BIBLE_BOOKS.find(
    (book) =>
      foldBookName(book.name) === wanted || book.id.toLowerCase() === wanted,
  );
  if (exact !== undefined) return exact;
  if (wanted.length < 5) return undefined;
  const near = BIBLE_BOOKS.filter((book) =>
    nearBookName(wanted, foldBookName(book.name)),
  );
  return near.length === 1 ? near[0] : undefined;
}

function referenceSuffix(
  chapter: number,
  endChapter: number,
  verse: number | null,
  endVerse: number | null,
): string {
  if (verse === null) {
    return endChapter !== chapter ? `-${endChapter}` : "";
  }
  return endVerse !== null && endVerse !== verse
    ? `:${verse}-${endVerse}`
    : `:${verse}`;
}

export function parseBibleReference(
  input: string,
): ParsedBibleReference | null {
  const trimmed = input.trim();
  if (trimmed.length === 0 || trimmed.length > 160) return null;
  const match =
    /^([1-3]?\s*[a-z][a-z .]*?)\s*(\d{1,3})(?::(\d{1,3})(?:\s*[-–]\s*(\d{1,3}))?|\s*[-–]\s*(\d{1,3}))?$/i.exec(
      trimmed,
    );
  if (!match) return null;
  const book = matchBook(match[1] ?? "");
  if (book === undefined) return null;
  const chapter = Number(match[2]);
  const endChapter = match[5] ? Number(match[5]) : chapter;
  const verse = match[3] ? Number(match[3]) : null;
  const endVerse = match[4] ? Number(match[4]) : verse;
  if (
    chapter < 1 ||
    endChapter < chapter ||
    endChapter > book.chapters ||
    endChapter - chapter > 2
  ) {
    return null;
  }
  if (
    verse !== null &&
    (verse < 1 || endVerse === null || endVerse < verse || endVerse > 176)
  ) {
    return null;
  }
  const suffix = referenceSuffix(chapter, endChapter, verse, endVerse);
  const startKey = `${book.id}.${chapter}${verse !== null ? `.${verse}` : ""}`;
  const endKey = `${book.id}.${endChapter}${endVerse !== null ? `.${endVerse}` : ""}`;
  return {
    bookId: book.id,
    bookName: book.name,
    chapter,
    endChapter,
    verse,
    endVerse,
    reference: `${book.name} ${chapter}${suffix}`,
    passageId: startKey === endKey ? startKey : `${startKey}-${endKey}`,
  };
}

export function adjacentChapters(reference: string): {
  readonly previous: string | null;
  readonly next: string | null;
} {
  const parsed = parseBibleReference(reference);
  if (parsed === null) return { previous: null, next: null };
  const bookIndex = BIBLE_BOOKS.findIndex((book) => book.id === parsed.bookId);
  if (bookIndex < 0) return { previous: null, next: null };
  const current = BIBLE_BOOKS[bookIndex];
  if (current === undefined) return { previous: null, next: null };
  const earlierBook = bookIndex > 0 ? BIBLE_BOOKS[bookIndex - 1] : undefined;
  const laterBook =
    bookIndex + 1 < BIBLE_BOOKS.length ? BIBLE_BOOKS[bookIndex + 1] : undefined;
  const acrossBooks = {
    previous:
      earlierBook === undefined
        ? null
        : `${earlierBook.name} ${earlierBook.chapters}`,
    next: laterBook === undefined ? null : `${laterBook.name} 1`,
  };
  return {
    previous:
      parsed.chapter > 1
        ? `${current.name} ${parsed.chapter - 1}`
        : acrossBooks.previous,
    next:
      parsed.endChapter < current.chapters
        ? `${current.name} ${parsed.endChapter + 1}`
        : acrossBooks.next,
  };
}

export function parseReferenceFromKey(key: string): string | null {
  const match =
    /^([1-3]?[A-Z]{2,3})\.(\d+)(?:\.(\d+))?(?:-([1-3]?[A-Z]{2,3})\.(\d+)(?:\.(\d+))?)?$/.exec(
      key,
    );
  const bookCode = match?.[1];
  if (!match || bookCode === undefined) return null;
  const book = findBookById(bookCode);
  if (book === undefined) return null;
  const chapter = match[2];
  const startVerse = match[3];
  const endChapter = match[5];
  const endVerse = match[6];
  if (startVerse) {
    return `${book.name} ${chapter}:${startVerse}${endVerse && endVerse !== startVerse ? `-${endVerse}` : ""}`;
  }
  return `${book.name} ${chapter}${endChapter && endChapter !== chapter ? `-${endChapter}` : ""}`;
}

export function parseWebVerses(
  content: string,
  bookId: string,
): ReadonlyArray<ParsedVerse> {
  const paragraphs = content.split(/\n\s*\n/);
  const verses: ParsedVerse[] = [];
  for (let i = 0; i < paragraphs.length; i++) {
    const paragraph = paragraphs[i];
    if (paragraph === undefined) continue;
    const raw = paragraph.trim();
    const match = /^(\d{1,3}):(\d{1,3})\s+([\s\S]+)$/.exec(raw);
    const bodyText = match?.[3];
    if (!match || bodyText === undefined) continue;
    const chapter = Number(match[1]);
    const verse = Number(match[2]);
    const text = bodyText.replace(/\s+/g, " ").trim();
    const verseId = `${bookId}.${chapter}.${verse}`;
    verses.push({
      id: `${chapter}.${verse}`,
      verseId,
      chapter,
      verse,
      label: `${chapter}:${verse}`,
      text,
      heading: null,
      notes: [],
      paragraphIndex: i,
    });
  }
  return verses;
}

function decodeHtmlEntities(text: string): string {
  return text
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&#x([0-9a-f]+);/gi, (_, hex: string) =>
      String.fromCodePoint(Number.parseInt(hex, 16)),
    )
    .replace(/&#(\d+);/g, (_, dec: string) =>
      String.fromCodePoint(Number.parseInt(dec, 10)),
    );
}

function cleanWhitespace(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

const HEADING_TAGS = new Set([
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "s1",
  "s2",
  "s3",
  "ms",
  "ms1",
  "ms2",
  "mt",
  "mt1",
  "mt2",
  "d",
  "sp",
  "r",
  "mr",
  "cl",
]);

const HEADING_CLASSES = new Set([
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "s",
  "s1",
  "s2",
  "s3",
  "ms",
  "ms1",
  "ms2",
  "mt",
  "mt1",
  "mt2",
  "d",
  "sp",
  "r",
  "mr",
  "cl",
]);

const BLOCK_TAGS = new Set([
  "p",
  "div",
  "li",
  "blockquote",
  "section",
  "article",
  "br",
]);

function readAttr(attrs: string, name: string): string {
  const quoted = new RegExp(
    `\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`,
    "i",
  ).exec(attrs);
  if (!quoted) return "";
  return quoted[1] ?? quoted[2] ?? "";
}

function hasAttr(attrs: string, name: string): boolean {
  return new RegExp(`\\b${name}(?:\\s*=|\\s|$)`, "i").test(attrs);
}

export function parseEditionVerses(
  html: string,
  reference: string,
): ReadonlyArray<EditionVerse> {
  const parsed = parseBibleReference(reference);
  if (parsed === null) return [];
  const book = parsed.bookId;
  let chapter = parsed.chapter;
  let lastNumber = 0;
  const verses: EditionVerse[] = [];
  let activePlaces: ReadonlyArray<string> | null = null;
  let buffer = "";
  let footnote = "";
  let footnotes: string[] = [];
  let heading = "";
  let skipping = 0;
  let titling = 0;
  let noting = 0;

  interface TagFrame {
    readonly tag: string;
    readonly isNote: boolean;
    readonly isHeading: boolean;
    readonly isLabel: boolean;
    readonly isBlock: boolean;
  }
  const stack: TagFrame[] = [];

  const newline = () => {
    if (
      noting === 0 &&
      titling === 0 &&
      buffer.length > 0 &&
      !buffer.endsWith("\n")
    ) {
      buffer += "\n";
    }
  };

  const commit = () => {
    const text = buffer
      .split("\n")
      .map(cleanWhitespace)
      .filter((line) => line.length > 0)
      .join("\n");
    if (activePlaces !== null) {
      const prev = verses[verses.length - 1];
      if (
        prev !== undefined &&
        prev.places.length === activePlaces.length &&
        prev.places.every((item, idx) => item === activePlaces?.[idx])
      ) {
        verses[verses.length - 1] = {
          ...prev,
          text: text.length > 0 ? `${prev.text}\n${text}` : prev.text,
          notes: [...prev.notes, ...footnotes],
        };
        footnotes = [];
      } else if (text.length > 0) {
        const cleanHeading = cleanWhitespace(heading);
        verses.push({
          places: activePlaces,
          heading: cleanHeading.length > 0 ? cleanHeading : null,
          text,
          notes: footnotes,
        });
        heading = "";
        footnotes = [];
      }
    }
    buffer = "";
  };

  const startPlaces = (places: ReadonlyArray<string>) => {
    if (
      activePlaces !== null &&
      activePlaces.length === places.length &&
      activePlaces.every((item, idx) => item === places[idx])
    ) {
      return;
    }
    commit();
    activePlaces = places;
  };

  const tokenRegex = /<(\/)?([a-zA-Z0-9-]+)([^>]*)>|([^<]+)/g;
  let token = tokenRegex.exec(html);
  while (token !== null) {
    const closing = token[1] === "/";
    const tag = (token[2] ?? "").toLowerCase();
    const attrs = token[3] ?? "";
    const textPart = token[4];
    if (textPart !== undefined) {
      const decoded = decodeHtmlEntities(textPart);
      if (noting > 0) {
        footnote += decoded;
      } else if (titling > 0) {
        heading += decoded;
      } else if (skipping === 0 && activePlaces !== null) {
        buffer += decoded;
      }
    } else if (closing) {
      for (let i = stack.length - 1; i >= 0; i--) {
        const frame = stack[i];
        if (frame !== undefined && frame.tag === tag) {
          stack.splice(i, 1);
          if (frame.isLabel) skipping = Math.max(0, skipping - 1);
          if (frame.isHeading) {
            titling = Math.max(0, titling - 1);
            heading += " ";
          }
          if (frame.isNote) {
            noting = Math.max(0, noting - 1);
            if (noting === 0) {
              const cleaned = cleanWhitespace(footnote);
              if (cleaned.length > 0) footnotes.push(cleaned);
              footnote = "";
            }
          }
          if (frame.isBlock) newline();
          break;
        }
      }
    } else {
      const selfClosing = attrs.trim().endsWith("/") || tag === "br";
      const classList = readAttr(attrs, "class")
        .split(/\s+/)
        .filter((item) => item.length > 0);
      const isNote =
        classList.includes("yv-n") ||
        classList.includes("footnote") ||
        hasAttr(attrs, "data-verse-footnote");
      const isHeading =
        HEADING_TAGS.has(tag) ||
        classList.some((item) => HEADING_CLASSES.has(item));
      const isLabel = tag === "sup" || classList.includes("yv-vlbl");
      const isBlock = BLOCK_TAGS.has(tag);

      if (isNote) noting += 1;
      if (isHeading) {
        commit();
        titling += 1;
      }
      if (isLabel) skipping += 1;

      if (noting === 0 && titling === 0) {
        const usfm = readAttr(attrs, "data-usfm");
        const written =
          usfm.length === 0 && tag === "p" ? readAttr(attrs, "id") : usfm;
        const places = written.split(/\s+/).flatMap((item) => {
          const parts = item.split(".");
          return parts.length === 3 && parts[0] === book
            ? [`${parts[1]}.${parts[2]}`]
            : [];
        });
        if (places.length > 0) {
          startPlaces(places);
        } else if (classList.includes("yv-v")) {
          const rawV = readAttr(attrs, "v");
          const nums = rawV
            .split("-")
            .map((part) => Number(part))
            .filter((n) => Number.isInteger(n) && n >= 1 && n <= 176);
          const first = nums[0];
          if (first !== undefined) {
            if (first < lastNumber) chapter += 1;
            const endNum = nums[nums.length - 1] ?? first;
            lastNumber = endNum;
            const expanded: string[] = [];
            for (let v = first; v <= Math.max(first, lastNumber); v++) {
              expanded.push(`${chapter}.${v}`);
            }
            startPlaces(expanded);
          }
        }
      }

      if (isBlock) newline();

      if (!selfClosing) {
        stack.push({ tag, isNote, isHeading, isLabel, isBlock });
      } else {
        if (isLabel) skipping = Math.max(0, skipping - 1);
        if (isHeading) titling = Math.max(0, titling - 1);
        if (isNote) noting = Math.max(0, noting - 1);
      }
    }
    token = tokenRegex.exec(html);
  }
  commit();
  return verses;
}

export function mergeEditionVerses(
  webVerses: ReadonlyArray<ParsedVerse>,
  editionVerses: ReadonlyArray<EditionVerse>,
): ReadonlyArray<ParsedVerse> {
  if (editionVerses.length === 0) return webVerses;
  let searchFrom = 0;
  return webVerses.map((webVerse) => {
    const idx = editionVerses.findIndex(
      (item, index) => index >= searchFrom && item.places.includes(webVerse.id),
    );
    if (idx < 0) return webVerse;
    const match = editionVerses[idx];
    if (match === undefined) return webVerse;
    searchFrom = idx + 1;
    return {
      ...webVerse,
      webText: webVerse.text,
      text: match.text,
      heading: match.heading,
      notes: match.notes,
    };
  });
}

export function editionReading(
  webVerses: ReadonlyArray<ParsedVerse>,
  editionVerses: ReadonlyArray<EditionVerse>,
  title: string,
) {
  const verses = mergeEditionVerses(webVerses, editionVerses);
  const missing = verses.filter((verse) => verse.webText === undefined);
  if (missing.length === verses.length) {
    return {
      complete: false,
      verses: webVerses,
      problem: `Couldn’t show ${title}. You’re reading the World English Bible.`,
    };
  }
  return {
    complete: true,
    verses,
    problem:
      missing.length === 0
        ? null
        : `Shown from the World English Bible: ${missing.map((verse) => verse.label).join(", ")}.`,
  };
}

export function wordsFromVerseText(text: string): ReadonlyArray<string> {
  const seen = new Set<string>();
  const words: string[] = [];
  const matches = text.match(/[A-Za-z]+(?:['’][A-Za-z]+)*/g) ?? [];
  for (const raw of matches) {
    const clean = raw.replace(/’/g, "'");
    const key = clean.toLowerCase();
    if (key.length < 2 || seen.has(key)) continue;
    seen.add(key);
    words.push(clean);
    if (words.length >= 24) break;
  }
  return words;
}

export function makeRequestKey(prefix: string): string {
  const rand = Math.random().toString(36).slice(2, 10);
  return `${prefix}-${Date.now()}-${rand}`.slice(0, 96);
}

export function lensLabel(lens: string): string {
  switch (lens) {
    case "exegesis":
      return "Exegesis";
    case "hermeneutics":
      return "Interpretation";
    case "textual_criticism":
      return "Textual notes";
    case "literary":
      return "Literary structure";
    case "intertextual_canonical":
      return "Cross references";
    case "reception":
      return "History of reading";
    default:
      return lens;
  }
}

export function relationLabel(relation: string): string {
  switch (relation) {
    case "quotation":
      return "Quotation";
    case "documented_echo":
      return "Echo";
    case "thematic_parallel":
      return "Parallel";
    case "qualification":
      return "Qualification";
    case "unresolved_tension":
      return "Tension";
    default:
      return relation;
  }
}

export function coverageLabel(coverage: string): string {
  switch (coverage) {
    case "in_saved_sources":
      return "Answered from saved study sources";
    case "partial":
      return "Partially covered by saved sources";
    case "outside_saved_sources":
      return "Outside saved study sources";
    default:
      return coverage;
  }
}

const SHA256_K: ReadonlyArray<number> = [
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1,
  0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3,
  0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786,
  0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147,
  0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13,
  0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b,
  0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a,
  0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208,
  0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
];

function utf8Bytes(text: string): Uint8Array {
  const bytes: number[] = [];
  for (let i = 0; i < text.length; i++) {
    let code = text.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
      const next = text.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        code = 0x10000 + ((code - 0xd800) << 10) + (next - 0xdc00);
        i += 1;
      }
    }
    if (code < 0x80) {
      bytes.push(code);
    } else if (code < 0x800) {
      bytes.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f));
    } else if (code < 0x10000) {
      bytes.push(
        0xe0 | (code >> 12),
        0x80 | ((code >> 6) & 0x3f),
        0x80 | (code & 0x3f),
      );
    } else {
      bytes.push(
        0xf0 | (code >> 18),
        0x80 | ((code >> 12) & 0x3f),
        0x80 | ((code >> 6) & 0x3f),
        0x80 | (code & 0x3f),
      );
    }
  }
  return new Uint8Array(bytes);
}

function rotr(value: number, bits: number): number {
  return (value >>> bits) | (value << (32 - bits));
}

export function sha256Hex(text: string): string {
  const input = utf8Bytes(text);
  const bitLen = input.length * 8;
  const paddedLen = Math.ceil((input.length + 9) / 64) * 64;
  const data = new Uint8Array(paddedLen);
  data.set(input);
  data[input.length] = 0x80;
  const view = new DataView(data.buffer);
  view.setUint32(paddedLen - 8, Math.floor(bitLen / 0x100000000), false);
  view.setUint32(paddedLen - 4, bitLen >>> 0, false);

  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;

  const w = new Uint32Array(64);
  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i++) {
      w[i] = view.getUint32(offset + i * 4, false);
    }
    for (let i = 16; i < 64; i++) {
      const w15 = w[i - 15] ?? 0;
      const w2 = w[i - 2] ?? 0;
      const w16 = w[i - 16] ?? 0;
      const w7 = w[i - 7] ?? 0;
      const s0 = rotr(w15, 7) ^ rotr(w15, 18) ^ (w15 >>> 3);
      const s1 = rotr(w2, 17) ^ rotr(w2, 19) ^ (w2 >>> 10);
      w[i] = (w16 + s0 + w7 + s1) >>> 0;
    }

    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    let f = h5;
    let g = h6;
    let h = h7;

    for (let i = 0; i < 64; i++) {
      const s1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + s1 + ch + (SHA256_K[i] ?? 0) + (w[i] ?? 0)) >>> 0;
      const s0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (s0 + maj) >>> 0;

      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }

    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
    h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0;
    h7 = (h7 + h) >>> 0;
  }

  return [h0, h1, h2, h3, h4, h5, h6, h7]
    .map((part) => part.toString(16).padStart(8, "0"))
    .join("");
}

export function articleSourceHash(
  content: string,
  contentHtml: string,
): string {
  return sha256Hex(JSON.stringify([content, contentHtml]));
}
