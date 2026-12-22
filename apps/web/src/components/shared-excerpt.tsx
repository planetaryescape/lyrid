"use client";
import { type ReactNode, useId } from "react";
import { kindLabel } from "@/lib/margin-kinds";
import type {
  SharedHighlight,
  SharedMarginNote,
  SharedNote,
  SharedPage,
} from "@/lib/use-shared-article";
import { CompanionAnswer } from "./companion-answer";
import { primaryControl } from "./settings-controls";
import { PartLabel, Prose, SMALL_LABEL } from "./shared-notes";

type Placed = {
  unitIndex?: number;
  paragraphIndex?: number;
  anchorStartOffset?: number;
};

const inReadingOrder = <Row extends Placed>(rows: Row[]) =>
  rows.toSorted(
    (a, b) =>
      (a.unitIndex ?? 0) - (b.unitIndex ?? 0) ||
      (a.anchorStartOffset ?? a.paragraphIndex ?? 0) -
        (b.anchorStartOffset ?? b.paragraphIndex ?? 0),
  );

function Passage({ children }: { children: ReactNode }) {
  return (
    <blockquote className="border-l-2 border-[var(--reader-border-strong)] pl-4 font-serif text-[17px] leading-relaxed text-[var(--reader-fg-soft)]">
      {children}
    </blockquote>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  const id = useId();
  return (
    <section
      aria-labelledby={id}
      className="mt-16 border-t border-[var(--reader-border)] pt-8 font-sans"
    >
      <h2 id={id} className="font-serif text-2xl">
        {title}
      </h2>
      <ul className="mt-6 space-y-10">{children}</ul>
    </section>
  );
}

export function SharedExcerpt({
  kind,
  level,
  opening,
  url,
  parts,
  marginNotes,
  highlights,
  notes,
}: {
  kind: SharedPage["kind"];
  level: SharedPage["level"];
  opening: string | null;
  url: string | null;
  parts: string[];
  marginNotes: SharedMarginNote[];
  highlights: SharedHighlight[];
  notes: SharedNote[];
}) {
  return (
    <>
      {opening && (
        <p
          dir="auto"
          className="whitespace-pre-wrap text-[length:var(--reader-size)] leading-[var(--reader-leading)]"
          style={{ fontFamily: "var(--reader-font)" }}
        >
          {opening}
        </p>
      )}
      <div className="mt-8 flex flex-wrap items-center gap-4 font-sans text-sm">
        {url && (
          <a
            href={url}
            target="_blank"
            rel="noopener noreferrer"
            className={primaryControl}
          >
            Read the original
          </a>
        )}
        <p className="max-w-sm text-[var(--reader-muted)]">
          {kind === "book"
            ? "This page shows notes on a book. The book itself is not shared."
            : level === "text"
              ? "This page shows only the opening of the article."
              : "This page shows the opening of the article and the notes on it."}
        </p>
      </div>
      {marginNotes.length > 0 && (
        <Section title="In the margin">
          {inReadingOrder(marginNotes).map((note) => (
            <li key={note._id}>
              <PartLabel parts={parts} unitIndex={note.unitIndex} />
              <Passage>{note.anchorText}</Passage>
              <p className={`${SMALL_LABEL} mb-2 mt-4`}>
                {kindLabel(note.type, { ...note, guest: true }).name}
              </p>
              <CompanionAnswer
                text={note.content}
                lead={false}
                streaming={false}
              />
              {notes
                .filter((reply) => reply.annotationId === note._id)
                .map((reply) => (
                  <div key={reply._id} className="mt-4">
                    <p className={`${SMALL_LABEL} mb-2`}>Reader’s thoughts</p>
                    <Prose>{reply.contentPlain}</Prose>
                  </div>
                ))}
            </li>
          ))}
        </Section>
      )}
      {highlights.length > 0 && (
        <Section title="The reader’s highlights">
          {inReadingOrder(highlights).map((highlight) => (
            <li key={highlight._id}>
              <PartLabel parts={parts} unitIndex={highlight.unitIndex} />
              <Passage>{highlight.text}</Passage>
            </li>
          ))}
        </Section>
      )}
    </>
  );
}
