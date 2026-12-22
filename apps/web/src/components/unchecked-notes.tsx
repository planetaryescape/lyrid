"use client";
import { api } from "@lyrid/backend/convex/_generated/api";
import type { Id } from "@lyrid/backend/convex/_generated/dataModel";
import { useMutation, usePaginatedQuery, useQuery } from "convex/react";
import { useState } from "react";
import { failureSentence } from "@/lib/failure-copy";
import { kindLabel } from "@/lib/margin-kinds";
import { useEveryPage } from "@/lib/use-shared-article";

export function UncheckedNotes({
  articleId,
  withQuestion,
}: {
  articleId: Id<"articles">;
  withQuestion: boolean;
}) {
  const { results: notes } = useEveryPage(
    usePaginatedQuery(
      api.shares.unchecked,
      { articleId },
      { initialNumItems: 50 },
    ),
  );
  const question = useQuery(
    api.shares.uncheckedQuestion,
    withQuestion ? { articleId } : "skip",
  );
  const allow = useMutation(api.shares.allow);
  const [error, setError] = useState("");
  const rows = [
    ...notes.map((note) => ({
      id: String(note._id),
      noteIds: [note._id],
      question: false,
      label: kindLabel(note.type, { ...note, guest: true }).name,
      quote: note.anchorText,
      text: note.content,
      okToShare: note.okToShare,
    })),
    ...(question
      ? [
          {
            id: "question",
            noteIds: [],
            question: true,
            label: "reflection question",
            quote: "",
            text: question.question,
            okToShare: question.okToShare,
          },
        ]
      : []),
  ];
  if (!rows.length) return null;
  const included = rows.filter((row) => row.okToShare).length;

  return (
    <details className="mt-4 rounded-md px-3 py-2 ring-1 ring-[var(--reader-border)]">
      <summary className="cursor-pointer py-1 font-medium">
        {included} of {rows.length} older {rows.length === 1 ? "note" : "notes"}{" "}
        included
      </summary>
      <p className="mt-1 leading-relaxed text-[var(--reader-fg-soft)]">
        These can quote your other notes or name other articles you have. Read a
        note, then tick it to include it in every link to this article.
      </p>
      <ul className="mt-2 max-h-72 overflow-y-auto">
        {rows.map((row) => (
          <li
            key={row.id}
            className="border-t border-[var(--reader-border)] py-3"
          >
            <label className="flex cursor-pointer items-start gap-3">
              <input
                type="checkbox"
                checked={row.okToShare}
                onChange={(event) => {
                  setError("");
                  allow({
                    articleId,
                    noteIds: row.noteIds,
                    question: row.question,
                    okToShare: event.target.checked,
                  }).catch((reason) =>
                    setError(
                      failureSentence(reason, "Couldn’t change this note."),
                    ),
                  );
                }}
                className="mt-1 accent-[var(--reader-fg)]"
              />
              <span className="min-w-0 break-words">
                <span className="text-[var(--reader-muted)]">
                  {row.label}
                  {row.quote && ` · “${row.quote}”`}
                </span>
                <span className="mt-1 block whitespace-pre-wrap leading-relaxed">
                  {row.text}
                </span>
              </span>
            </label>
          </li>
        ))}
      </ul>
      {error && (
        <p role="alert" className="mt-1 text-[var(--danger)]">
          {error}
        </p>
      )}
    </details>
  );
}
