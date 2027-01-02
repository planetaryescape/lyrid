export interface PageSource {
  readonly sourceId: string;
  readonly paragraphWords: ReadonlyArray<number>;
  readonly nativeIndices?: ReadonlyArray<number>;
  readonly nativeWords?: ReadonlyArray<number>;
  readonly coverage: string;
  readonly timeZone: string;
  readonly goalWords?: number;
  readonly pendingGoalDay?: string;
  readonly pendingGoalWords?: number;
}

export interface PageCredit {
  readonly sourceId: string;
  readonly coverage: string;
  readonly visualTimeMs: number;
  readonly timeZone: string;
  readonly goalWords?: number;
}

export interface ReadingSample {
  readonly id: string;
  readonly start: number;
  readonly end: number;
  readonly timeZone?: string;
  readonly pageCredit?: PageCredit;
  readonly active: number;
  readonly visible: number;
}

export interface PageClockState {
  readonly visit: string | null;
  readonly allowance: Readonly<Record<string, number>>;
  readonly exposure: Readonly<Record<string, number>>;
}

export interface VisibleSpan {
  readonly from: number;
  readonly to: number;
}

const IDLE_MS = 90_000;
const MAX_TICK_MS = 5_000;
const CELL_WORDS = 8;
const CELL_MS_PER_WORD = 60_000;
const WORDS_PER_MINUTE = 220;

export const emptyPageClock: PageClockState = {
  visit: null,
  allowance: {},
  exposure: {},
};

export const emptySample = (
  id: string,
  at: number,
  timeZone?: string,
): ReadingSample => ({
  id,
  start: at,
  end: at,
  ...(timeZone === undefined ? {} : { timeZone }),
  active: 0,
  visible: 0,
});

export function countWords(text: string) {
  const trimmed = text.trim();
  return trimmed === "" ? 0 : trimmed.split(/\s+/u).length;
}

export function pageSourceKey(content = "", html = "") {
  let hash = 2166136261;
  const text = `${content}\u0000${html}`;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return `visible-cells-v1:${text.length}:${hash >>> 0}`;
}

const formatters = new Map<string, Intl.DateTimeFormat>();

function formatterFor(zone: string) {
  const found = formatters.get(zone);
  if (found !== undefined) return found;
  try {
    const made = new Intl.DateTimeFormat("en-US", {
      timeZone: zone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    });
    formatters.set(zone, made);
    return made;
  } catch {
    const fallback = new Intl.DateTimeFormat("en-US", {
      timeZone: "UTC",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    });
    formatters.set(zone, fallback);
    return fallback;
  }
}

export function dayInZone(at: number, zone?: string) {
  const parts = formatterFor(zone ?? currentTimeZone()).formatToParts(
    new Date(at),
  );
  const value = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((part) => part.type === type)?.value ?? "";
  return `${value("year")}-${value("month")}-${value("day")}`;
}

export function currentTimeZone() {
  return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
}

export function tickReading(
  sample: ReadingSample,
  at: number,
  lastActivity: number,
  listening: boolean,
): ReadingSample {
  const elapsed = at - sample.end;
  if (!(elapsed > 0)) return sample;
  const next = { ...sample, end: at };
  if (elapsed > MAX_TICK_MS) return next;
  const visible = Math.trunc(elapsed);
  const remaining = Math.max(0, lastActivity + IDLE_MS - sample.end);
  const active = listening ? visible : Math.trunc(Math.min(elapsed, remaining));
  return {
    ...next,
    visible: sample.visible + Math.max(0, visible),
    active: sample.active + Math.max(0, active),
  };
}

function nibble(bitmap: string, index: number) {
  return Number.parseInt(bitmap[index] ?? "0", 16) || 0;
}

function setBit(bitmap: string, cell: number) {
  const index = Math.floor(cell / 4);
  if (index >= bitmap.length) return bitmap;
  const value = nibble(bitmap, index) | (1 << (cell % 4));
  return `${bitmap.slice(0, index)}${value.toString(16)}${bitmap.slice(index + 1)}`;
}

function hasBit(bitmap: string, cell: number) {
  return (nibble(bitmap, Math.floor(cell / 4)) & (1 << (cell % 4))) !== 0;
}

export function visibleCells(
  words: number,
  top: number,
  paragraphHeight: number,
  viewportHeight: number,
): VisibleSpan {
  if (words <= 0 || paragraphHeight <= 0 || viewportHeight <= 0)
    return { from: 0, to: 0 };
  const from = Math.min(1, Math.max(0, -top / paragraphHeight));
  const to = Math.min(1, Math.max(0, (viewportHeight - top) / paragraphHeight));
  const first = Math.ceil((from * words) / CELL_WORDS);
  const last =
    to === 1
      ? Math.ceil(words / CELL_WORDS)
      : Math.floor((to * words) / CELL_WORDS);
  return { from: first, to: Math.max(first, last) };
}

export function countPageCredit(
  clock: PageClockState,
  ms: number,
  visible: ReadonlyMap<number, VisibleSpan>,
  source: PageSource,
  sample: ReadingSample,
): {
  readonly clock: PageClockState;
  readonly source: PageSource;
  readonly sample: ReadingSample;
} {
  const visit = sample.id;
  const allowance = clock.visit === sample.id ? { ...clock.allowance } : {};
  const exposure = clock.visit === sample.id ? { ...clock.exposure } : {};
  if (!(ms > 0) || visible.size === 0) {
    return {
      clock: { visit, allowance, exposure: {} },
      source,
      sample,
    };
  }
  const day = dayInZone(sample.start, source.timeZone);
  const goal =
    source.pendingGoalDay !== undefined && day >= source.pendingGoalDay
      ? source.pendingGoalWords
      : source.goalWords;
  const credit: PageCredit =
    sample.pageCredit ??
    ({
      sourceId: source.sourceId,
      coverage: "0".repeat(source.coverage.length),
      visualTimeMs: 0,
      timeZone: source.timeZone,
      ...(goal === undefined ? {} : { goalWords: goal }),
    } satisfies PageCredit);
  if (
    credit.sourceId !== source.sourceId ||
    credit.coverage.length !== source.coverage.length
  ) {
    return {
      clock: { visit, allowance, exposure: {} },
      source,
      sample,
    };
  }
  const covered = source.coverage;
  let earned = credit.coverage;
  const visualTimeMs = credit.visualTimeMs + ms;
  let budget = ms * WORDS_PER_MINUTE;
  const nextExposure: Record<string, number> = {};
  let offset = 0;
  for (let i = 0; i < source.paragraphWords.length; i += 1) {
    const words = source.paragraphWords[i] ?? 0;
    const cells = Math.ceil(words / CELL_WORDS);
    const native = source.nativeIndices?.[i] ?? i;
    const range = visible.get(native);
    if (range !== undefined) {
      for (
        let index = Math.max(0, range.from);
        index < Math.min(cells, range.to);
        index += 1
      ) {
        const cell = offset + index;
        if (hasBit(covered, cell)) continue;
        const seen = (exposure[cell] ?? 0) + ms;
        nextExposure[cell] = seen;
        if (seen < 1000 || budget <= 0) continue;
        const cost =
          Math.min(CELL_WORDS, words - index * CELL_WORDS) * CELL_MS_PER_WORD;
        const before = allowance[cell] ?? 0;
        const used = Math.min(budget, cost - before);
        budget -= used;
        allowance[cell] = before + used;
        if (allowance[cell] === cost) {
          earned = setBit(earned, cell);
          delete allowance[cell];
        }
      }
    }
    offset += cells;
  }
  const updatedCovered = Array.from(
    { length: source.coverage.length },
    (_, index) =>
      (nibble(source.coverage, index) | nibble(earned, index)).toString(16),
  ).join("");
  const nextSample: ReadingSample = {
    ...sample,
    pageCredit: {
      ...credit,
      coverage: earned,
      visualTimeMs,
    },
  };
  return {
    clock: { visit, allowance, exposure: nextExposure },
    source: { ...source, coverage: updatedCovered },
    sample: nextSample,
  };
}

export interface CheckpointFields {
  readonly articleId: string;
  readonly visitId: string;
  readonly day: string;
  readonly startedAt: number;
  readonly updatedAt: number;
  readonly activeTimeMs: number;
  readonly visibleTimeMs: number;
  readonly timeSpentMs: number;
  readonly maxScrollPercent: number;
  readonly paragraphIndex: number;
  readonly annotationsOpened: ReadonlyArray<string>;
  readonly finished: boolean;
  readonly pageCredit?: {
    readonly sourceId: string;
    readonly coverage: string;
    readonly visualTimeMs: number;
    readonly timeZone: string;
    readonly goalWords: number | null;
  };
}

export function checkpointFields(input: {
  readonly articleId: string;
  readonly sample: ReadingSample;
  readonly percent: number;
  readonly paragraphIndex: number;
  readonly finished?: boolean;
}): CheckpointFields {
  const { articleId, sample, percent, paragraphIndex } = input;
  const zone =
    sample.timeZone ?? sample.pageCredit?.timeZone ?? currentTimeZone();
  const updatedAt = Math.max(sample.end, sample.start);
  const credit = sample.pageCredit;
  return {
    articleId,
    visitId: sample.id.toLowerCase(),
    day: dayInZone(updatedAt, zone),
    startedAt: sample.start,
    updatedAt,
    activeTimeMs: sample.active,
    visibleTimeMs: sample.visible,
    timeSpentMs: sample.visible,
    maxScrollPercent: Math.min(100, Math.max(0, percent)),
    paragraphIndex: Math.max(0, Math.floor(paragraphIndex)),
    annotationsOpened: [],
    finished: input.finished === true,
    ...(credit === undefined
      ? {}
      : {
          pageCredit: {
            sourceId: credit.sourceId,
            coverage: credit.coverage,
            visualTimeMs: credit.visualTimeMs,
            timeZone: credit.timeZone,
            goalWords: credit.goalWords ?? null,
          },
        }),
  };
}
