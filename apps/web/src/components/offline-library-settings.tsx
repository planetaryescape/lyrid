"use client";
import { useState } from "react";
import { quietControl } from "@/components/settings-controls";
import { SettingsSection } from "@/components/settings-section";
import { useOffline } from "@/lib/offline/context";

export function OfflineLibrarySettings() {
  const {
    status,
    outbox,
    triggerSync,
    clearLocalLibrary,
    discardMutation,
    setDownloadsOn,
  } = useOffline();
  const [clearing, setClearing] = useState(false);

  const unsavedNotes = outbox.flatMap((entry) =>
    entry.blocked &&
    (entry.type === "note.create" || entry.type === "note.update")
      ? [entry]
      : [],
  );
  const copyRemains = !status.downloadsOn && status.syncedCount > 0;
  const summary = !status.downloadsOn
    ? copyRemains
      ? "Downloads are off, but the copy on this device is not removed yet."
      : "Downloads are off, so nothing is kept for offline reading on this device."
    : status.syncing
      ? status.totalCount > 0
        ? `Syncing ${status.syncedCount} of ${status.totalCount} unread items…`
        : "Syncing your unread library…"
      : status.syncedCount > 0
        ? `${status.syncedCount} unread ${status.syncedCount === 1 ? "item" : "items"} ready on this device${
            status.syncedBooks > 0
              ? ` (including ${status.syncedBooks} ${status.syncedBooks === 1 ? "book" : "books"})`
              : ""
          }.`
        : "No unread items synced on this device yet.";

  return (
    <SettingsSection
      title="Offline reading"
      description="Keeps your unread articles and books on this device, with their pictures, annotations, highlights and notes. Highlights, notes, progress and finished items made offline sync back when you reconnect. Licensed Bible editions stay online-only."
    >
      <label className="flex min-h-12 items-center justify-between gap-4 text-sm">
        <span>Keep unread items on this device</span>
        <input
          type="checkbox"
          checked={status.downloadsOn}
          onChange={(event) => void setDownloadsOn(event.target.checked)}
          className="h-5 w-5 accent-[var(--ink)]"
        />
      </label>
      <p className="text-sm text-[var(--ink-soft)]">{summary}</p>
      {status.savingImages && !status.syncing && (
        <p className="text-sm text-[var(--ink-soft)]">Downloading pictures…</p>
      )}
      {status.pendingWrites > 0 && (
        <p className="text-sm text-[var(--ink)]">
          {status.pendingWrites} offline{" "}
          {status.pendingWrites === 1 ? "change" : "changes"} waiting to sync.
        </p>
      )}
      {status.downloadsOn && status.lastSyncedAt && (
        <p className="text-xs text-[var(--ink-muted)]">
          Last synced{" "}
          {new Date(status.lastSyncedAt).toLocaleString(undefined, {
            month: "short",
            day: "numeric",
            hour: "numeric",
            minute: "2-digit",
          })}
          .
        </p>
      )}
      {status.lastError && (
        <p role="alert" className="text-sm text-[var(--ink)]">
          {status.lastError}
        </p>
      )}
      {unsavedNotes.map((note) => (
        <div key={note.id} className="text-sm text-[var(--ink)]">
          <p>
            This note couldn't be saved because its article or note was deleted.
            Copy anything you want to keep.
          </p>
          <blockquote className="my-2 whitespace-pre-wrap select-text text-[var(--ink-soft)]">
            {note.contentPlain}
          </blockquote>
          <button
            type="button"
            className={quietControl}
            onClick={() => void discardMutation(note.id)}
          >
            Discard
          </button>
        </div>
      ))}
      {(status.downloadsOn || copyRemains) && (
        <div className="flex flex-wrap items-center gap-4">
          {status.downloadsOn && (
            <button
              type="button"
              className={quietControl}
              disabled={status.syncing || !status.isOnline}
              onClick={() => void triggerSync(true)}
            >
              {status.syncing ? "Syncing…" : "Sync now"}
            </button>
          )}
          <button
            type="button"
            className={quietControl}
            disabled={clearing || status.syncing}
            onClick={async () => {
              setClearing(true);
              try {
                await clearLocalLibrary();
              } finally {
                setClearing(false);
              }
            }}
          >
            {clearing ? "Clearing…" : "Clear local copy"}
          </button>
        </div>
      )}
    </SettingsSection>
  );
}
