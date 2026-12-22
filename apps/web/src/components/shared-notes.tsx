"use client";
import type { ReactNode } from "react";
import { answerLabel } from "@/lib/margin-answers";
import type {
  SharedAnswer,
  SharedMarginNote,
  SharedNote,
} from "@/lib/use-shared-article";
import { cn } from "@/lib/utils";
import { CompanionAnswer } from "./companion-answer";
import { CardQuote } from "./margin-card";

export const SMALL_LABEL =
  "text-[11px] font-medium uppercase tracking-wider text-[var(--reader-muted)]";

export function PartLabel({
  parts,
  unitIndex,
}: {
  parts: string[];
  unitIndex: number | undefined;
}) {
  const part = unitIndex === undefined ? undefined : parts[unitIndex];
  return part ? <p className={cn(SMALL_LABEL, "mb-2")}>{part}</p> : null;
}

export function Prose({ children }: { children: ReactNode }) {
  return (
    <p className="whitespace-pre-wrap font-serif text-[15px] leading-relaxed text-[var(--reader-fg)]">
      {children}
    </p>
  );
}

export function MarginNoteBody({
  note,
  replies,
  onJump,
}: {
  note: SharedMarginNote;
  replies: SharedNote[];
  onJump?: (index: number) => void;
}) {
  return (
    <div className="pb-2">
      <CardQuote>{note.anchorText}</CardQuote>
      <CompanionAnswer
        text={note.content}
        lead={false}
        streaming={false}
        onJump={onJump}
      />
      {replies.length > 0 && (
        <div className="mt-4 space-y-3 border-t border-[var(--reader-border)] pt-3">
          <p className={SMALL_LABEL}>Reader’s thoughts</p>
          {replies.map((reply) => (
            <Prose key={reply._id}>{reply.contentPlain}</Prose>
          ))}
        </div>
      )}
    </div>
  );
}

export function WrittenNotes({
  parts,
  notes,
  answers,
  reflection,
  onJump,
}: {
  parts: string[];
  notes: SharedNote[];
  answers: SharedAnswer[];
  reflection: { question: string | null; response: string } | null;
  onJump?: (index: number) => void;
}) {
  if (!notes.length && !answers.length && !reflection) return null;
  return (
    <section
      aria-labelledby="shared-notes"
      className="mt-16 border-t border-[var(--reader-border)] pt-8 font-sans"
    >
      <h2 id="shared-notes" className="font-serif text-2xl">
        The reader’s notes
      </h2>
      <ul className="mt-6 space-y-8">
        {notes.map((note) => {
          const passage = note.selectedText || note.prompt;
          return (
            <li key={note._id}>
              <PartLabel parts={parts} unitIndex={note.unitIndex} />
              {passage && <CardQuote>{passage}</CardQuote>}
              <Prose>{note.contentPlain}</Prose>
            </li>
          );
        })}
        {answers.map((answer) => (
          <li key={answer._id}>
            <PartLabel parts={parts} unitIndex={answer.unitIndex} />
            <p className={cn(SMALL_LABEL, "mb-2")}>
              {answerLabel(answer)} · Lyrid’s answer
            </p>
            {answer.selection && <CardQuote>{answer.selection}</CardQuote>}
            {answer.question && (
              <p className="mb-2 text-sm font-medium">{answer.question}</p>
            )}
            <div className="space-y-3">
              {answer.turns.map((turn, index) =>
                turn.role === "user" ? (
                  <p key={index} className="text-sm font-medium">
                    {turn.content}
                  </p>
                ) : (
                  <CompanionAnswer
                    key={index}
                    text={turn.content}
                    lead={false}
                    streaming={false}
                    onJump={onJump}
                  />
                ),
              )}
            </div>
          </li>
        ))}
        {reflection && (
          <li>
            <p className={cn(SMALL_LABEL, "mb-2")}>Reflection</p>
            {reflection.question && (
              <p className="mb-2 text-sm font-medium">{reflection.question}</p>
            )}
            <Prose>{reflection.response}</Prose>
          </li>
        )}
      </ul>
    </section>
  );
}
