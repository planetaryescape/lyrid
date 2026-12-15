"use client";
import { api } from "@marginalia/backend/convex/_generated/api";
import type { Id } from "@marginalia/backend/convex/_generated/dataModel";
import { useMutation } from "convex/react";
import { useId, useState } from "react";
import { failureSentence } from "@/lib/failure-copy";
import { fieldControl, primaryControl, textControl } from "./settings-controls";

export function ArticleRecovery({
  articleId,
  title,
  url,
  pending,
}: {
  articleId: Id<"articles">;
  title: string;
  url: string;
  pending: boolean;
}) {
  const saveText = useMutation(api.articleExtraction.saveText);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const errorId = useId();
  const web = /^https?:\/\//iu.test(url);

  return (
    <div
      data-marginalia-ui=""
      className="my-8 space-y-2 font-sans text-sm text-[var(--reader-fg-soft)]"
    >
      <p role="status">
        {pending
          ? "Fetching the article. The text will appear here when it’s ready."
          : web
            ? "Marginalia couldn’t get the text. If you can open the page, copy the article and paste it here."
            : "Marginalia couldn’t get the text."}
      </p>
      {web && (
        <a
          className={textControl}
          href={url}
          target="_blank"
          rel="noopener noreferrer"
        >
          Open original
        </a>
      )}
      {web && !pending && (
        <details>
          <summary className="min-h-11 cursor-pointer py-3 font-medium">
            Paste article text
          </summary>
          <form
            className="space-y-3"
            onSubmit={async (event) => {
              event.preventDefault();
              if (busy) return;
              const form = new FormData(event.currentTarget);
              setBusy(true);
              setError("");
              try {
                await saveText({
                  articleId,
                  title: String(form.get("title") ?? ""),
                  text: String(form.get("text") ?? ""),
                });
              } catch (err) {
                setError(
                  failureSentence(
                    err,
                    "Couldn’t save this text. Your copy is still here. Try again.",
                  ),
                );
              } finally {
                setBusy(false);
              }
            }}
          >
            <label className="block">
              Title
              <input
                name="title"
                className={`${fieldControl} mt-1`}
                defaultValue={title.slice(0, 500)}
                maxLength={500}
                disabled={busy}
              />
            </label>
            <label className="block">
              Article text
              <textarea
                name="text"
                rows={9}
                required
                disabled={busy}
                aria-invalid={Boolean(error) || undefined}
                aria-describedby={error ? errorId : undefined}
                className={`${fieldControl} mt-1 py-3 font-serif text-base leading-relaxed`}
              />
            </label>
            <p className="text-[var(--reader-muted)]">
              Saves the text with this link in your account. Your connected
              models may use it for search and margin notes.
            </p>
            {error && (
              <p id={errorId} role="alert" className="text-[var(--danger)]">
                {error}
              </p>
            )}
            <button className={primaryControl} type="submit" disabled={busy}>
              {busy ? "Saving…" : "Save text"}
            </button>
          </form>
        </details>
      )}
    </div>
  );
}
