"use client";
import { api } from "@lyrid/backend/convex/_generated/api";
import type { Id } from "@lyrid/backend/convex/_generated/dataModel";
import { useAction, useMutation, useQuery } from "convex/react";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { ApiTokens } from "@/components/api-tokens";
import { FeedSuggestion } from "@/components/feed-suggestion";
import { FileDrop } from "@/components/file-drop";
import {
  ChangeWash,
  InlineError,
  SavedMark,
  Skeleton,
  SkeletonBar,
} from "@/components/in-place";
import { ReadingListImport } from "@/components/reading-list-import";
import { ReadwiseCard } from "@/components/readwise-card";
import { RemoveFeedConfirm } from "@/components/remove-feed-confirm";
import {
  destructiveControl,
  fieldControl,
  primaryControl,
  quietControl,
  textControl,
} from "@/components/settings-controls";
import { SettingsPage, SettingsSection } from "@/components/settings-section";
import { SyncBar } from "@/components/sync-bar";
import { useListKeys } from "@/lib/list-nav";
import {
  importOpmlBatches,
  type OpmlOutcome,
  type OpmlProgress,
} from "@/lib/opml-import";
import { formatDate } from "@/lib/utils";

const CHECK_FLAG_TTL_MS = 10 * 60_000;
const OPML_NAME = /\.(opml|xml)$/i;

export default function FeedsPage() {
  const feeds = useQuery(api.feeds.list);
  const pollStatus = useQuery(api.feedPolling.status);
  const suggestions = useQuery(api.feedSuggestions.list);
  const suggestionsByFeed = useMemo(() => {
    const grouped = new Map<Id<"feeds">, NonNullable<typeof suggestions>>();
    for (const suggestion of suggestions ?? []) {
      const group = grouped.get(suggestion.feedId);
      if (group) group.push(suggestion);
      else grouped.set(suggestion.feedId, [suggestion]);
    }
    return grouped;
  }, [suggestions]);
  const addFeed = useMutation(api.feeds.add);
  const addBatch = useMutation(api.feeds.addBatch);
  const toggleActive = useMutation(api.feeds.toggleActive);
  const updateUrl = useMutation(api.feeds.updateUrl);
  const pollNow = useAction(api.feeds.pollNow);
  const [polling, setPolling] = useState(false);
  const [requestedRun, setRequestedRun] = useState<number | null>(null);
  const [pollFailed, setPollFailed] = useState(false);
  // The server flags feeds while they are checked, so a scheduled check and a
  // reload show it too. A check that died leaves the flag behind: ignore it
  // once it is this old.
  const [, expire] = useState(0);
  const checkingSince = Math.max(
    0,
    ...(feeds ?? []).map((f) => f.checkingSince ?? 0),
  );
  const checkingUntil = pollStatus?.active
    ? pollStatus.deadline
    : checkingSince + CHECK_FLAG_TTL_MS;
  const serverChecking = pollStatus
    ? pollStatus.active && Date.now() < checkingUntil
    : checkingSince > 0 && Date.now() < checkingUntil;
  useEffect(() => {
    if (!serverChecking) return;
    const timer = setTimeout(
      () => expire((n) => n + 1),
      checkingUntil - Date.now(),
    );
    return () => clearTimeout(timer);
  }, [serverChecking, checkingUntil]);
  // The action acknowledgement can arrive before the live query. Keep waiting
  // for that exact run instead of flashing the old error back onto the page.
  const awaitingRun =
    requestedRun !== null && requestedRun > (pollStatus?.run ?? 0);
  const checking = polling || awaitingRun || serverChecking;

  const [url, setUrl] = useState("");
  const addErrorId = useId();
  const [adding, setAdding] = useState(false);
  const [importing, setImporting] = useState(false);
  const importingRef = useRef(false);
  // Foreground failures stay beside the control that failed, with Retry where
  // trying again can change the result
  const [addFailure, setAddFailure] = useState<string | null>(null);
  const [importFailure, setImportFailure] = useState<{
    message: string;
    retry?: () => void;
  } | null>(null);
  const [rowFailure, setRowFailure] = useState<{
    feedId: Id<"feeds">;
    retry: () => void;
  } | null>(null);
  const [removingId, setRemovingId] = useState<Id<"feeds"> | null>(null);
  const [editingId, setEditingId] = useState<Id<"feeds"> | null>(null);
  const [editingUrl, setEditingUrl] = useState("");
  const [savingUrl, setSavingUrl] = useState(false);
  const [editError, setEditError] = useState<string | null>(null);
  const [targetedId, setTargetedId] = useState<string | null>(null);
  const scrolledHashRef = useRef<string | null>(null);
  const [added, setAdded] = useState(false);
  const [importResult, setImportResult] = useState<string | null>(null);
  const [importOutcomes, setImportOutcomes] = useState<OpmlOutcome[]>([]);
  useListKeys(
    {
      p: { action: "toggle" },
      x: { action: "remove" },
    },
    [
      ["p", "Pause or resume the source"],
      ["x", "Remove the source"],
    ],
    true,
    "Sources",
  );

  // A successful check shows itself: each feed it updated takes the change wash
  const checkNow = async () => {
    setRemovingId(null);
    setPolling(true);
    setPollFailed(false);
    try {
      const run = await pollNow({});
      setRequestedRun(run);
    } catch {
      setRequestedRun(null);
      setPollFailed(true);
    }
    setPolling(false);
  };

  const importOpml = async (file: File, resume?: OpmlProgress) => {
    if (importingRef.current) return;
    importingRef.current = true;
    setRemovingId(null);
    setImporting(true);
    setImportFailure(null);
    setImportResult(null);
    let progress = resume;
    try {
      if (!progress) {
        if (file.size > 2 * 1024 * 1024)
          throw new Error("Choose an OPML file smaller than 2 MiB.");
        setImportOutcomes([]);
        const text = await file.text();
        const parser = new DOMParser();
        const doc = parser.parseFromString(text, "text/xml");
        if (doc.querySelector("parsererror"))
          throw new Error("This OPML file isn't valid XML.");
        const outlines = doc.querySelectorAll("outline[xmlUrl]");
        if (!outlines.length)
          throw new Error("No feed URLs found in this OPML file.");
        if (outlines.length > 2000)
          throw new Error("Import at most 2,000 feeds from one file.");
        progress = {
          entries: Array.from(outlines, (outline) => ({
            url: outline.getAttribute("xmlUrl") ?? "",
            title:
              outline.getAttribute("title") ||
              outline.getAttribute("text") ||
              "",
          })),
          offset: 0,
          outcomes: [],
        };
      }
      await importOpmlBatches(progress, (entries) => addBatch({ entries }));
      const added = progress.outcomes.filter(
        (o) => o.status === "created",
      ).length;
      const duplicates = progress.outcomes.filter(
        (o) => o.status === "duplicate",
      ).length;
      const invalid = progress.outcomes.filter(
        (o) => o.status === "invalid",
      ).length;
      setImportOutcomes([...progress.outcomes]);
      setImportResult(
        `Imported ${added} feeds${duplicates ? `; ${duplicates} already added` : ""}${invalid ? `; ${invalid} invalid` : ""}`,
      );
    } catch (error) {
      setImportFailure({
        message:
          error instanceof Error
            ? error.message
            : "Couldn't read the OPML file.",
        retry: () => void importOpml(file, progress),
      });
      if (progress) setImportOutcomes([...progress.outcomes]);
    } finally {
      importingRef.current = false;
      setImporting(false);
    }
  };

  // A drop is refused the same way a pick is: in one sentence, without importing
  const dropOpml = (files: File[]) => {
    if (importing) return;
    const file = files.find((f) => OPML_NAME.test(f.name));
    if (file) void importOpml(file);
    else
      setImportFailure({
        message: "Lyrid imports OPML files, which end in .opml or .xml.",
      });
  };

  const toggle = async (feedId: Id<"feeds">) => {
    setRowFailure(null);
    try {
      await toggleActive({ feedId });
    } catch {
      setRowFailure({ feedId, retry: () => void toggle(feedId) });
    }
  };

  const handleAdd = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (!url.trim()) return;
    setRemovingId(null);

    setAdding(true);
    setAddFailure(null);
    setAdded(false);
    try {
      // Use the URL as both title and URL for now — pollFeeds will update title
      await addFeed({
        url: url.trim(),
        title: new URL(url.trim()).hostname,
      });
      setUrl("");
      setAdded(true);
    } catch (error) {
      setAddFailure(
        error instanceof Error ? error.message : "Couldn't add that feed.",
      );
    }
    setAdding(false);
  };

  const startEdit = (feed: { _id: Id<"feeds">; url: string }) => {
    setRemovingId(null);
    setEditingId(feed._id);
    setEditingUrl(feed.url);
    setEditError(null);
  };

  const saveEdit = async (
    feed: { _id: Id<"feeds">; isActive: boolean },
    e?: React.FormEvent,
  ) => {
    e?.preventDefault();
    const nextUrl = editingUrl.trim();
    if (!nextUrl) return;
    setSavingUrl(true);
    setEditError(null);
    try {
      await updateUrl({ feedId: feed._id, url: nextUrl });
      setEditingId(null);
      setEditingUrl("");
      if (feed.isActive) void checkNow();
    } catch (error) {
      setEditError(
        error instanceof Error ? error.message : "Couldn't update that URL.",
      );
    }
    setSavingUrl(false);
  };

  useEffect(() => {
    const focusHash = () => {
      const hash = window.location.hash;
      if (!hash) {
        scrolledHashRef.current = null;
        setTargetedId(null);
        return;
      }
      if (hash === "#readwise") {
        const el = document.getElementById("readwise");
        if (!el || scrolledHashRef.current === hash) return;
        scrolledHashRef.current = hash;
        setTargetedId("readwise");
        el.scrollIntoView({
          block: "center",
          behavior: window.matchMedia?.("(prefers-reduced-motion: reduce)")
            .matches
            ? "auto"
            : "smooth",
        });
        return;
      }
      if (!feeds) return;
      const targetFeed =
        hash === "#failing-feeds"
          ? feeds.find((item) => Boolean(item.lastError))
          : hash.startsWith("#feed-")
            ? feeds.find((item) => `#feed-${item._id}` === hash)
            : undefined;
      if (!targetFeed) return;
      const el = document.getElementById(`feed-${targetFeed._id}`);
      if (!el || scrolledHashRef.current === hash) return;
      scrolledHashRef.current = hash;
      setTargetedId(targetFeed._id);
      el.scrollIntoView({
        block: "center",
        behavior: window.matchMedia?.("(prefers-reduced-motion: reduce)")
          .matches
          ? "auto"
          : "smooth",
      });
      el.querySelector<HTMLElement>("[data-nav-item]")?.focus({
        preventScroll: true,
      });
    };
    focusHash();
    const onHashChange = () => {
      scrolledHashRef.current = null;
      focusHash();
    };
    window.addEventListener("hashchange", onHashChange);
    return () => window.removeEventListener("hashchange", onHashChange);
  }, [feeds]);

  return (
    <SettingsPage title="Sources">
      <div id="readwise" className="scroll-mt-6">
        <ReadwiseCard />
      </div>
      <ReadingListImport />

      <SettingsSection
        title="Feeds"
        description="Add a feed URL, or import an OPML file from another reader. New posts arrive in your library."
        action={
          <button
            type="button"
            onClick={checkNow}
            disabled={checking || !feeds?.length}
            className={quietControl}
          >
            {checking ? "Checking…" : "Check now"}
          </button>
        }
      >
        {checking ? (
          <div className="sticky top-0 z-10 bg-[var(--reader-bg)] py-3">
            <SyncBar
              label="Checking feeds"
              value={
                !polling && !awaitingRun && pollStatus?.total
                  ? (pollStatus.processed / pollStatus.total) * 100
                  : undefined
              }
              text={
                polling || awaitingRun
                  ? "Starting feed check…"
                  : pollStatus?.total !== null &&
                      pollStatus?.total !== undefined
                    ? `${pollStatus.processed} of ${pollStatus.total} sources processed`
                    : `Checking feeds… ${pollStatus?.processed ?? 0} sources processed`
              }
            />
          </div>
        ) : (
          pollStatus && (
            <p role="status" className="text-[13px] text-[var(--reader-muted)]">
              {pollStatus.total !== null &&
              pollStatus.processed === pollStatus.total
                ? `Check complete · ${pollStatus.processed} sources processed`
                : "Check stopped. Check now to continue."}
            </p>
          )
        )}
        {pollFailed && (
          <InlineError
            message="Couldn't check your feeds."
            onRetry={() => void checkNow()}
            busy={checking}
          />
        )}
        <form onSubmit={handleAdd} className="flex flex-wrap gap-2">
          <input
            type="url"
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            placeholder="https://example.com/feed.xml"
            aria-label="Feed URL"
            aria-invalid={Boolean(addFailure) || undefined}
            aria-describedby={addFailure ? addErrorId : undefined}
            className={`${fieldControl} max-w-sm flex-1`}
          />
          <button
            type="submit"
            disabled={adding || !url.trim()}
            className={primaryControl}
          >
            {adding ? "Adding…" : "Add"}
          </button>
          <SavedMark visible={added}>Added</SavedMark>
        </form>
        {addFailure && (
          <div id={addErrorId}>
            <InlineError
              message={addFailure}
              busy={adding}
              onRetry={() => void handleAdd()}
            />
          </div>
        )}

        <p className="text-sm text-[var(--reader-muted)]">
          or{" "}
          <label
            className={`${textControl} cursor-pointer focus-within:outline focus-within:outline-1 focus-within:outline-[var(--reader-focus)] focus-within:outline-offset-2`}
          >
            {importing ? "Importing feeds…" : "import an OPML file"}
            <input
              type="file"
              accept=".opml,.xml"
              className="sr-only"
              disabled={importing}
              onChange={(e) => {
                const input = e.currentTarget;
                const file = input.files?.[0];
                if (file)
                  void importOpml(file).finally(() => {
                    input.value = "";
                  });
              }}
            />
          </label>
          {importResult && (
            <SavedMark visible hold>
              {importResult}
            </SavedMark>
          )}
        </p>

        {importOutcomes.length > 0 && (
          <details className="text-sm text-[var(--reader-muted)]">
            <summary>Import details ({importOutcomes.length})</summary>
            <ul>
              {importOutcomes.map((outcome, index) => (
                <li key={`${index}:${outcome.url}`}>
                  {outcome.url}:{" "}
                  {outcome.status === "created"
                    ? "Added"
                    : outcome.status === "duplicate"
                      ? "Already added"
                      : outcome.message || "Invalid feed"}
                </li>
              ))}
            </ul>
          </details>
        )}

        {importFailure &&
          (importFailure.retry ? (
            <InlineError
              message={importFailure.message}
              busy={importing}
              onRetry={importFailure.retry}
            />
          ) : (
            // A refused file is not retried; the reader picks another
            <p role="alert" className="inline-error">
              <span className="inline-error-dot" aria-hidden="true" />
              <span>{importFailure.message}</span>
            </p>
          ))}

        {feeds === undefined && (
          <Skeleton label="Loading sources">
            {[0, 1, 2].map((i) => (
              <div
                key={i}
                className="border-b border-[var(--reader-border)] py-3"
              >
                <SkeletonBar className="h-4 w-[40%]" />
                <SkeletonBar className="mt-2 h-3.5 w-[60%]" />
              </div>
            ))}
          </Skeleton>
        )}
        {feeds && feeds.length === 0 && (
          <p className="text-sm text-[var(--reader-muted)]">
            No feeds yet. Add one above.
          </p>
        )}
        <div>
          {feeds?.map((feed) => {
            const queued =
              feed.isActive &&
              (polling ||
                awaitingRun ||
                (serverChecking && feed.checkRun !== pollStatus?.run));
            const running =
              feed.isActive &&
              !queued &&
              serverChecking &&
              feed.checkingSince !== undefined;
            const hasError = !queued && !running && Boolean(feed.lastError);
            const editing = editingId === feed._id;
            const targeted = targetedId === feed._id;
            return (
              <div
                key={feed._id}
                id={`feed-${feed._id}`}
                data-nav-row
                data-feed-failed={hasError ? "true" : undefined}
                className={`scroll-mt-6 [content-visibility:auto] [contain-intrinsic-size:auto_76px] ${
                  targeted
                    ? "rounded-md bg-[var(--reader-chip)]/60 px-2 -mx-2"
                    : ""
                }`}
              >
                <ChangeWash
                  value={feed.lastFetchedAt}
                  className="change-wash group flex flex-wrap items-start justify-between gap-x-4 gap-y-1 border-b border-[var(--reader-border)] py-3"
                >
                  <div
                    className="min-w-0 flex-1 text-sm"
                    data-nav-item
                    tabIndex={-1}
                  >
                    <p className="truncate font-medium">{feed.title}</p>
                    <p className="truncate text-[13px] text-[var(--reader-muted)]">
                      {feed.url}
                    </p>
                    {(feed.lastFetchedAt ||
                      feed.articleCount !== undefined) && (
                      <p className="text-[13px] text-[var(--reader-muted)]">
                        {[
                          feed.lastFetchedAt &&
                            `Fetched ${formatDate(feed.lastFetchedAt)}`,
                          feed.articleCount !== undefined &&
                            `${feed.articleCount} in your library`,
                        ]
                          .filter(Boolean)
                          .join(" · ")}
                      </p>
                    )}
                    {!feed.isActive && (
                      <p className="text-[13px] text-[var(--reader-muted)]">
                        Paused
                      </p>
                    )}
                    {queued && (
                      <p
                        role="status"
                        className="mt-1 text-[13px] text-[var(--reader-muted)]"
                      >
                        Waiting to check…
                      </p>
                    )}
                    {running && (
                      <div className="mt-2">
                        <SyncBar
                          label={`Checking ${feed.title}`}
                          text="Checking…"
                        />
                      </div>
                    )}
                    {hasError && (
                      <div className="mt-1 flex flex-wrap items-baseline gap-x-3 gap-y-1">
                        <p
                          role="alert"
                          className="text-[13px] text-[var(--danger)]"
                        >
                          Error: {feed.lastError}
                        </p>
                        {!editing && feed.isActive && (
                          <button
                            type="button"
                            disabled={checking}
                            onClick={() => void checkNow()}
                            className={textControl}
                          >
                            Check again
                          </button>
                        )}
                      </div>
                    )}
                    {editing && (
                      <form
                        onSubmit={(e) => void saveEdit(feed, e)}
                        className="mt-2 flex flex-wrap items-center gap-2"
                      >
                        <input
                          type="url"
                          value={editingUrl}
                          onChange={(e) => setEditingUrl(e.target.value)}
                          aria-label={`Feed URL for ${feed.title}`}
                          className={`${fieldControl} max-w-md flex-1`}
                        />
                        <button
                          type="submit"
                          disabled={savingUrl || !editingUrl.trim()}
                          className={primaryControl}
                        >
                          {savingUrl ? "Saving…" : "Save"}
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setEditingId(null);
                            setEditError(null);
                          }}
                          className={textControl}
                        >
                          Cancel
                        </button>
                        {editError && (
                          <p
                            role="alert"
                            className="w-full text-[13px] text-[var(--danger)]"
                          >
                            {editError}
                          </p>
                        )}
                      </form>
                    )}
                  </div>
                  <div
                    className={`flex items-center gap-1 transition-opacity ${
                      hasError || editing
                        ? "opacity-100"
                        : "opacity-0 group-hover:opacity-100 focus-within:opacity-100 group-focus-within:opacity-100 [@media(hover:none)]:opacity-100"
                    }`}
                  >
                    {!editing && (
                      <button
                        type="button"
                        aria-label={`Edit URL for ${feed.title}`}
                        onClick={() => startEdit(feed)}
                        className={textControl}
                      >
                        Edit URL
                      </button>
                    )}
                    <button
                      type="button"
                      data-nav-action="toggle"
                      aria-label={`${feed.isActive ? "Pause" : "Resume"} ${feed.title}`}
                      onClick={() => {
                        setRemovingId(null);
                        setEditingId(null);
                        void toggle(feed._id);
                      }}
                      className={textControl}
                    >
                      {feed.isActive ? "Pause" : "Resume"}
                    </button>
                    <button
                      type="button"
                      data-nav-action="remove"
                      aria-label={`Remove ${feed.title}`}
                      onClick={() => {
                        setEditingId(null);
                        setRemovingId(feed._id);
                      }}
                      className={destructiveControl}
                    >
                      Remove
                    </button>
                  </div>
                </ChangeWash>
                {rowFailure?.feedId === feed._id && (
                  <InlineError
                    message="Couldn't update the feed."
                    onRetry={rowFailure.retry}
                  />
                )}
                {removingId === feed._id && (
                  <RemoveFeedConfirm
                    feed={feed}
                    onClose={() => setRemovingId(null)}
                  />
                )}
                {removingId !== feed._id &&
                  suggestionsByFeed
                    .get(feed._id)
                    ?.map((s) => (
                      <FeedSuggestion
                        key={s.feedId}
                        feed={feed}
                        offered={s.offered}
                        opened={s.opened}
                      />
                    ))}
              </div>
            );
          })}
        </div>
      </SettingsSection>

      <ApiTokens />
      <FileDrop
        onFiles={dropOpml}
        title="Drop to import your feeds"
        hint="An OPML file from another reader"
      />
    </SettingsPage>
  );
}
