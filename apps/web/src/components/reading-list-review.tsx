import type { ReadingListEntry } from "@marginalia/backend/reading-list";
import { useRef, useState } from "react";
import { textControl } from "./settings-controls";

const pageSize = 20;

export function ReadingListReview({
  entries,
  excluded,
  onChange,
  locked,
}: {
  entries: ReadingListEntry[];
  excluded: Set<string>;
  onChange: (next: Set<string>) => void;
  locked: boolean;
}) {
  const [start, setStart] = useState(0);
  const heading = useRef<HTMLParagraphElement>(null);
  const end = Math.min(entries.length, start + pageSize);

  function move(index: number) {
    setStart(index);
    heading.current?.focus();
  }

  return (
    <div>
      {entries.length > pageSize && (
        <p
          ref={heading}
          tabIndex={-1}
          aria-live="polite"
          className="scroll-mt-24 py-2 text-[var(--reader-muted)]"
        >
          Links {start + 1}–{end} of {entries.length.toLocaleString()}
        </p>
      )}
      <ul
        className="max-h-[min(55dvh,32rem)] divide-y divide-[var(--reader-border)] overflow-auto overscroll-contain border-y border-[var(--reader-border)]"
        key={start}
      >
        {entries.slice(start, end).map((entry) => {
          const title = entry.title || new URL(entry.url).hostname;
          return (
            <li key={entry.url} className="flex items-start gap-2">
              <label className="grid min-h-11 min-w-8 cursor-pointer place-items-center">
                <input
                  type="checkbox"
                  checked={!excluded.has(entry.url)}
                  disabled={locked}
                  aria-label={`Save ${title}`}
                  onChange={(event) => {
                    const next = new Set(excluded);
                    if (event.target.checked) next.delete(entry.url);
                    else next.add(entry.url);
                    onChange(next);
                  }}
                />
              </label>
              <details className="min-w-0 flex-1 py-2.5">
                <summary className="cursor-pointer truncate" title={entry.url}>
                  {title}
                  <span className="ml-2 text-[13px] text-[var(--reader-muted)]">
                    {[
                      entry.archived ? "Archived" : "",
                      entry.title ? new URL(entry.url).hostname : "",
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </span>
                </summary>
                <p className="mt-1 break-all text-[13px] text-[var(--reader-muted)]">
                  {entry.url}
                </p>
                <p className="break-words text-[13px] text-[var(--reader-muted)]">
                  {[entry.author, entry.folder, ...(entry.tags ?? [])]
                    .filter(Boolean)
                    .join(" · ")}
                </p>
                {entry.note && (
                  <p className="mt-2 whitespace-pre-wrap break-words">
                    {entry.note}
                  </p>
                )}
              </details>
            </li>
          );
        })}
      </ul>
      {entries.length > pageSize && (
        <div className="flex justify-between">
          <button
            className={textControl}
            type="button"
            disabled={start === 0}
            onClick={() => move(start - pageSize)}
          >
            Previous
          </button>
          <button
            className={textControl}
            type="button"
            disabled={end === entries.length}
            onClick={() => move(end)}
          >
            Next
          </button>
        </div>
      )}
    </div>
  );
}
