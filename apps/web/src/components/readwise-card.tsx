"use client";
import { api } from "@marginalia/backend/convex/_generated/api";
import { useAction, useMutation, useQuery } from "convex/react";
import { ConvexError } from "convex/values";
import { RefreshCw } from "lucide-react";
import { useId, useState } from "react";
import { toast } from "sonner";
import { InlineError } from "./in-place";
import { ConfirmAction } from "./settings-confirm";
import {
  fieldControl,
  primaryControl,
  quietControl,
} from "./settings-controls";
import { SettingsSection, type SettingsStatus } from "./settings-section";

export function ago(timestamp: number) {
  const minutes = Math.round((Date.now() - timestamp) / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  return new Date(timestamp).toLocaleDateString(undefined, {
    day: "numeric",
    month: "short",
  });
}

/** Readwise Reader connection: status at the right, a sync control, Details for the counts. */
export function ReadwiseCard() {
  const status = useQuery(api.readwise.status, {});
  const syncNow = useAction(api.readwise.syncNow);
  const disconnect = useMutation(api.readwise.disconnect);
  const [syncing, setSyncing] = useState(false);
  const [startFailed, setStartFailed] = useState(false);
  const [confirmingDisconnect, setConfirmingDisconnect] = useState(false);
  const [disconnectFailed, setDisconnectFailed] = useState(false);

  if (!status || (status.unavailable && status.source !== "saved")) return null;

  const sectionStatus: SettingsStatus = !status.connected
    ? { tone: "quiet", label: "Not connected" }
    : status.error
      ? {
          tone: "failed",
          label:
            `Last sync failed ${status.checkedAt ? ago(status.checkedAt) : ""}`.trim(),
        }
      : status.progress?.active
        ? {
            tone: "progress",
            label: `${status.progress.backfilling ? "Importing full library" : "Syncing updates"} · ${status.progress.phase}`,
          }
        : status.syncedAt
          ? { tone: "quiet", label: `Synced ${ago(status.syncedAt)}` }
          : { tone: "quiet", label: "Connected · first sync pending" };

  const sync = async () => {
    setSyncing(true);
    setStartFailed(false);
    try {
      await syncNow({});
    } catch {
      setStartFailed(true);
    }
    setSyncing(false);
  };

  const tryDisconnect = async () => {
    setDisconnectFailed(false);
    try {
      await disconnect({});
    } catch {
      setDisconnectFailed(true);
    }
  };

  // The server's flag covers scheduled syncs and a reload; a sync that stopped
  // on an error is not running.
  const running =
    status.connected &&
    (syncing || (!!status.progress?.active && !status.error));

  return (
    <SettingsSection
      title="Readwise Reader"
      status={sectionStatus}
      syncing={running}
      description={
        status.unavailable
          ? "Readwise sync is off for this account. You can remove your saved token."
          : !status.connected
            ? "Connect Readwise to import your Inbox, Later and Shortlist. Finishing an article archives it in Reader, and highlights sync both ways."
            : status.error
              ? status.error
              : "Imports your Inbox, Later and Shortlist. Finishing an article archives it in Reader."
      }
      details={
        status.connected && status.progress ? (
          <p role="status">
            {status.progress.scanned} documents checked ·{" "}
            {status.progress.imported} newly imported ·{" "}
            {status.progress.skipped} skipped (unsupported, missing text or too
            large).
            {status.progress.backfilling &&
              " Older items are imported in small batches; you can close the app."}
            {status.progress.active &&
              status.error &&
              " Progress is saved; Sync now retries the current page."}
            {status.pendingAnnotations !== null &&
              ` ${status.pendingAnnotations} articles awaiting annotation across your library.`}
          </p>
        ) : undefined
      }
    >
      {startFailed && (
        <InlineError
          message="Couldn't start the sync."
          onRetry={() => void sync()}
          busy={syncing}
        />
      )}
      {status.connected && (
        <div className="flex flex-wrap items-center gap-2">
          {status.error ? (
            <button
              type="button"
              disabled={syncing}
              onClick={sync}
              className={primaryControl}
            >
              Try again
            </button>
          ) : (
            <button
              type="button"
              disabled={syncing}
              onClick={sync}
              className={quietControl}
            >
              <RefreshCw
                size={13}
                aria-hidden
                className={syncing ? "motion-safe:animate-spin" : undefined}
              />
              Sync now
            </button>
          )}
        </div>
      )}
      {status.source === "saved" && status.last4 && (
        <div className="flex flex-wrap items-center justify-between gap-3 text-[13px] text-[var(--reader-muted)]">
          <span>Your token, ending {status.last4}</span>
          <ConfirmAction
            label="Disconnect"
            question="Disconnect Readwise? Articles already imported stay in your library."
            confirmLabel="Disconnect"
            open={confirmingDisconnect}
            onOpenChange={setConfirmingDisconnect}
            onConfirm={() => void tryDisconnect()}
          />
        </div>
      )}
      {status.source === "saved" && disconnectFailed && (
        <InlineError
          message="Couldn't disconnect Readwise."
          onRetry={() => void tryDisconnect()}
        />
      )}
      {!status.unavailable && status.source !== "saved" && (
        <ConnectReadwise deployment={status.source === "deployment"} />
      )}
    </SettingsSection>
  );
}

function ConnectReadwise({ deployment }: { deployment: boolean }) {
  const id = useId();
  const hintId = useId();
  const errorId = useId();
  const connect = useAction(api.readwise.connect);
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  return (
    <form
      onSubmit={async (e) => {
        e.preventDefault();
        if (!token.trim()) return;
        setBusy(true);
        setError("");
        try {
          await connect({ token });
          toast.success("Readwise connected. Your first sync is starting.");
        } catch (err) {
          setError(
            err instanceof ConvexError && typeof err.data === "string"
              ? err.data
              : "Couldn't connect Readwise. Try again.",
          );
        } finally {
          // The token never stays in the page once it has been sent
          setToken("");
          setBusy(false);
        }
      }}
    >
      <label htmlFor={id} className="block text-sm font-medium">
        Readwise access token
      </label>
      <p
        id={hintId}
        className="mt-1 text-[13px] leading-relaxed text-[var(--reader-muted)]"
      >
        {deployment
          ? "Using the reader's built-in Readwise token. Connect your own to replace it. "
          : ""}
        Get your token at{" "}
        <a
          className="underline"
          href="https://readwise.io/access_token"
          target="_blank"
          rel="noopener noreferrer"
        >
          readwise.io/access_token
        </a>
        .
      </p>
      <p className="mt-2 text-[13px] leading-relaxed text-[var(--reader-muted)]">
        Marginalia sends highlights and archive updates to Readwise. If you
        enable AI, your providers may receive imported text for search and
        margin notes. They may charge for this work.
      </p>
      <div className="mt-2 flex flex-wrap gap-2">
        <input
          id={id}
          type="password"
          name="readwise-access-token"
          data-1p-ignore="true"
          autoComplete="off"
          spellCheck={false}
          placeholder="Readwise access token"
          className={`${fieldControl} max-w-sm flex-1`}
          value={token}
          disabled={busy}
          aria-invalid={Boolean(error) || undefined}
          aria-describedby={error ? `${hintId} ${errorId}` : hintId}
          onChange={(e) => setToken(e.target.value)}
        />
        <button
          type="submit"
          className={primaryControl}
          disabled={busy || !token.trim()}
        >
          {busy ? "Checking…" : "Connect"}
        </button>
      </div>
      {error && (
        <p
          id={errorId}
          role="alert"
          className="mt-2 text-sm text-[var(--danger)]"
        >
          {error}
        </p>
      )}
    </form>
  );
}
