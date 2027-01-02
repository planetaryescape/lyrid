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

const PERIOD_LABELS: Record<RoomPeriod, string> = {
  month: "This month",
  "30days": "Last 30 days",
  "90days": "Last 90 days",
};

export const periodDays = (period: RoomPeriod): number => PERIOD_DAYS[period];

export const periodLabel = (period: RoomPeriod): string =>
  PERIOD_LABELS[period];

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

const WEEKDAY_NAMES: ReadonlyArray<string> = [
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
  "Sunday",
];

const DAY_PARTS: ReadonlyArray<{
  readonly when: string;
  readonly noun: string;
}> = [
  { when: "late at night", noun: "nights" },
  { when: "before 9 a.m.", noun: "early mornings" },
  { when: "in the morning", noun: "mornings" },
  { when: "in the afternoon", noun: "afternoons" },
  { when: "in the evening", noun: "evenings" },
];

function partOfDay(hour: number): number {
  if (hour >= 5 && hour < 9) return 1;
  if (hour >= 9 && hour < 12) return 2;
  if (hour >= 12 && hour < 18) return 3;
  if (hour >= 18 && hour < 22) return 4;
  return 0;
}

function topIndex(values: ReadonlyArray<number>): number {
  let best = 0;
  for (let i = 1; i < values.length; i++) {
    if ((values[i] ?? 0) > (values[best] ?? 0)) best = i;
  }
  return best;
}

function mostSlot(
  slots: ReadonlyArray<number>,
  atLeast: number,
): string | null {
  const total = slots.reduce((sum, value) => sum + value, 0);
  if (total < atLeast || total <= 0) return null;
  const cells = new Array<number>(WEEKDAY_NAMES.length * DAY_PARTS.length).fill(
    0,
  );
  const spread = new Array<number>(DAY_PARTS.length).fill(0);
  const limit = Math.min(slots.length, 168);
  for (let slot = 0; slot < limit; slot++) {
    const value = slots[slot] ?? 0;
    const part = partOfDay(slot % 24);
    const cellIdx = Math.floor(slot / 24) * DAY_PARTS.length + part;
    cells[cellIdx] = (cells[cellIdx] ?? 0) + value;
    spread[part] = (spread[part] ?? 0) + value;
  }
  const cell = topIndex(cells);
  if ((cells[cell] ?? 0) / total >= 0.4) {
    const weekday = WEEKDAY_NAMES[Math.floor(cell / DAY_PARTS.length)] ?? "";
    const noun = DAY_PARTS[cell % DAY_PARTS.length]?.noun ?? "";
    return `on ${weekday} ${noun}`;
  }
  const best = topIndex(spread);
  if ((spread[best] ?? 0) / total >= 0.4) {
    return DAY_PARTS[best]?.when ?? null;
  }
  return null;
}

export function formatActiveDuration(activeTimeMs: number): string {
  const minutes = Math.round(activeTimeMs / 60_000);
  if (minutes < 60) return plural(minutes, "minute");
  const hours = Math.floor(minutes / 60);
  if (hours >= 10) return plural(Math.round(minutes / 60), "hour");
  const rem = minutes % 60;
  if (rem >= 45) return plural(hours + 1, "hour");
  if (rem >= 15) return `${plural(hours, "hour")} 30 minutes`;
  return plural(hours, "hour");
}

export function formatReadingSummary(
  activeTimeMs: number,
  readingDays: number,
  period: RoomPeriod,
  slots?: {
    readonly heat: ReadonlyArray<number>;
    readonly shortSlots: ReadonlyArray<number>;
    readonly longSlots: ReadonlyArray<number>;
  },
): string {
  if (activeTimeMs < 60_000 || readingDays <= 0) {
    return period === "month"
      ? "No reading yet this month."
      : `No reading yet in the last ${periodDays(period)} days.`;
  }
  const start =
    period === "month"
      ? "This month"
      : `In the last ${periodDays(period)} days`;
  const base = `${start} you read for ${formatActiveDuration(activeTimeMs)} over ${plural(readingDays, "day")}`;
  if (slots === undefined) return `${base}.`;
  const shortMost = mostSlot(slots.shortSlots, 3);
  const longMost = mostSlot(slots.longSlots, 3);
  if (shortMost !== null && longMost !== null) {
    return `${base}, mostly short reads ${shortMost} and long ones ${longMost}.`;
  }
  if (shortMost !== null) {
    return `${base}, mostly short reads ${shortMost}.`;
  }
  if (longMost !== null) {
    return `${base}, with long reads mostly ${longMost}.`;
  }
  const heatMost = mostSlot(slots.heat, 1);
  return heatMost !== null ? `${base}, mostly ${heatMost}.` : `${base}.`;
}

export function splitSummary(split: {
  readonly short: number;
  readonly middle: number;
  readonly long: number;
}): {
  readonly total: number;
  readonly shortPct: number;
  readonly longPct: number;
  readonly text: string;
} {
  const total = split.short + split.middle + split.long;
  if (total <= 0) {
    return { total: 0, shortPct: 0, longPct: 0, text: "No reads" };
  }
  const shortPct = Math.round((split.short / total) * 100);
  const longPct = Math.round((split.long / total) * 100);
  return {
    total,
    shortPct,
    longPct,
    text: `${shortPct}% short · ${longPct}% long · ${plural(total, "read")}`,
  };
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
