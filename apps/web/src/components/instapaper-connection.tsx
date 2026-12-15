"use client";
import { api } from "@marginalia/backend/convex/_generated/api";
import {
  INSTAPAPER_PAGE_SIZE,
  READING_LIST_LIMIT,
  type ReadingListEntry,
  uniqueReadingList,
} from "@marginalia/backend/reading-list";
import { useAction, useMutation, useQuery } from "convex/react";
import { ConvexError } from "convex/values";
import { useId, useRef, useState } from "react";
import { useNativeReader } from "@/lib/ios-reader";
import type { ReadingListPreview } from "@/lib/reading-list-file";
import { fieldControl, quietControl, textControl } from "./settings-controls";

type Section = "home" | "archive" | "liked" | number;

export function InstapaperConnection({
  busy,
  run,
  onMessage,
  onPreview,
}: {
  busy: boolean;
  run: (
    task: (signal: AbortSignal) => Promise<void>,
    fallback: string,
  ) => Promise<void>;
  onMessage: (message: string) => void;
  onPreview: (result: ReadingListPreview, includeArchive: boolean) => void;
}) {
  const native = useNativeReader();
  const account = useQuery(api.instapaper.status, {});
  const connect = useAction(api.instapaper.connectPersonal);
  const start = useAction(api.instapaper.start);
  const disconnect = useMutation(api.instapaper.disconnect);
  const page = useAction(api.instapaper.page);
  const listFolders = useAction(api.instapaper.folders);
  const [folders, setFolders] = useState<{ id: number; title: string }[]>([]);
  const [section, setSection] = useState<Section>("home");
  const [tokenError, setTokenError] = useState("");
  const tokenHintId = useId();
  const tokenErrorId = useId();
  const token = useRef<HTMLInputElement>(null);
  if (!account || (!account.connected && !account.personal && !account.oauth))
    return null;

  function loadFolders() {
    void run(async (signal) => {
      const names = await listFolders({});
      signal.throwIfAborted();
      setFolders(names);
      if (
        section !== "home" &&
        section !== "archive" &&
        section !== "liked" &&
        !names.some((folder) => folder.id === section)
      )
        setSection("home");
      if (!names.length) onMessage("No folders in Instapaper yet.");
    }, "Couldn’t load your folders. You can still preview Home, Liked or Archive.");
  }

  function loadInstapaper() {
    void run(async (signal) => {
      const folder = folders.find((option) => option.id === section)?.title;
      const rows: ReadingListEntry[] = [];
      do {
        onMessage(
          rows.length
            ? `Read ${rows.length} links from Instapaper…`
            : "Reading Instapaper…",
        );
        const { entries } = await page({ offset: rows.length, section });
        signal.throwIfAborted();
        if (rows.length + entries.length > READING_LIST_LIMIT)
          throw new ConvexError(
            "Choose a smaller list or import files in batches.",
          );
        rows.push(
          ...(folder ? entries.map((item) => ({ ...item, folder })) : entries),
        );
        if (entries.length < INSTAPAPER_PAGE_SIZE) break;
      } while (rows.length <= READING_LIST_LIMIT);
      onMessage("");
      const result = uniqueReadingList(rows);
      if (!result.entries.length)
        throw new ConvexError("No public links in this list. Try another one.");
      onPreview({ ...result, source: "Instapaper" }, section === "archive");
    }, "Couldn’t read this list. Try again.");
  }

  return (
    <details open={account.connected || undefined}>
      <summary className="min-h-11 cursor-pointer py-2.5 text-sm font-medium">
        {account.connected ? "Instapaper connected" : "Connect Instapaper"}
      </summary>
      <div className="space-y-3 text-sm">
        <p className="text-[var(--reader-muted)]">
          Marginalia reads your list when you ask. The original articles and
          folders stay in Instapaper.
        </p>
        {account.connected ? (
          <div className="flex flex-wrap items-center gap-2">
            {account.enabled && (
              <>
                <select
                  aria-label="Instapaper list"
                  className={`${fieldControl} max-w-52`}
                  disabled={busy}
                  value={section}
                  onChange={(event) => {
                    const value = event.target.value;
                    setSection(
                      value === "home" ||
                        value === "liked" ||
                        value === "archive"
                        ? value
                        : Number(value),
                    );
                  }}
                >
                  <option value="home">Home</option>
                  <option value="liked">Liked</option>
                  <option value="archive">Archive</option>
                  {folders.length > 0 && (
                    <optgroup label="Folders">
                      {folders.map((folder) => (
                        <option key={folder.id} value={folder.id}>
                          {folder.title}
                        </option>
                      ))}
                    </optgroup>
                  )}
                </select>
                <button
                  type="button"
                  className={textControl}
                  onClick={loadFolders}
                  disabled={busy}
                >
                  {folders.length ? "Refresh folders" : "Show folders"}
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={loadInstapaper}
                  className={quietControl}
                >
                  Preview list
                </button>
              </>
            )}
            <button
              type="button"
              disabled={busy}
              className={textControl}
              onClick={() =>
                void run(async () => {
                  await disconnect({});
                  setFolders([]);
                  setSection("home");
                  onMessage(
                    "Disconnected. Saved articles stay in your library. You can also revoke access in Instapaper.",
                  );
                }, "Couldn’t disconnect. Try again.")
              }
            >
              Disconnect
            </button>
          </div>
        ) : (
          <>
            {account.oauth && native && (
              <a
                href="/feeds?section=reading-lists"
                target="_blank"
                rel="noreferrer"
                className={textControl}
              >
                Connect Instapaper in your browser
              </a>
            )}
            {account.oauth && !native && (
              <button
                type="button"
                disabled={busy}
                className={quietControl}
                onClick={() =>
                  void run(async () => {
                    window.location.assign(await start({}));
                  }, "Couldn’t open Instapaper.")
                }
              >
                Sign in with Instapaper
              </button>
            )}
            {account.personal && (
              <form
                className="space-y-2"
                onSubmit={(event) => {
                  event.preventDefault();
                  const key = token.current?.value.trim();
                  if (!key) return;
                  setTokenError("");
                  void run(async () => {
                    if (token.current) token.current.value = "";
                    try {
                      await connect({ token: key });
                      onMessage(
                        "Instapaper connected. Choose a list to preview.",
                      );
                    } catch (err) {
                      setTokenError(
                        err instanceof ConvexError &&
                          typeof err.data === "string"
                          ? err.data
                          : "Couldn’t connect. Check the token and try again.",
                      );
                      throw err;
                    }
                  }, "Couldn’t connect. Check the token and try again.");
                }}
              >
                <label className="block" htmlFor="instapaper-token">
                  Personal access token
                </label>
                <p
                  id={tokenHintId}
                  className="text-xs text-[var(--reader-muted)]"
                >
                  Get a token from{" "}
                  <a
                    className="underline underline-offset-2"
                    href="https://www.instapaper.com/developers/applications"
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    Instapaper Applications
                  </a>
                  .
                </p>
                <div className="flex gap-2">
                  <input
                    ref={token}
                    id="instapaper-token"
                    className={fieldControl}
                    type="password"
                    autoComplete="off"
                    required
                    disabled={busy}
                    aria-invalid={Boolean(tokenError) || undefined}
                    aria-describedby={
                      tokenError
                        ? `${tokenHintId} ${tokenErrorId}`
                        : tokenHintId
                    }
                    onInput={() => {
                      if (tokenError) setTokenError("");
                    }}
                  />
                  <button
                    type="submit"
                    className={quietControl}
                    disabled={busy}
                  >
                    Connect
                  </button>
                </div>
                {tokenError && (
                  <p
                    id={tokenErrorId}
                    role="alert"
                    className="text-sm text-[var(--danger)]"
                  >
                    {tokenError}
                  </p>
                )}
              </form>
            )}
          </>
        )}
      </div>
    </details>
  );
}
