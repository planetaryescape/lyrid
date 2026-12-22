"use client";
import Link from "next/link";
import {
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { readerMeta } from "@/lib/article-meta";
import { useHighlights } from "@/lib/highlights";
import { answerLabel } from "@/lib/margin-answers";
import { kindLabel, kindOf } from "@/lib/margin-kinds";
import {
  flashParagraph,
  getArticleBody,
  getParagraphs,
  paragraphIndexOf,
  useParagraphs,
} from "@/lib/paragraphs";
import { attachLeavingLinks } from "@/lib/reader-links";
import {
  DROP_CAP_FAMILIES,
  LINE_HEIGHTS,
  MAX_WIDTHS,
  TYPEFACE_FAMILIES,
  useReaderSettings,
} from "@/lib/reader-settings";
import { findSavedRange } from "@/lib/text-range";
import { useMarginMode } from "@/lib/use-margin-mode";
import { useMarkPaint } from "@/lib/use-mark-paint";
import {
  type SharedAnswer,
  type SharedMarginNote,
  type SharedNote,
  useSharedArticle,
} from "@/lib/use-shared-article";
import { cn } from "@/lib/utils";
import { AddSharedArticle } from "./add-shared-article";
import { ArticleRenderer } from "./article-renderer";
import { CompanionAnswer } from "./companion-answer";
import { CardQuote, MarginCard } from "./margin-card";
import { READER_COLUMN, READER_HEADING } from "./reader-opening";
import { ReaderSettingsPanel } from "./reader-settings-panel";
import { type SidenoteAnnotation, Sidenotes } from "./sidenotes";
import { SummaryPanel } from "./summary-panel";

const NOTE_LABEL = "reader’s note";
const SMALL_LABEL =
  "text-[11px] font-medium uppercase tracking-wider text-[var(--reader-muted)]";

const INTRO = {
  everything:
    "Shared from Lyrid with the reader’s own notes. “You” in a margin note is the person who shared it.",
  margin: "Shared from Lyrid with its margin notes.",
  text: "Shared from Lyrid.",
} as const;

type Open = {
  kind: "margin" | "note";
  id: string;
  paragraphIndex: number | null;
};

function Prose({ children }: { children: ReactNode }) {
  return (
    <p className="whitespace-pre-wrap font-serif text-[15px] leading-relaxed text-[var(--reader-fg)]">
      {children}
    </p>
  );
}

function MarginNoteBody({
  note,
  replies,
  onJump,
}: {
  note: SharedMarginNote;
  replies: SharedNote[];
  onJump: (index: number) => void;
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

function WrittenNotes({
  notes,
  answers,
  reflection,
  onJump,
}: {
  notes: SharedNote[];
  answers: SharedAnswer[];
  reflection: { question: string; response: string } | null;
  onJump: (index: number) => void;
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
              {passage && <CardQuote>{passage}</CardQuote>}
              <Prose>{note.contentPlain}</Prose>
            </li>
          );
        })}
        {answers.map((answer) => (
          <li key={answer._id}>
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
            <p className="mb-2 text-sm font-medium">{reflection.question}</p>
            <Prose>{reflection.response}</Prose>
          </li>
        )}
      </ul>
    </section>
  );
}

function Notice({ children }: { children: ReactNode }) {
  return (
    <main id="main-content" tabIndex={-1} className="auth-screen">
      <div className="w-full max-w-sm">
        <p className="mb-10 font-serif text-2xl">Lyrid</p>
        {children}
      </div>
    </main>
  );
}

export function SharedReader({ token }: { token: string }) {
  const { shared, marginNotes, highlights, notes, answers } =
    useSharedArticle(token);
  const { settings, update, resetText } = useReaderSettings();
  const articleRef = useRef<HTMLElement>(null);
  const ready = Boolean(shared);
  const paragraphs = useParagraphs(articleRef, ready);
  const marginMode = useMarginMode(articleRef, ready, settings);
  const [open, setOpen] = useState<Open | null>(null);
  const close = useCallback(() => setOpen(null), []);

  const marks = useHighlights({
    containerRef: articleRef,
    docs: highlights,
    version: paragraphs.version,
  });
  useMarkPaint(marks, settings);

  useEffect(() => {
    const body = ready ? getArticleBody(articleRef.current) : null;
    if (!body) return;
    return attachLeavingLinks(body, window.location.href, ({ href }) =>
      window.open(href, "_blank", "noopener,noreferrer"),
    );
  }, [ready]);

  const jump = useCallback((index: number) => {
    const target = getParagraphs(getArticleBody(articleRef.current))[index];
    if (!target) return;
    target.scrollIntoView({ block: "center" });
    flashParagraph(target);
  }, []);

  const selectMarginNote = useCallback((id: string | null) => {
    if (window.getSelection()?.toString().trim()) return;
    if (!id) {
      setOpen(null);
      return;
    }
    const mark = articleRef.current?.querySelector(
      `[data-annotation-id="${CSS.escape(id)}"]`,
    );
    setOpen({
      kind: "margin",
      id,
      paragraphIndex: paragraphIndexOf(mark ?? null),
    });
  }, []);

  const annotations = useMemo<SidenoteAnnotation[]>(
    () => marginNotes.map((note) => ({ ...note, guest: true })),
    [marginNotes],
  );
  const placedIds = useMemo(
    () => new Set<string>(marginNotes.map((note) => note._id)),
    [marginNotes],
  );
  const standalone = useMemo(
    () =>
      notes.filter(
        (note) => !note.annotationId || !placedIds.has(note.annotationId),
      ),
    [notes, placedIds],
  );
  const writtenAnswers = useMemo(
    () =>
      answers.filter(
        ({ annotation, turns }) =>
          !annotation || turns.length > 1 || !placedIds.has(annotation.id),
      ),
    [answers, placedIds],
  );

  if (shared === undefined)
    return (
      <Notice>
        <p role="status">Opening the article…</p>
      </Notice>
    );
  if (shared === null)
    return (
      <Notice>
        <h1 className="mb-3 font-serif text-3xl">This link is off</h1>
        <p className="text-sm text-[var(--reader-muted)]">
          The person who shared this article turned the link off or deleted the
          article.
        </p>
      </Notice>
    );

  const { article, summary, reflection, level } = shared;
  const openMargin =
    open?.kind === "margin"
      ? marginNotes.find((note) => note._id === open.id)
      : undefined;
  const openNote =
    open?.kind === "note"
      ? notes.find((note) => note._id === open.id)
      : undefined;

  const card = (inline: boolean) => {
    const frame = {
      inline,
      containerRef: articleRef,
      layoutVersion: paragraphs.layoutVersion,
      paragraphIndex: open?.paragraphIndex ?? null,
      onJump: jump,
      onClose: close,
    };
    if (openMargin) {
      const label = kindLabel(openMargin.type, { ...openMargin, guest: true });
      const heading = label.name.charAt(0).toUpperCase() + label.name.slice(1);
      return (
        <MarginCard
          key={openMargin._id}
          {...frame}
          anchorKey={openMargin._id}
          getAnchorRect={() =>
            articleRef.current
              ?.querySelector(
                `[data-annotation-id="${CSS.escape(openMargin._id)}"]`,
              )
              ?.getBoundingClientRect() ?? null
          }
          accent={kindOf(openMargin.type)?.color}
          title={heading}
          label={`${heading} margin note`}
          body={
            <MarginNoteBody
              note={openMargin}
              replies={notes.filter(
                (note) => note.annotationId === openMargin._id,
              )}
              onJump={jump}
            />
          }
        />
      );
    }
    if (openNote)
      return (
        <MarginCard
          key={openNote._id}
          {...frame}
          anchorKey={openNote._id}
          getAnchorRect={() => {
            const body = getArticleBody(articleRef.current);
            return body
              ? (findSavedRange(
                  body,
                  openNote.selectedText,
                  openNote.paragraphIndex === undefined
                    ? null
                    : (getParagraphs(body)[openNote.paragraphIndex] ?? null),
                  openNote.occurrence,
                )?.getBoundingClientRect() ?? null)
              : null;
          }}
          title="Reader’s note"
          label="Reader’s note"
          body={
            <div className="pb-2">
              <CardQuote>{openNote.selectedText}</CardQuote>
              <Prose>{openNote.contentPlain}</Prose>
            </div>
          }
        />
      );
    return null;
  };

  return (
    <>
      <header className="fixed left-0 right-0 top-0 z-40 bg-[color-mix(in_srgb,var(--reader-bg)_82%,transparent)] pt-[env(safe-area-inset-top)] backdrop-blur-sm">
        <div
          className="mx-auto flex items-center justify-between gap-3 px-4 py-2 sm:px-6"
          style={{ maxWidth: `max(${MAX_WIDTHS[settings.width]}, 42rem)` }}
        >
          <Link
            href="/"
            className="inline-flex min-h-11 items-center font-serif text-lg"
          >
            Lyrid
          </Link>
          <div className="flex items-center gap-2 font-sans">
            <ReaderSettingsPanel
              guest
              settings={settings}
              update={update}
              resetText={resetText}
              paragraphCount={0}
            />
            <AddSharedArticle token={token} />
          </div>
        </div>
      </header>

      <main id="main-content" tabIndex={-1} className="reader-reflow">
        <article
          ref={articleRef}
          tabIndex={-1}
          className={cn(
            READER_COLUMN,
            settings.numbers && "reader-numbers",
            settings.focus && "reader-focus",
            settings.align === "justify" && "reader-justify",
            settings.paragraphs === "indented" && "reader-indented",
            settings.dropCap !== "off" && !article.uploaded && "reader-dropcap",
          )}
          data-reading-author={article.author}
          data-dropcap-style={settings.dropCap}
          data-margin={marginMode}
          style={
            {
              maxWidth: MAX_WIDTHS[settings.width],
              "--reader-font": TYPEFACE_FAMILIES[settings.typeface],
              "--reader-size": `${settings.size / 16}rem`,
              "--reader-leading": LINE_HEIGHTS[settings.spacing],
              "--dropcap-lines": settings.dropCapLines,
              "--dropcap-font":
                settings.dropCap === "off"
                  ? undefined
                  : DROP_CAP_FAMILIES[settings.dropCap],
            } as React.CSSProperties
          }
        >
          <header className="mb-10">
            <h1
              className={READER_HEADING}
              style={{ fontFamily: "var(--reader-font)" }}
            >
              {article.title}
            </h1>
            <p className="font-sans text-sm text-[var(--ink-muted)]">
              {readerMeta({
                url: article.url ?? "",
                uploaded: article.uploaded,
                author: article.author,
                minutes: article.estimatedReadMinutes,
              })}
              {article.url && (
                <>
                  {" · "}
                  <a
                    href={article.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="underline decoration-[var(--pencil-rule)] underline-offset-[3px]"
                  >
                    Original
                  </a>
                </>
              )}
            </p>
            <p className="mt-2 font-sans text-[13px] text-[var(--ink-muted)]">
              {INTRO[level]}
            </p>
          </header>

          {summary && (
            <SummaryPanel
              articleId={null}
              title={article.title}
              wordCount={article.wordCount}
              summary={summary}
              containerRef={articleRef}
              onJump={jump}
              canGenerate={false}
              contentVersion={paragraphs.version}
            />
          )}
          <div dir="auto">
            <ArticleRenderer
              guest
              content={article.content}
              contentHtml={article.contentHtml}
              annotations={marginNotes}
              activeAnnotationId={openMargin?._id ?? null}
              onAnnotationSelect={selectMarginNote}
            />
          </div>
          <WrittenNotes
            notes={standalone}
            answers={writtenAnswers}
            reflection={reflection}
            onJump={jump}
          />
          <footer className="mt-16 flex flex-wrap items-center justify-between gap-4 border-t border-[var(--reader-border)] pt-8 font-sans text-sm text-[var(--reader-fg-soft)]">
            <p className="max-w-sm leading-relaxed">
              Add this article to your own Lyrid to highlight it, write notes
              and ask questions about it.
            </p>
            <AddSharedArticle token={token} />
          </footer>
        </article>
      </main>

      <Sidenotes
        containerRef={articleRef}
        mode={marginMode}
        version={paragraphs.version}
        layoutKey={settings}
        annotations={annotations}
        userNotes={notes}
        marks={marks}
        waiting={false}
        openId={openMargin?._id ?? null}
        noteLabel={NOTE_LABEL}
        openNoteId={openNote?._id ?? null}
        onOpenNote={(id) => setOpen({ kind: "note", id, paragraphIndex: null })}
        onClose={close}
        openCard={card(true)}
      />
      {marginMode !== "sidenotes" && card(false)}
    </>
  );
}
