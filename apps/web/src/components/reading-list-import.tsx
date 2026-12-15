"use client";
import { api } from "@marginalia/backend/convex/_generated/api";
import { READING_LIST_BATCH } from "@marginalia/backend/reading-list";
import { useMutation } from "convex/react";
import { ConvexError } from "convex/values";
import { FileUp } from "lucide-react";
import Link from "next/link";
import { useEffect, useMemo, useRef, useState } from "react";
import { failureSentence } from "@/lib/failure-copy";
import type { ReadingListPreview } from "@/lib/reading-list-file";
import { InstapaperConnection } from "./instapaper-connection";
import { ReadingListReview } from "./reading-list-review";
import {
  fieldControl,
  primaryControl,
  quietControl,
  textControl,
} from "./settings-controls";
import { SettingsSection } from "./settings-section";

const callbacks = new Map(
  Object.entries({
    connected: "Instapaper connected. Choose a list to preview.",
    denied: "Instapaper connection cancelled.",
    expired: "That sign-in expired. Connect Instapaper again.",
    failed: "Couldn’t connect Instapaper. Try again.",
  }),
);

const empty = { processed: 0, added: 0, existing: 0, skipped: 0 };

function previewFile(
  file: File,
  signal: AbortSignal,
): Promise<ReadingListPreview> {
  if (!globalThis.Worker)
    return import("@/lib/reading-list-file").then(({ previewReadingList }) =>
      previewReadingList(file),
    );
  const worker = new Worker(
    new URL("../lib/reading-list-worker.ts", import.meta.url),
    { type: "module" },
  );
  return new Promise<ReadingListPreview>((resolve, reject) => {
    const cancel = () => reject(new DOMException("Stopped", "AbortError"));
    signal.addEventListener("abort", cancel, { once: true });
    worker.onmessage = (
      event: MessageEvent<{ result: ReadingListPreview } | { error: string }>,
    ) => {
      if ("error" in event.data) reject(new Error(event.data.error));
      else resolve(event.data.result);
    };
    worker.onerror = () =>
      reject(
        new Error("Couldn’t read that file. Try a CSV or bookmarks file."),
      );
    worker.postMessage(file);
  }).finally(() => worker.terminate());
}

export function ReadingListImport() {
  const [preview, setPreview] = useState<{
    data: ReadingListPreview;
    archive: boolean;
  }>();
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const job = useRef<AbortController | null>(null);
  const picker = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const url = new URL(window.location.href);
    const result = url.searchParams.get("instapaper");
    if (url.searchParams.get("section") === "reading-lists") {
      document
        .getElementById("reading-lists")
        ?.scrollIntoView({ block: "start" });
    }
    if (result) {
      setMessage(callbacks.get(result) ?? "");
      url.searchParams.delete("instapaper");
      window.history.replaceState(window.history.state, "", url);
    }
    return () => job.current?.abort();
  }, []);

  function clear() {
    setPreview(undefined);
    setError("");
    setMessage("");
  }

  async function run(
    task: (signal: AbortSignal) => Promise<void>,
    fallback: string,
  ) {
    if (job.current) return;
    const controller = new AbortController();
    job.current = controller;
    setError("");
    setMessage("");
    setBusy(true);
    try {
      await task(controller.signal);
    } catch (cause) {
      if (controller.signal.aborted)
        setMessage(
          preview
            ? "Stopped. You can continue from here."
            : "Preview stopped. Choose a file or preview a list again.",
        );
      else setError(failureSentence(cause, fallback));
    } finally {
      job.current = null;
      setBusy(false);
    }
  }

  function openFile(file: File) {
    clear();
    void run(async (signal) => {
      setMessage("Reading the file on this device…");
      try {
        const result = await previewFile(file, signal);
        signal.throwIfAborted();
        setPreview({ data: result, archive: false });
        setMessage("");
      } catch (cause) {
        setMessage("");
        if (signal.aborted) throw cause;
        throw new ConvexError(
          cause instanceof Error ? cause.message : "Choose another export.",
        );
      }
    }, "Couldn’t read this file.");
  }

  return (
    <div
      id="reading-lists"
      className="scroll-mt-20 border-t border-[var(--reader-border)] pt-12"
    >
      <SettingsSection
        title="Reading lists"
        className="pb-12"
        description="Bring your saved articles from Pocket, Instapaper, Raindrop.io, Safari, GoodLinks, Karakeep, Omnivore, Matter, Readwise Reader or another reader."
      >
        {!preview && (
          <>
            <div className="flex flex-wrap items-center gap-3">
              <input
                ref={picker}
                hidden
                type="file"
                accept=".csv,.tsv,.html,.htm,.json,.txt,.zip"
                onChange={(event) => {
                  const file = event.currentTarget.files?.[0];
                  event.currentTarget.value = "";
                  if (file) openFile(file);
                }}
              />
              <button
                className={quietControl}
                type="button"
                disabled={busy}
                onClick={() => picker.current?.click()}
              >
                <FileUp size={16} /> Choose export
              </button>
              <span className="text-[13px] text-[var(--reader-muted)]">
                CSV, HTML, JSON, text or ZIP
              </span>
            </div>
            <p className="text-[13px] leading-relaxed text-[var(--reader-muted)]">
              The file stays on this device. Review the links before saving.
              Pocket has closed, so you’ll need an earlier export.
            </p>
            <InstapaperConnection
              busy={busy}
              run={run}
              onMessage={setMessage}
              onPreview={(result, archive) => {
                setPreview({ data: result, archive });
              }}
            />
          </>
        )}
        {preview && (
          <ImportPreview
            preview={preview.data}
            archive={preview.archive}
            busy={busy}
            run={run}
            close={clear}
          />
        )}
        {message && !error && (
          <p role="status" className="text-sm text-[var(--reader-muted)]">
            {message}
          </p>
        )}
        {error && (
          <p role="alert" className="text-sm text-[var(--danger)]">
            {error}
          </p>
        )}
        {busy && (message || preview) && (
          <button
            type="button"
            className={textControl}
            onClick={() => job.current?.abort()}
          >
            Stop
          </button>
        )}
      </SettingsSection>
    </div>
  );
}

function ImportPreview({
  preview,
  archive,
  busy,
  run,
  close,
}: {
  preview: ReadingListPreview;
  archive: boolean;
  busy: boolean;
  run: (
    task: (signal: AbortSignal) => Promise<void>,
    fallback: string,
  ) => Promise<void>;
  close: () => void;
}) {
  const [folderFilter, setFolderFilter] = useState("");
  const save = useMutation(api.readingList.importBatch);
  const [progress, setProgress] = useState(empty);
  const [excluded, setExcluded] = useState<Set<string>>(() => new Set());
  const [notes, setNotes] = useState(false);
  const [includeArchive, setIncludeArchive] = useState(archive);
  const folderNames = useMemo(
    () => Array.from(preview.folders?.keys() ?? []),
    [preview],
  );
  const filtered = useMemo(
    () =>
      (folderFilter ? preview.folders?.get(folderFilter) : preview.entries) ??
      [],
    [preview, folderFilter],
  );
  const choices = useMemo(
    () => filtered.filter((item) => includeArchive || !item.archived),
    [filtered, includeArchive],
  );
  const selected = useMemo(
    () => choices.filter((item) => !excluded.has(item.url)),
    [choices, excluded],
  );
  const archived = useMemo(
    () => filtered.filter((entry) => entry.archived).length,
    [filtered],
  );
  const noteCount = useMemo(
    () => selected.filter((entry) => entry.note).length,
    [selected],
  );
  const finished =
    selected.length > 0 && progress.processed === selected.length;

  function importLinks() {
    if (!selected.length) return;
    void run(async (signal) => {
      let current = progress;
      while (current.processed < selected.length) {
        signal.throwIfAborted();
        const entries = selected.slice(
          current.processed,
          current.processed + READING_LIST_BATCH,
        );
        const batch = await save({
          source: preview.source,
          entries: notes
            ? entries
            : entries.map(({ note: _, ...entry }) => entry),
        });
        current = {
          processed: current.processed + entries.length,
          added: current.added + batch.added,
          existing: current.existing + batch.existing,
          skipped: current.skipped + batch.skipped,
        };
        setProgress(current);
      }
    }, "Couldn’t finish importing. Your saved links are safe. Try again.");
  }

  const locked = busy || progress.processed > 0;
  const saveLabel = busy
    ? "Saving…"
    : progress.processed
      ? "Continue import"
      : `Save ${selected.length.toLocaleString()} ${selected.length === 1 ? "link" : "links"}`;

  return (
    <div className="space-y-3 text-sm">
      <p className="font-medium">
        {preview.source} · {preview.entries.length.toLocaleString()}{" "}
        {preview.entries.length === 1 ? "link" : "links"}
      </p>
      {!finished && (
        <>
          {folderNames.length > 0 && (
            <label className="flex flex-wrap items-center gap-2">
              Save from
              <select
                className={fieldControl}
                value={folderFilter}
                disabled={locked}
                onChange={(event) => {
                  setFolderFilter(event.target.value);
                  setIncludeArchive(false);
                  setNotes(false);
                }}
              >
                <option value="">All folders</option>
                {folderNames.map((folder) => (
                  <option key={folder} value={folder}>
                    {folder}
                  </option>
                ))}
              </select>
            </label>
          )}
          {archived > 0 && (
            <label className="flex min-h-11 items-center gap-2">
              <input
                type="checkbox"
                disabled={locked}
                checked={includeArchive}
                onChange={(event) => setIncludeArchive(event.target.checked)}
              />{" "}
              Include {archived.toLocaleString()} archived{" "}
              {archived === 1 ? "link" : "links"} and keep them archived
            </label>
          )}
          {choices.length > 0 && (
            <ReadingListReview
              key={`${includeArchive}-${folderFilter}`}
              entries={choices}
              excluded={excluded}
              onChange={setExcluded}
              locked={locked}
            />
          )}
          {noteCount > 0 && (
            <label className="flex min-h-11 items-center gap-2">
              <input
                type="checkbox"
                disabled={locked}
                checked={notes}
                onChange={(event) => setNotes(event.target.checked)}
              />{" "}
              Save {noteCount.toLocaleString()}{" "}
              {noteCount === 1 ? "note" : "notes"} with the articles
            </label>
          )}
          {(preview.skipped > 0 || preview.duplicates > 0) && (
            <p>
              {preview.duplicates} repeated · {preview.skipped} unavailable or
              private
            </p>
          )}
          <p className="leading-relaxed text-[var(--reader-muted)]">
            Marginalia will save new links, titles, dates, folders and tags to
            your account and fetch each article from its site. A connected
            search provider can receive article text for indexing and may charge
            for it. Existing articles stay as they are.
          </p>
        </>
      )}
      {progress.processed > 0 && (
        <p role="status">
          {finished
            ? "Finished"
            : `${progress.processed} of ${selected.length}`}{" "}
          · {progress.added} added · {progress.existing} already in your library
          {progress.skipped ? ` · ${progress.skipped} skipped` : ""}
        </p>
      )}
      {finished && progress.added > 0 && (
        <p className="text-[var(--reader-muted)]">
          New links are in Saved. Marginalia is fetching their text. Some sites
          require a subscription.
        </p>
      )}
      <div className="flex flex-wrap gap-3">
        {!finished && (
          <button
            type="button"
            className={primaryControl}
            disabled={busy || !selected.length}
            onClick={importLinks}
          >
            {saveLabel}
          </button>
        )}
        {finished && progress.added > 0 && (
          <Link className={quietControl} href="/library?shelf=saved">
            Open Saved
          </Link>
        )}
        {!busy && (
          <button type="button" className={textControl} onClick={close}>
            {finished ? "Done" : "Close"}
          </button>
        )}
      </div>
    </div>
  );
}
