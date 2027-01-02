import { Schema } from "effect";
import {
  daysInPeriod,
  formatActiveDuration,
  formatPages,
} from "../room/roomHelpers";

const PageDay = Schema.Struct({
  day: Schema.String,
  creditedWords: Schema.Finite,
  goalWords: Schema.NullOr(Schema.Finite),
});

export const DisplayPages = Schema.Struct({
  today: Schema.String,
  timeZone: Schema.String,
  trackedFrom: Schema.NullOr(Schema.String),
  visible: Schema.Boolean,
  pendingGoalWords: Schema.optionalKey(Schema.NullOr(Schema.Finite)),
  pendingGoalDay: Schema.optionalKey(Schema.NullOr(Schema.String)),
  history: Schema.Array(PageDay),
});
export type DisplayPages = typeof DisplayPages.Type;

export const DisplayTime = Schema.Struct({
  activeTimeMs: Schema.Finite,
  readingDays: Schema.Finite,
  partial: Schema.Boolean,
});
export type DisplayTime = typeof DisplayTime.Type;

export const displayDuration = formatActiveDuration;

const dateAt = (day: string) => new Date(`${day}T12:00:00Z`);

const formatDay = (
  day: string,
  options: Intl.DateTimeFormatOptions,
): string => {
  const date = dateAt(day);
  if (Number.isNaN(date.getTime())) return day;
  try {
    return new Intl.DateTimeFormat("en-US", {
      ...options,
      timeZone: "UTC",
    }).format(date);
  } catch {
    return day;
  }
};

export const displayToday = (day: string) =>
  formatDay(day, { weekday: "long", month: "long", day: "numeric" });

const shortWeekday = (day: string) => formatDay(day, { weekday: "short" });
const wideWeekday = (day: string) => formatDay(day, { weekday: "long" });
const monthDay = (day: string) =>
  formatDay(day, { month: "long", day: "numeric" });
const monthDayYear = (day: string) =>
  formatDay(day, { month: "long", day: "numeric", year: "numeric" });

export const trackingLabel = (day: string) => monthDayYear(day);

export interface WeekBar {
  readonly day: string;
  readonly words: number;
  readonly tracked: boolean;
  readonly value: string;
  readonly name: string;
  readonly spoken: string;
}

export interface BoardState {
  readonly words: number;
  readonly goal: number | null;
  readonly today: string;
  readonly goalLine: string;
  readonly pending: string | null;
  readonly week: ReadonlyArray<WeekBar>;
  readonly peak: number;
  readonly weekTotal: number;
}

export function displayBoardState(
  pages: DisplayPages | null,
  _time: DisplayTime | null,
): BoardState {
  const row = pages?.history.find((entry) => entry.day === pages.today);
  const words = row?.creditedWords ?? 0;
  const goal =
    pages !== null && pages.visible ? (row?.goalWords ?? null) : null;
  const today = pages === null ? "" : displayToday(pages.today);
  const goalLine = (() => {
    if (pages === null) return "Loading your progress…";
    if (goal !== null) {
      return words >= goal
        ? "Daily goal reached"
        : `${formatPages(goal - words)} pages to your goal`;
    }
    if (pages.visible && row === undefined) return "Preparing today’s goal…";
    return "No daily goal set";
  })();
  const pendingDay = pages?.pendingGoalDay ?? null;
  const pending =
    pages === null || pendingDay === null || pendingDay <= pages.today
      ? null
      : `From ${monthDay(pendingDay)}: ${
          pages.pendingGoalWords != null
            ? `${formatPages(pages.pendingGoalWords)} pages a day`
            : "goal off"
        }`;
  const week =
    pages === null
      ? []
      : daysInPeriod(pages.today, "30days")
          .slice(0, 7)
          .reverse()
          .map((day): WeekBar => {
            const found = pages.history.find((entry) => entry.day === day);
            const barWords = found?.creditedWords ?? 0;
            const tracked =
              pages.trackedFrom !== null && day >= pages.trackedFrom;
            const value = tracked ? formatPages(barWords) : "—";
            const name = shortWeekday(day);
            const spoken = tracked
              ? `${wideWeekday(day)}, ${value} estimated pages`
              : `${wideWeekday(day)}, not tracked`;
            return { day, words: barWords, tracked, value, name, spoken };
          });
  const peak = Math.max(300, ...week.map((bar) => bar.words));
  const weekTotal = week.reduce((sum, bar) => sum + bar.words, 0);
  return {
    words,
    goal,
    today,
    goalLine,
    pending,
    week,
    peak,
    weekTotal,
  };
}

export const footerNote = (pages: DisplayPages | null) =>
  `300 words = 1 estimated page${pages === null ? "" : ` · ${pages.timeZone}`}. Only saved reading counts. ${
    pages?.trackedFrom != null
      ? `Page tracking from ${trackingLabel(pages.trackedFrom)}.`
      : "Earlier pages weren’t tracked."
  }`;

export const readingTime = (time: DisplayTime | null) =>
  time === null ? "—" : displayDuration(time.activeTimeMs);

export const readingDays = (time: DisplayTime | null) =>
  time === null ? "—" : `${time.readingDays} / 30`;
