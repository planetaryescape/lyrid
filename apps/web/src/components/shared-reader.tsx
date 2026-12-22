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
import { useSharedArticle } from "@/lib/use-shared-article";
import { cn } from "@/lib/utils";
import { AddSharedArticle } from "./add-shared-article";
import { ArticleRenderer } from "./article-renderer";
import { CardQuote, MarginCard } from "./margin-card";
import { READER_COLUMN, READER_HEADING } from "./reader-opening";
import { ReaderSettingsPanel } from "./reader-settings-panel";
import { ReportLinkDialog } from "./report-link-dialog";
import { textControl } from "./settings-controls";
import { SharedExcerpt } from "./shared-excerpt";
import { MarginNoteBody, Prose, WrittenNotes } from "./shared-notes";
import { type SidenoteAnnotation, Sidenotes } from "./sidenotes";
import { SummaryPanel } from "./summary-panel";

const NOTE_LABEL = "reader’s note";

const INTRO = {
  everything:
    "A Lyrid reader shared this, with their own notes. “You” in a margin note is that reader.",
  margin: "A Lyrid reader shared this, with the notes in its margin.",
  text: "A Lyrid reader shared this.",
} as const;

type Open = {
  kind: "margin" | "note";
  id: string;
  paragraphIndex: number | null;
};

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
  const ready = shared?.whole === true;
  const paragraphs = useParagraphs(articleRef, ready);
  const marginMode = useMarginMode(articleRef, ready, settings);
  const [open, setOpen] = useState<Open | null>(null);
  const [reporting, setReporting] = useState(false);
  const reportButtonRef = useRef<HTMLButtonElement>(null);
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
          The person who shared it turned the link off, or it was taken down.
        </p>
      </Notice>
    );

  const { article, summary, reflection, level, kind, whole, parts } = shared;
  const canAdd = whole || article.url !== null;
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
            {canAdd && <AddSharedArticle token={token} />}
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
            settings.dropCap !== "off" &&
              whole &&
              !article.uploaded &&
              "reader-dropcap",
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
                uploaded: article.uploaded && kind !== "book",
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
          {whole ? (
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
          ) : (
            <SharedExcerpt
              kind={kind}
              level={level}
              opening={article.opening}
              url={article.url}
              parts={parts}
              marginNotes={marginNotes}
              highlights={highlights}
              notes={notes}
            />
          )}
          {article.credit && (
            <p className="mt-10 font-sans text-[13px] text-[var(--ink-muted)]">
              {article.credit}
            </p>
          )}
          <WrittenNotes
            parts={parts}
            notes={standalone}
            answers={writtenAnswers}
            reflection={reflection}
            onJump={whole ? jump : undefined}
          />
          <footer className="mt-16 flex flex-wrap items-center justify-between gap-4 border-t border-[var(--reader-border)] pt-8 font-sans text-sm text-[var(--reader-fg-soft)]">
            {canAdd && (
              <>
                <p className="max-w-sm leading-relaxed">
                  Add this to your own Lyrid to highlight it, write notes and
                  ask questions about it.
                </p>
                <AddSharedArticle token={token} />
              </>
            )}
            <p className="w-full text-[13px] text-[var(--reader-muted)]">
              A reader made this page. Lyrid did not check it.{" "}
              <button
                ref={reportButtonRef}
                type="button"
                className={cn(textControl, "text-[13px]")}
                onClick={() => setReporting(true)}
              >
                Report this page
              </button>
            </p>
          </footer>
        </article>
      </main>

      {whole && (
        <>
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
            onOpenNote={(id) =>
              setOpen({ kind: "note", id, paragraphIndex: null })
            }
            onClose={close}
            openCard={card(true)}
          />
          {marginMode !== "sidenotes" && card(false)}
        </>
      )}
      {reporting && (
        <ReportLinkDialog
          token={token}
          returnFocus={reportButtonRef}
          onClose={() => setReporting(false)}
        />
      )}
    </>
  );
}
