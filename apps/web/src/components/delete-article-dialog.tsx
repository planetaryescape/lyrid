"use client";
import { api } from "@lyrid/backend/convex/_generated/api";
import type { Id } from "@lyrid/backend/convex/_generated/dataModel";
import { useMutation, useQuery } from "convex/react";
import { type RefObject, useEffect, useRef, useState } from "react";
import { useModalDialog } from "@/lib/use-modal-dialog";
import { confirmControl, quietControl } from "./settings-controls";

type Preview = NonNullable<
  ReturnType<typeof useQuery<typeof api.articles.deletionPreview>>
>;

const counted = (count: number, noun: string) =>
  count ? [`${count} ${noun}${count === 1 ? "" : "s"}`] : [];

const LIST = new Intl.ListFormat("en", { type: "conjunction" });

function ownMarks(preview: Preview, unsent: number) {
  if (preview.partial)
    return "This also deletes all your highlights, notes, saved answers, rating and reflections in it.";
  const marks = [
    ...counted(preview.highlights, "highlight"),
    ...counted(preview.userNotes, "note"),
    ...counted(preview.companionThreads, "saved answer"),
    ...counted(preview.reflections, "reflection"),
    ...(preview.impressions ? ["your rating and comments"] : []),
  ];
  if (marks.length) return `This also deletes ${LIST.format(marks)}.`;
  return unsent ? null : "You have no highlights or notes in it.";
}

function sources(preview: Preview) {
  const from = [
    ...(preview.fromFeed ? ["your feeds"] : []),
    ...(preview.inReader ? ["Readwise Reader"] : []),
  ];
  return [
    ...(preview.inReader
      ? ["The copy in Readwise Reader stays, with its highlights."]
      : []),
    ...(from.length
      ? [
          `Lyrid won’t add it again from ${LIST.format(from)}. You can still add its link yourself.`,
        ]
      : []),
  ].join(" ");
}

export function DeleteArticleDialog({
  articleId,
  title,
  isBook,
  unsent,
  returnFocus,
  onClose,
  onDeleted,
}: {
  articleId: Id<"articles">;
  title: string;
  isBook: boolean;
  unsent: number;
  returnFocus?: RefObject<HTMLElement | null>;
  onClose: () => void;
  onDeleted: () => void;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const keepRef = useRef<HTMLButtonElement>(null);
  const [confirmed, setConfirmed] = useState<Preview | null>(null);
  const [error, setError] = useState("");
  const latest = useQuery(api.articles.deletionPreview, { articleId });
  const preview = confirmed ?? latest;
  const own = preview ? ownMarks(preview, unsent) : null;
  const deleting = confirmed !== null;
  const removeArticle = useMutation(api.articles.remove);
  useModalDialog(dialogRef, true, returnFocus);
  useEffect(() => keepRef.current?.focus(), []);
  const kind = isBook ? "book" : "article";

  const confirm = async (seen: Preview) => {
    if (navigator.onLine === false) {
      setError(`Reconnect to delete this ${kind}.`);
      return;
    }
    setConfirmed(seen);
    setError("");
    try {
      await removeArticle({ articleId });
    } catch {
      setError(`Couldn’t delete this ${kind}. Try again.`);
      setConfirmed(null);
      return;
    }
    onDeleted();
  };

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby="delete-article-title"
      aria-describedby="delete-article-detail"
      onCancel={(event) => {
        event.preventDefault();
        if (!deleting) onClose();
      }}
      className="m-auto w-[calc(100%-2rem)] max-w-md rounded-lg bg-[var(--reader-surface)] p-6 font-sans text-sm text-[var(--reader-fg)] ring-1 ring-[var(--reader-border)] backdrop:bg-black/40"
    >
      <h2
        id="delete-article-title"
        className="font-serif text-[22px] leading-snug break-words"
      >
        Delete “{title}”?
      </h2>
      <div
        id="delete-article-detail"
        className="mt-3 space-y-2 text-[var(--reader-fg-soft)]"
      >
        <p>
          This permanently deletes the {kind} from your library. You can’t undo
          it.
        </p>
        {preview ? (
          <>
            {own && <p>{own}</p>}
            {preview.shared && (
              <p>
                Its share links stop working. Adding it again doesn’t bring them
                back.
              </p>
            )}
            {unsent > 0 && (
              <p>
                {unsent === 1
                  ? "1 change on this device was not sent yet. It is deleted too."
                  : `${unsent} changes on this device were not sent yet. They are deleted too.`}
              </p>
            )}
            <p>
              Your reading time and the words you looked up stay.{" "}
              {sources(preview)}
            </p>
          </>
        ) : (
          <p role="status">Checking what you saved in it…</p>
        )}
      </div>
      <div className="mt-5 flex flex-wrap gap-2">
        <button
          type="button"
          onClick={() => preview && void confirm(preview)}
          disabled={deleting || !preview}
          className={confirmControl}
        >
          {deleting ? "Deleting…" : `Delete ${kind}`}
        </button>
        <button
          type="button"
          ref={keepRef}
          onClick={onClose}
          disabled={deleting}
          className={quietControl}
        >
          Keep
        </button>
      </div>
      {error && (
        <p role="alert" className="mt-3 text-[var(--danger)]">
          {error}
        </p>
      )}
    </dialog>
  );
}
