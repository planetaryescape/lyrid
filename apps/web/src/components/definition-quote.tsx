"use client";

import { useState } from "react";

export function DefinitionQuote({
  selection,
  sentence,
  offset,
}: {
  selection: string;
  sentence?: string;
  offset?: number;
}) {
  const [expanded, setExpanded] = useState(false);
  const term = selection.replace(/\s+/gu, " ").trim();
  const line = sentence || term;
  const start =
    offset ??
    (line.indexOf(term) === line.lastIndexOf(term) ? line.indexOf(term) : -1);
  const end = start + term.length;
  const matched =
    start >= 0 && line.slice(start, end).toLowerCase() === term.toLowerCase();
  const long = matched && line.length > term.length + 200;
  const before = line.slice(0, start);
  const after = line.slice(end);
  return (
    <blockquote className="definition-prose mb-3 border-l-2 border-[var(--reader-border-strong)] pl-3 text-[var(--reader-muted)]">
      {matched ? (
        <>
          {long && !expanded && before.length > 90
            ? `…${before.slice(-90).replace(/^\S*\s/u, "")}`
            : before}
          <strong className="font-medium text-[var(--reader-fg)] underline underline-offset-2">
            {line.slice(start, end)}
          </strong>
          {long && !expanded && after.length > 110
            ? `${after.slice(0, 110).replace(/\s\S*$/u, "")}…`
            : after}
          {long && (
            <button
              type="button"
              className="mt-1 block font-sans text-[13px] quiet-link"
              aria-expanded={expanded}
              onClick={() => setExpanded(!expanded)}
            >
              {expanded ? "Less context" : "More context"}
            </button>
          )}
        </>
      ) : (
        term
      )}
    </blockquote>
  );
}
