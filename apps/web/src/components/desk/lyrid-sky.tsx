"use client";
import { useEffect, useState } from "react";
import { LYRID_SHOWER_EVENT } from "@/lib/lyrid-shower";

interface Streak {
  id: number;
  top: string;
  right: string;
  width: number;
  delayMs: number;
  durationMs: number;
}

const ARRIVAL_STREAKS: readonly Omit<Streak, "id">[] = [
  { top: "9%", right: "14%", width: 112, delayMs: 450, durationMs: 2100 },
  { top: "17%", right: "6%", width: 78, delayMs: 1450, durationMs: 1850 },
];

const SHOWER_STREAKS: readonly Omit<Streak, "id">[] = [
  { top: "6%", right: "22%", width: 124, delayMs: 0, durationMs: 1900 },
  { top: "13%", right: "11%", width: 92, delayMs: 260, durationMs: 1750 },
  { top: "21%", right: "28%", width: 84, delayMs: 520, durationMs: 1850 },
  { top: "10%", right: "38%", width: 108, delayMs: 820, durationMs: 2050 },
  { top: "25%", right: "14%", width: 74, delayMs: 1120, durationMs: 1700 },
  { top: "15%", right: "4%", width: 96, delayMs: 1420, durationMs: 1950 },
];

export function LyridSky() {
  const [burst, setBurst] = useState(0);
  const [streaks, setStreaks] = useState<Streak[]>(() =>
    ARRIVAL_STREAKS.map((item, index) => ({ ...item, id: index })),
  );

  useEffect(() => {
    const onShower = () => {
      setBurst((current) => {
        const next = current + 1;
        setStreaks(
          SHOWER_STREAKS.map((item, index) => ({
            ...item,
            id: next * 100 + index,
          })),
        );
        return next;
      });
    };
    document.addEventListener(LYRID_SHOWER_EVENT, onShower);
    return () => document.removeEventListener(LYRID_SHOWER_EVENT, onShower);
  }, []);

  return (
    <div
      aria-hidden="true"
      data-lyrid-sky={burst > 0 ? "shower" : "arrival"}
      className="pointer-events-none fixed inset-x-0 top-0 h-[44vh] overflow-hidden select-none z-0"
    >
      {streaks.map((streak) => (
        <span
          key={streak.id}
          className="lyrid-meteor"
          style={{
            top: streak.top,
            right: streak.right,
            width: `${streak.width}px`,
            animationDelay: `${streak.delayMs}ms`,
            animationDuration: `${streak.durationMs}ms`,
          }}
        />
      ))}
    </div>
  );
}
