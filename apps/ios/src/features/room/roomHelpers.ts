import { Schema } from "effect";

export const RoomPeriod = Schema.Literals(["month", "30days", "90days"]);
export type RoomPeriod = typeof RoomPeriod.Type;

export const ROOM_PERIODS: ReadonlyArray<{
  readonly value: RoomPeriod;
  readonly label: string;
  readonly days: number;
}> = [
  { value: "month", label: "This month", days: 31 },
  { value: "30days", label: "Last 30 days", days: 30 },
  { value: "90days", label: "Last 90 days", days: 90 },
];

const PERIOD_DAYS: Record<RoomPeriod, number> = {
  month: 31,
  "30days": 30,
  "90days": 90,
};

const PERIOD_INDEX: Record<RoomPeriod, number> = {
  month: 0,
  "30days": 1,
  "90days": 2,
};

const PERIOD_WINDOWS: Record<RoomPeriod, string> = {
  month: "this month",
  "30days": "in the last 30 days",
  "90days": "in the last 90 days",
};

export const periodDays = (period: RoomPeriod): number => PERIOD_DAYS[period];

export const periodIndex = (period: RoomPeriod): number => PERIOD_INDEX[period];

export const periodFromIndex = (index: number): RoomPeriod =>
  ROOM_PERIODS[index]?.value ?? "month";

export interface RoomDate {
  readonly today: string;
  readonly timeZone: string;
  readonly monthStart: number;
  readonly monthEnd: number;
}

const padTwo = (value: number): string => String(value).padStart(2, "0");

export function currentRoomDate(now: Date = new Date()): RoomDate {
  const resolved = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const timeZone =
    typeof resolved === "string" && resolved.length > 0 ? resolved : "UTC";
  let today = `${now.getFullYear()}-${padTwo(now.getMonth() + 1)}-${padTwo(now.getDate())}`;
  try {
    const formatted = new Intl.DateTimeFormat("en-CA", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(now);
    if (/^\d{4}-\d{2}-\d{2}$/.test(formatted)) {
      today = formatted;
    }
  } catch {}
  const monthStart = new Date(now.getFullYear(), now.getMonth(), 1).getTime();
  const monthEnd = new Date(now.getFullYear(), now.getMonth() + 1, 1).getTime();
  return { today, timeZone, monthStart, monthEnd };
}

export function plural(
  count: number,
  singular: string,
  pluralWord?: string,
): string {
  const word = count === 1 ? singular : (pluralWord ?? `${singular}s`);
  return `${count} ${word}`;
}

export function formatPages(words: number): string {
  if (words > 0 && words < 30) return "<0.1";
  const pages = Math.round((words / 300) * 10) / 10;
  return Number.isInteger(pages) ? String(pages) : pages.toFixed(1);
}

export function formatTodayPages(
  words: number,
  goalWords: number | null,
): string {
  const aim = goalWords !== null ? ` of ${formatPages(goalWords)}` : "";
  const unit = (goalWords ?? words) === 300 ? " page today" : " pages today";
  return `${formatPages(words)}${aim}${unit}`;
}

export function parseGoalPages(text: string): number | null {
  const trimmed = text.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const value = Number(trimmed);
  if (!Number.isInteger(value) || value < 1 || value > 1000) return null;
  return value;
}

export function shiftDay(day: string, deltaDays: number): string {
  const base = Date.parse(`${day}T12:00:00Z`);
  if (!Number.isFinite(base)) return day;
  return new Date(base + deltaDays * 86_400_000).toISOString().slice(0, 10);
}

export function daysInPeriod(
  today: string,
  period: RoomPeriod,
): ReadonlyArray<string> {
  const count =
    period === "month" ? Number(today.slice(8, 10)) || 0 : PERIOD_DAYS[period];
  const result: Array<string> = [];
  for (let i = 0; i < count; i++) {
    result.push(shiftDay(today, -i));
  }
  return result;
}

export interface PageDayRecord {
  readonly day: string;
  readonly creditedWords: number;
  readonly goalWords: number | null;
}

export interface StreakSummary {
  readonly readingStreak: number;
  readonly goalStreak: number;
  readonly activeDays: number;
  readonly goalDays: number;
}

export function computeStreaks(
  today: string,
  history: ReadonlyArray<PageDayRecord>,
): StreakSummary {
  const byDay = new Map<string, PageDayRecord>();
  let activeDays = 0;
  let goalDays = 0;
  for (const entry of history) {
    byDay.set(entry.day, entry);
    if (entry.creditedWords > 0) activeDays++;
    if (
      entry.goalWords !== null &&
      entry.goalWords > 0 &&
      entry.creditedWords >= entry.goalWords
    ) {
      goalDays++;
    }
  }
  const hasRead = (day: string): boolean => {
    const entry = byDay.get(day);
    return entry !== undefined && entry.creditedWords > 0;
  };
  const reachedGoal = (day: string): boolean => {
    const entry = byDay.get(day);
    return (
      entry !== undefined &&
      entry.goalWords !== null &&
      entry.goalWords > 0 &&
      entry.creditedWords >= entry.goalWords
    );
  };
  let readingStreak = 0;
  let cursor = hasRead(today) ? today : shiftDay(today, -1);
  for (let i = 0; i < 90 && hasRead(cursor); i++) {
    readingStreak++;
    cursor = shiftDay(cursor, -1);
  }
  let goalStreak = 0;
  let goalCursor = reachedGoal(today) ? today : shiftDay(today, -1);
  for (let i = 0; i < 90 && reachedGoal(goalCursor); i++) {
    goalStreak++;
    goalCursor = shiftDay(goalCursor, -1);
  }
  return { readingStreak, goalStreak, activeDays, goalDays };
}

export function formatDayLabel(day: string, includeYear: boolean): string {
  const ms = Date.parse(`${day}T12:00:00Z`);
  if (!Number.isFinite(ms)) return day;
  try {
    return new Intl.DateTimeFormat("en-US", {
      month: "long",
      day: "numeric",
      ...(includeYear ? { year: "numeric" } : {}),
      timeZone: "UTC",
    }).format(new Date(ms));
  } catch {
    return day;
  }
}

export function formatTimestampDate(ms: number): string {
  if (!Number.isFinite(ms)) return "";
  try {
    return new Intl.DateTimeFormat("en-US", {
      month: "short",
      day: "numeric",
      year: "numeric",
    }).format(new Date(ms));
  } catch {
    return new Date(ms).toISOString().slice(0, 10);
  }
}

export function formatActiveDuration(activeTimeMs: number): string {
  const totalMinutes = Math.round(activeTimeMs / 60_000);
  if (totalMinutes < 1 && activeTimeMs > 0) return "less than a minute";
  if (totalMinutes < 60) return plural(totalMinutes, "minute");
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  if (minutes === 0) return plural(hours, "hour");
  return `${plural(hours, "hour")} ${plural(minutes, "minute")}`;
}

export function formatReadingSummary(
  activeTimeMs: number,
  readingDays: number,
  period: RoomPeriod,
): string {
  const windowLabel = PERIOD_WINDOWS[period];
  if (activeTimeMs <= 0 && readingDays <= 0) {
    return `No reading recorded ${windowLabel} yet.`;
  }
  return `You read for ${formatActiveDuration(activeTimeMs)} across ${plural(readingDays, "day")} ${windowLabel}.`;
}

const EDGE_PUNCTUATION =
  /^[\s.,;:!?"'“”‘’()[\]{}<>«»]+|[\s.,;:!?"'“”‘’()[\]{}<>«»]+$/g;

export function extractEnglishHeadword(text: string): string | null {
  const cleaned = text.replace(EDGE_PUNCTUATION, "").toLowerCase();
  if (cleaned.length === 0 || cleaned.length > 80) return null;
  if (!/^[a-z]+(?:['’-][a-z]+)*$/.test(cleaned)) return null;
  return cleaned;
}

export function utf8ByteLength(text: string): number {
  let bytes = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code < 0x80) {
      bytes += 1;
    } else if (code < 0x800) {
      bytes += 2;
    } else if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
      const next = text.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4;
        i++;
      } else {
        bytes += 3;
      }
    } else {
      bytes += 3;
    }
  }
  return bytes;
}
