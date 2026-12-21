export const LYRID_SHOWER_EVENT = "lyrid:shower";

export interface LyridShowerStatus {
  active: boolean;
  peak: boolean;
  daysUntilPeak: number;
  badge: string | null;
  sentence: string;
}

export function lyridShowerStatus(now: Date = new Date()): LyridShowerStatus {
  const year = now.getFullYear();
  const month = now.getMonth();
  const day = now.getDate();

  if (month === 3 && (day === 21 || day === 22)) {
    return {
      active: true,
      peak: true,
      daysUntilPeak: 0,
      badge: "Lyrid peak",
      sentence: "The Lyrids peak tonight. Look toward Lyra after midnight.",
    };
  }

  if (month === 3 && day >= 16 && day <= 25) {
    const days = day < 21 ? 21 - day : 0;
    return {
      active: true,
      peak: false,
      daysUntilPeak: days,
      badge: "Lyrids active",
      sentence:
        "The Lyrids are active this week. Look toward Lyra after midnight.",
    };
  }

  const todayUtc = Date.UTC(year, month, day);
  let targetUtc = Date.UTC(year, 3, 22);
  if (todayUtc > targetUtc) {
    targetUtc = Date.UTC(year + 1, 3, 22);
  }
  const daysUntilPeak = Math.round((targetUtc - todayUtc) / 86_400_000);
  const unit = daysUntilPeak === 1 ? "day" : "days";

  return {
    active: false,
    peak: false,
    daysUntilPeak,
    badge: null,
    sentence: `${daysUntilPeak} ${unit} until the next April peak.`,
  };
}

export function triggerLyridShower(): void {
  if (typeof document === "undefined") return;
  document.dispatchEvent(new CustomEvent(LYRID_SHOWER_EVENT));
}
