"use client";

import { useEffect, useState } from "react";
import { englishMeanings, type WordMeaning } from "@/lib/english-dictionary";

function Meaning({ entry }: { entry: WordMeaning }) {
  return (
    <div className="space-y-1">
      <p className="text-[13px] italic text-[var(--reader-muted)]">
        {entry.base && `${entry.base} · `}
        {entry.part}
        {entry.sound && `  /${entry.sound}/`}
      </p>
      <p className="definition-prose">{entry.definition}</p>
    </div>
  );
}

interface Lookup {
  selection: string;
  sentence?: string;
  offset?: number;
}

export function EnglishMeanings(props: Lookup) {
  const [attempt, setAttempt] = useState(0);
  return (
    <DictionaryResult
      key={attempt}
      {...props}
      retry={() => setAttempt((previous) => previous + 1)}
    />
  );
}

function DictionaryResult({
  selection,
  sentence,
  offset,
  retry,
}: Lookup & { retry: () => void }) {
  const [entries, setEntries] = useState<WordMeaning[] | "unavailable">();
  useEffect(() => {
    let active = true;
    void englishMeanings(selection, sentence, offset).then(
      (result) => {
        if (active) setEntries(result);
      },
      () => {
        if (active) setEntries("unavailable");
      },
    );
    return () => {
      active = false;
    };
  }, [selection, sentence, offset]);
  if (!entries || entries === "unavailable" || entries.length === 0) {
    return (
      <p role="status" className="text-[13px] text-[var(--reader-muted)]">
        {!entries
          ? "Looking up the word…"
          : entries === "unavailable"
            ? "Couldn’t open the English dictionary."
            : "No English entry for this selection."}
        {entries === "unavailable" && (
          <button type="button" className="ml-2 quiet-link" onClick={retry}>
            Retry dictionary
          </button>
        )}
      </p>
    );
  }
  const first = entries[0];
  const alternate =
    first.sound &&
    entries.find(
      (entry) =>
        entry.score === first.score &&
        entry.sound &&
        entry.sound !== first.sound,
    );
  const remaining = entries.filter(
    (entry) => entry !== first && entry !== alternate,
  );
  return (
    <section aria-label="English dictionary" className="space-y-3">
      <Meaning entry={first} />
      {alternate && <Meaning entry={alternate} />}
      {remaining.length > 0 && (
        <details className="space-y-3">
          <summary className="cursor-pointer text-[13px] font-medium">
            {remaining.length === 1
              ? "Another meaning"
              : `Other meanings (${remaining.length})`}
          </summary>
          {remaining.map((entry) => (
            <Meaning key={entry.id} entry={entry} />
          ))}
        </details>
      )}
      <a
        href="/dictionary/OpenEnglishWordnet.txt"
        target="_blank"
        rel="noreferrer"
        className="text-[12px] text-[var(--reader-muted)] quiet-link"
      >
        Open English Wordnet · 2026
      </a>
    </section>
  );
}
