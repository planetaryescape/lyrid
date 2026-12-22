"use client";
import { api } from "@lyrid/backend/convex/_generated/api";
import type { Id } from "@lyrid/backend/convex/_generated/dataModel";
import { useMutation, useQuery } from "convex/react";
import { type RefObject, useId, useRef, useState } from "react";
import { failureSentence } from "@/lib/failure-copy";
import { useModalDialog } from "@/lib/use-modal-dialog";
import { cn } from "@/lib/utils";
import { primaryControl, quietControl, textControl } from "./settings-controls";

type Links = NonNullable<ReturnType<typeof useQuery<typeof api.shares.mine>>>;
type Level = keyof Links;

const LEVELS: { id: Level; label: string; detail: string }[] = [
  {
    id: "everything",
    label: "With your notes",
    detail:
      "The article, Lyrid’s margin notes and summary, and your highlights, notes, kept answers and reflection.",
  },
  {
    id: "margin",
    label: "Without your notes",
    detail:
      "The article, with Lyrid’s summary and the margin notes it wrote from the text alone.",
  },
  {
    id: "text",
    label: "Article only",
    detail: "The text, with no notes, highlights or summary.",
  },
];

export const shareAddress = (origin: string, token: string) =>
  `${origin}/shared/${token}`;

export function ShareArticleDialog({
  articleId,
  title,
  returnFocus,
  onClose,
}: {
  articleId: Id<"articles">;
  title: string;
  returnFocus?: RefObject<HTMLElement | null>;
  onClose: () => void;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const addressRef = useRef<HTMLInputElement>(null);
  const titleId = useId();
  const detailId = useId();
  const links = useQuery(api.shares.mine, { articleId });
  const create = useMutation(api.shares.create);
  const stop = useMutation(api.shares.stop);
  const [level, setLevel] = useState<Level>("margin");
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  useModalDialog(dialogRef, true, returnFocus);

  const token = links?.[level] ?? null;
  const address = token ? shareAddress(window.location.origin, token) : "";

  const attempt = async (fallback: string, work: () => Promise<string>) => {
    setBusy(true);
    setStatus("");
    setError("");
    try {
      setStatus(await work());
    } catch (reason) {
      setError(failureSentence(reason, fallback));
    } finally {
      setBusy(false);
    }
  };

  const copy = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      return "Link copied.";
    } catch {
      addressRef.current?.select();
      return "Copy the link from the box.";
    }
  };

  const share = () =>
    attempt("Couldn’t make the link. Try again.", async () =>
      copy(
        address ||
          shareAddress(
            window.location.origin,
            await create({ articleId, level }),
          ),
      ),
    );

  const turnOff = () =>
    attempt("Couldn’t turn the link off. Try again.", async () => {
      await stop({ articleId, level });
      return "The link is off. It no longer opens the article.";
    });

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby={titleId}
      aria-describedby={detailId}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      className="m-auto w-[calc(100%-2rem)] max-w-md rounded-lg bg-[var(--reader-surface)] p-6 font-sans text-sm text-[var(--reader-fg)] ring-1 ring-[var(--reader-border)] backdrop:bg-black/40"
    >
      <h2
        id={titleId}
        className="font-serif text-[22px] leading-snug break-words"
      >
        Share “{title}”
      </h2>
      {links === null ? (
        <p id={detailId} className="mt-3 text-[var(--reader-fg-soft)]">
          This article has no text to share yet.
        </p>
      ) : (
        <>
          <p id={detailId} className="mt-3 text-[var(--reader-fg-soft)]">
            Anyone with the link can read it without an account. The link shows
            later changes too, until you turn it off.
          </p>
          <fieldset className="mt-4" disabled={busy}>
            <legend className="sr-only">What to share</legend>
            {LEVELS.map((option) => (
              <label
                key={option.id}
                className={cn(
                  "flex cursor-pointer items-start gap-3 rounded-md px-3 py-3",
                  option.id === level && "bg-[var(--reader-chip)]",
                )}
              >
                <input
                  type="radio"
                  name="share-level"
                  value={option.id}
                  checked={option.id === level}
                  onChange={() => {
                    setLevel(option.id);
                    setStatus("");
                    setError("");
                  }}
                  className="mt-1 accent-[var(--reader-fg)]"
                />
                <span>
                  <span className="block font-medium">
                    {option.label}
                    {links?.[option.id] && (
                      <span className="font-normal text-[var(--reader-muted)]">
                        {" · link on"}
                      </span>
                    )}
                  </span>
                  <span className="mt-0.5 block leading-relaxed text-[var(--reader-fg-soft)]">
                    {option.detail}
                  </span>
                </span>
              </label>
            ))}
          </fieldset>
          {level === "everything" && (
            <p className="mt-3 leading-relaxed text-[var(--reader-fg-soft)]">
              Some margin notes can quote your other notes or name other
              articles in your library. They are included.
            </p>
          )}
          {address && (
            <input
              ref={addressRef}
              readOnly
              aria-label="Share link"
              value={address}
              onFocus={(event) => event.currentTarget.select()}
              className="mt-4 min-h-11 w-full rounded-md border border-[var(--reader-border-strong)] bg-transparent px-3 font-mono text-xs"
            />
          )}
        </>
      )}
      <div className="mt-5 flex flex-wrap items-center gap-2">
        {links !== null && (
          <button
            type="button"
            className={primaryControl}
            disabled={busy || links === undefined}
            onClick={() => void share()}
          >
            {token ? "Copy link" : "Create and copy link"}
          </button>
        )}
        <button type="button" className={quietControl} onClick={onClose}>
          Close
        </button>
        {token && (
          <button
            type="button"
            className={cn(textControl, "ml-auto")}
            disabled={busy}
            onClick={() => void turnOff()}
          >
            Turn link off
          </button>
        )}
      </div>
      <p role="status" className="mt-3 text-[var(--reader-fg-soft)]">
        {status}
      </p>
      {error && (
        <p role="alert" className="mt-1 text-[var(--danger)]">
          {error}
        </p>
      )}
    </dialog>
  );
}
