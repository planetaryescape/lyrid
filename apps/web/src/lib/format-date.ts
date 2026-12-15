const MS_PER_DAY = 86_400_000;

const shortRelativeTime = new Intl.RelativeTimeFormat(undefined, {
  numeric: "auto",
  style: "short",
});

const longRelativeTime = new Intl.RelativeTimeFormat(undefined, {
  numeric: "auto",
  style: "long",
});

const shortDate = new Intl.DateTimeFormat(undefined, {
  month: "short",
  day: "numeric",
});

const shortDateWithYear = new Intl.DateTimeFormat(undefined, {
  month: "short",
  day: "numeric",
  year: "numeric",
});

function calendarDayDiff(date: Date, now: Date): number {
  const dateMidnight = Date.UTC(
    date.getFullYear(),
    date.getMonth(),
    date.getDate(),
  );
  const nowMidnight = Date.UTC(
    now.getFullYear(),
    now.getMonth(),
    now.getDate(),
  );
  return Math.round((dateMidnight - nowMidnight) / MS_PER_DAY);
}

export function formatRelativeDate(
  timestamp: number | undefined,
  now: Date = new Date(),
): string {
  if (!timestamp || !Number.isFinite(timestamp)) return "";
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return "";
  const diffDays = calendarDayDiff(date, now);
  if (diffDays <= 0 && diffDays >= -6) {
    return shortRelativeTime.format(diffDays, "day");
  }
  return date.getFullYear() === now.getFullYear()
    ? shortDate.format(date)
    : shortDateWithYear.format(date);
}

export function formatRelativeDays(days: number): string {
  const clamped = Number.isFinite(days) ? Math.max(0, Math.floor(days)) : 0;
  if (clamped < 1) return longRelativeTime.format(0, "day");
  if (clamped < 30) return longRelativeTime.format(-clamped, "day");
  if (clamped < 365) {
    return longRelativeTime.format(-Math.round(clamped / 30), "month");
  }
  return longRelativeTime.format(-Math.round(clamped / 365), "year");
}
