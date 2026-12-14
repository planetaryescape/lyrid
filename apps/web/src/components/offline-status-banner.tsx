"use client";
import { useEffect, useState } from "react";
import { useOffline } from "@/lib/offline/context";

const SHOWN_FOR_MS = 5_000;

const counted = (count: number, noun: string) =>
  `${count} ${noun}${count === 1 ? "" : "s"}`;

export function OfflineStatusBanner() {
  const { status } = useOffline();
  const { isOfflineMode, pendingWrites, syncedCount, syncing } = status;
  const message = isOfflineMode
    ? pendingWrites > 0
      ? `Offline · ${counted(pendingWrites, "change")} queued to sync`
      : syncedCount > 0
        ? `Offline · Reading from ${counted(syncedCount, "synced item")}`
        : "Offline · Reading from synced library"
    : syncing && pendingWrites > 0
      ? `Syncing ${counted(pendingWrites, "offline change")}…`
      : null;
  const [shown, setShown] = useState<string | null>(null);

  useEffect(() => {
    setShown(message);
    if (!message) return;
    const timer = window.setTimeout(() => setShown(null), SHOWN_FOR_MS);
    return () => window.clearTimeout(timer);
  }, [message]);

  if (!shown) return null;
  return (
    <div
      role="status"
      className="pointer-events-none fixed inset-x-3 top-[calc(env(safe-area-inset-top)+4rem)] z-[60] mx-auto w-fit max-w-lg rounded-lg bg-[var(--reader-surface)] px-3.5 py-2.5 font-sans text-xs text-[var(--reader-fg)] ring-1 ring-[var(--reader-border-strong)] shadow-lg"
    >
      {shown}
    </div>
  );
}
