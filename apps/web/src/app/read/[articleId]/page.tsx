"use client";
import { api } from "@lyrid/backend/convex/_generated/api";
import type { Id } from "@lyrid/backend/convex/_generated/dataModel";
import {
  formatPages,
  WORDS_PER_ESTIMATED_PAGE,
} from "@lyrid/backend/reading-pages";
import { useAction, useMutation, useQuery } from "convex/react";
import {
  Check,
  ChevronRight,
  Headphones,
  MessagesSquare,
  NotebookPen,
  RotateCcw,
} from "lucide-react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { failureSentence } from "@/lib/failure-copy";

function safeHttpUrl(value: string | undefined): string | null {
  if (!value) return null;
  try {
    const parsed = new URL(value);
    return parsed.protocol === "http:" || parsed.protocol === "https:"
      ? parsed.href
      : null;
  } catch {
    return null;
  }
}

import { useAiServiceNotice } from "@/components/ai-service-notice";
import { AnnotationCard } from "@/components/annotation-card";
import { ArticleAsk } from "@/components/article-ask";
import { ArticleBackMatter } from "@/components/article-back-matter";
import { ArticleRecovery } from "@/components/article-recovery";
import { ArticleRenderer } from "@/components/article-renderer";
import { ArticleTags } from "@/components/article-tags";
import {
  BibleAttribution,
  BibleReaderTools,
} from "@/components/bible-reader-tools";
import { BibleWordStudy } from "@/components/bible-word-study";
import { BookContents, BookUnitNav } from "@/components/book-unit-nav";
import { CompanionCard } from "@/components/companion-card";
import {
  AiFailure,
  ConnectService,
  useServiceNeeded,
} from "@/components/connect-service";
import { DeleteArticleDialog } from "@/components/delete-article-dialog";
import { QueryBoundary } from "@/components/desk/query-boundary";
import { ImpressionSummary } from "@/components/impression-panel";
import { InlineError } from "@/components/in-place";
import { ListenBar } from "@/components/listen-bar";
import {
  AnswerUnfold,
  FoldedArticleAnswers,
  NoteUnfold,
} from "@/components/note-unfold";
import { NotesPanel } from "@/components/notes-panel";
import { ReaderPageGoal } from "@/components/page-goal";
import { ReaderLinkMenu } from "@/components/reader-link-menu";
import { ReaderMap } from "@/components/reader-map";
import {
  READER_COLUMN,
  ReaderOpening,
  ReaderTitle,
} from "@/components/reader-opening";
import { ReaderPane } from "@/components/reader-pane";
import { ReaderReturnChip } from "@/components/reader-return-chip";
import { ReaderSource } from "@/components/reader-source";
import { ReaderToolbar } from "@/components/reader-toolbar";
import {
  ScriptureStudyContent,
  StudySkeleton,
} from "@/components/scripture-study-content";
import { ScriptureStudyHistory } from "@/components/scripture-study-history";
import { studyReferenceLabel } from "@/components/scripture-study-result";
import { SelectionToolbar } from "@/components/selection-toolbar";
import { ShareArticleDialog } from "@/components/share-article-dialog";
import { Sidenotes } from "@/components/sidenotes";
import { SummaryPanel } from "@/components/summary-panel";
import { FINISH_ARTICLE } from "@/components/view-transition";
import { marksInOrder, openMark, stepFrom } from "@/lib/annotation-steps";
import { readerMeta } from "@/lib/article-meta";
import { mapBibleAnnotations } from "@/lib/bible-display";
import {
  resolveStudySelection,
  type StudySelection,
  studyVerseElement,
} from "@/lib/bible-study-selection";
import {
  type DisplayedWord,
  displayedWord,
  rangesOverlap,
} from "@/lib/bible-verses";
import { queuedPlace } from "@/lib/checkpoint-queue";
import {
  companionNeedsPane,
  useCompanion,
  usePassageHighlight,
} from "@/lib/companion";
import { isSummarySelection } from "@/lib/companion-context";
import { parseWindowMinutes } from "@/lib/desk-link";
import { dropFromDeskPlace } from "@/lib/desk-memory";
import { sweepHighlight } from "@/lib/highlight-sweep";
import {
  findMark,
  type MarkKind,
  markOccurrence,
  useHighlights,
} from "@/lib/highlights";
import { nextSpeed } from "@/lib/listen-speed";
import { defaultColor, type MarkColor, markColor } from "@/lib/mark-colours";
import { notePassages } from "@/lib/note-passages";
import { useOffline } from "@/lib/offline/context";
import { isOfflineTempId, unsentWork } from "@/lib/offline/overlay";
import { paragraphGeometry } from "@/lib/paragraph-geometry";
import {
  getArticleBody,
  getParagraphs,
  paragraphIndexOf,
  useParagraphs,
} from "@/lib/paragraphs";
import { paragraphAtViewTop, shouldRestorePlace } from "@/lib/place-restore";
import { escapeGoesBack } from "@/lib/reader-escape";
import { revealImpression } from "@/lib/reader-impression";
import { attachLeavingLinks, type LeavingLink } from "@/lib/reader-links";
import {
  annotationInMargin,
  answerNotesFromPreviews,
  articleHistoryFromPreviews,
} from "@/lib/reader-previews";
import { backTarget, doneDestination, originRoom } from "@/lib/reader-return";
import {
  DROP_CAP_FAMILIES,
  LINE_HEIGHTS,
  MAX_WIDTHS,
  TYPEFACE_FAMILIES,
  useReaderSettings,
  webSearchEnabled,
} from "@/lib/reader-settings";
import { bookProgress } from "@/lib/reading-clock";
import { useListen, useReadingPosition } from "@/lib/reading-modes";
import { sanitizeHtml } from "@/lib/sanitize";
import { type PassageSource, useSavedPassages } from "@/lib/saved-passages";
import { emitCommand, isOnControl, useShortcuts } from "@/lib/shortcuts";
import { narrationSample, splitLeading, spokenBlock } from "@/lib/spoken-text";
import { textProgress } from "@/lib/text-place";
import { findOccurrenceRange, rangeText } from "@/lib/text-range";
import { markFinished } from "@/lib/title-handoff";
import { invalidateTopicSearchCache } from "@/lib/topic-search-cache";
import { useArticleId } from "@/lib/use-article-id";
import { useBookProgress, useReadable } from "@/lib/use-book-reading";
import { useEngagementTracker } from "@/lib/use-engagement-tracker";
import { useEpubFragment } from "@/lib/use-epub-fragment";
import { useIsIntersecting } from "@/lib/use-is-intersecting";
import { useListenMediaSession } from "@/lib/use-listen-media-session";
import { useMarginMode } from "@/lib/use-margin-mode";
import {
  useLegacyMarkDefaults,
  useSetMarkDefault,
} from "@/lib/use-mark-default";
import { useMarkPaint } from "@/lib/use-mark-paint";
import { usePageSource } from "@/lib/use-page-source";
import { useParagraphReturn } from "@/lib/use-paragraph-return";
import { usePlaceRestore } from "@/lib/use-place-restore";
import { openAfterLanding, useQuoteLanding } from "@/lib/use-quote-landing";
import { useReadAlongside } from "@/lib/use-read-alongside";
import { useReaderPreviews } from "@/lib/use-reader-previews";
import { useReaderTheme } from "@/lib/use-reader-theme";
import { useSavedAnswerBody } from "@/lib/use-saved-answer-body";
import { useScriptureStudy } from "@/lib/use-scripture-study";
import { useSpeechClip } from "@/lib/use-speech-clip";
import {
  marginNotesPending,
  useStartAnnotation,
} from "@/lib/use-start-annotation";
import { useVerseCursor } from "@/lib/use-verse-cursor";
import { cn } from "@/lib/utils";

export default function ReadPage() {
  const articleId = useArticleId();
  // SAFETY: Convex validates this route-supplied article ID at every query/mutation boundary.
  const articleKey = articleId as Id<"articles">;
  const searchParams = useSearchParams();
  const sessionKey = searchParams.get("sessionKey");
  const backgroundSession = useQuery(
    api.sessions.getByClientKey,
    sessionKey ? { clientKey: sessionKey } : "skip",
  );
  const sessionId =
    searchParams.get("session") ?? backgroundSession?.sessionId ?? null;
  const router = useRouter();

  const offline = useOffline();
  // A book is read a part at a time: `article` carries the part on screen
  const {
    article,
    sourceArticle,
    feed,
    missingArticle,
    readingTimeZone,
    bibleDisplay,
    isBook,
    bookFormat,
    unitIndex,
    unitTitle,
    unitKey,
    outline,
    summaries,
    furthest,
    missingUnit,
    scopeReady,
    offlineRecord,
  } = useReadable(articleKey, searchParams.get("unit"));
  // What a book's marks, notes and kept answers are filed under; absent for an article
  const unit = unitIndex ?? undefined;
  // SAFETY: the route segment is an article id, as the queries below assume
  useStartAnnotation(
    articleId as Id<"articles">,
    isBook || article?.extractionStatus !== "extracted"
      ? undefined
      : article.annotationStatus,
  );
  const linkedNote = searchParams.get("note");
  const linkedMark = searchParams.get("mark");
  const readerData = useReaderPreviews(
    articleKey,
    unit,
    scopeReady,
    linkedNote,
    linkedMark,
  );
  const {
    annotations: storedAnnotations,
    notes: articleNotes,
    threads: savedThreads,
    marks: highlightDocs,
  } = readerData;
  const annotations =
    storedAnnotations && bibleDisplay?.primary
      ? mapBibleAnnotations(
          storedAnnotations,
          sourceArticle?.content ?? "",
          bibleDisplay.anchors,
        )
      : storedAnnotations;
  const marginThreads = useMemo(
    () =>
      savedThreads?.filter(
        (t) => !isOfflineTempId(t._id) && !annotationInMargin(t, annotations),
      ),
    [savedThreads, annotations],
  );
  const liveReflection = useQuery(api.reflections.getByArticle, {
    articleId: articleKey,
  });
  const reflection =
    liveReflection ??
    (offline.status.isOfflineMode
      ? ((offlineRecord?.reflection ?? null) as typeof liveReflection)
      : undefined);
  const aiServiceNotice = useAiServiceNotice();
  const serviceNeeded = useServiceNeeded();
  const impression = useQuery(api.impressions.getByArticle, {
    articleId: articleKey,
  });
  const liveLoved = useQuery(api.lovedArticles.isLoved, {
    articleId: articleKey,
  });
  const isLoved =
    liveLoved ??
    (offline.status.isOfflineMode
      ? (offlineRecord?.isLoved ?? false)
      : undefined);
  const loveArticle = useMutation(api.lovedArticles.love);
  const unloveArticle = useMutation(api.lovedArticles.unlove);
  const reannotate = useAction(api.articles.requestReannotate);
  const moreNotes = useAction(api.actions.moreNotes.add);
  const dismissAnnotation = useMutation(api.annotations.markDismissed);

  const [finishing, setFinishing] = useState(false);
  const [notesPanelOpen, setNotesPanelOpen] = useState(false);
  const notesRequestClose = useRef<
    ((isCurrent?: () => boolean) => Promise<boolean>) | null
  >(null);
  const surfaceIntent = useRef(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: navigation invalidates in-flight pane switches from the previous reading.
  useEffect(
    () => () => {
      ++surfaceIntent.current;
    },
    [articleKey],
  );
  const registerNotesRequestClose = useCallback(
    (close: (isCurrent?: () => boolean) => Promise<boolean>) => {
      notesRequestClose.current = close;
    },
    [],
  );
  const [articleAskOpen, setArticleAskOpen] = useState(false);
  const [studyHistoryOpen, setStudyHistoryOpen] = useState(false);
  const {
    pane: studyPane,
    start: startStudy,
    reopen: reopenStudy,
    close: closeScriptureStudy,
    trackRun: trackStudyRun,
    forget: forgetStudy,
  } = useScriptureStudy(sourceArticle?.bible ? sourceArticle : null);
  const [wordStudy, setWordStudy] = useState<
    | ({
        articleKey: string;
        reference: string;
      } & Partial<DisplayedWord>)
    | null
  >(null);
  const wordStudyOpen = wordStudy?.articleKey === articleKey;
  const closeStudy = useCallback(async () => {
    if (!(await closeScriptureStudy())) return false;
    setWordStudy(null);
    return true;
  }, [closeScriptureStudy]);
  const biblePreferences = useQuery(
    api.bible.preferences,
    sourceArticle?.bible ? {} : "skip",
  );
  const impressionRef = useRef<HTMLElement>(null);
  const washTimer = useRef<number | null>(null);
  // The room the reader came from, read on the first render. The module holds nothing
  // on the server, and the toolbar only renders once the article has loaded on the client.
  const [origin] = useState<string | null>(() => originRoom());
  useEffect(
    () => () => {
      if (washTimer.current) window.clearTimeout(washTimer.current);
    },
    [],
  );
  const back = backTarget(
    origin,
    sessionId,
    parseWindowMinutes(searchParams.get("minutes")),
  );
  const [cursor, setCursor] = useState<number | null>(null);
  // What `o` last cycled through: a paragraph, or a verse by its key in a Bible reading.
  const passageCycle = useRef<{
    scope: HTMLElement | string | null;
    index: number;
  }>({ scope: null, index: -1 });
  const [pendingSelection, setPendingSelection] = useState<{
    text: string;
    startOffset?: number;
    endOffset?: number;
  } | null>(null);
  const articleRef = useRef<HTMLDivElement>(null);
  const [leavingLink, setLeavingLink] = useState<LeavingLink | null>(null);
  const closeLeavingLink = useCallback(() => setLeavingLink(null), []);
  const [backMatter, setBackMatter] = useState<HTMLElement | null>(null);
  const backMatterInView = useIsIntersecting(backMatter);
  // Front matter: the Summary's body covers the text, so the Ask pill steps aside only while it is open
  const [frontMatter, setFrontMatter] = useState<HTMLElement | null>(null);
  const [summaryOpen, setSummaryOpen] = useState(false);
  const frontMatterInView = useIsIntersecting(summaryOpen ? frontMatter : null);

  const createNote = useMutation(api.userNotes.create);
  const keepAnnotation = useMutation(api.companionThreads.keepAnnotation);
  const { settings, update: updateSettings, resetText } = useReaderSettings();
  const setMarkDefault = useSetMarkDefault();
  const { colors: legacyMarkDefaults } = useLegacyMarkDefaults();
  const paragraphs = useParagraphs(articleRef, Boolean(article));
  const epubFragment = useEpubFragment(
    articleRef,
    `${articleId}:${unitIndex ?? ""}`,
    isBook && bookFormat === "epub",
  );
  // A link from Notes names the passage to land on, e.g. `?quote=`.
  const noteTarget = articleNotes?.find((note) => note._id === linkedNote);
  const markTarget = highlightDocs?.find((mark) => mark._id === linkedMark);
  const landingParagraph =
    noteTarget?.paragraphIndex ??
    markTarget?.paragraphIndex ??
    Number.parseInt(searchParams.get("p") ?? "", 10);
  const landed = useQuoteLanding(
    articleRef,
    noteTarget?.selectedText ?? markTarget?.text ?? searchParams.get("quote"),
    paragraphs.version,
    Number.isFinite(landingParagraph) && landingParagraph >= 0
      ? landingParagraph
      : null,
    noteTarget?.occurrence ?? markTarget?.occurrence,
  );
  // Reopening an unfinished article, or a book's part, returns to where the reader stopped.
  // A link that names a passage lands there instead.
  const liveArticleProgressSaved = useQuery(
    api.readingActivity.furthestPlace,
    isBook ? "skip" : { articleId: articleId as any },
  );
  const deviceProgress = useMemo(() => {
    if (!offlineRecord || isBook) return undefined;
    const synced = offlineRecord.resume;
    const queued = queuedPlace(articleId, offline.readerId);
    return queued && queued.percent > (synced?.percent ?? 0) ? queued : synced;
  }, [offlineRecord, isBook, articleId, offline.readerId]);
  const articleProgressSaved = liveArticleProgressSaved ?? deviceProgress;
  const saved = isBook
    ? furthest && furthest.unit === unitIndex
      ? { percent: furthest.scroll, paragraphIndex: furthest.paragraph }
      : null
    : articleProgressSaved;
  const savedPercent = saved?.percent;
  usePlaceRestore(
    articleRef,
    `${articleId}:${unitIndex ?? ""}`,
    article &&
      shouldRestorePlace({
        percent: savedPercent,
        finished: article.finishedAt !== undefined,
        hasTarget:
          searchParams.get("quote") !== null ||
          searchParams.get("p") !== null ||
          linkedNote !== null ||
          linkedMark !== null ||
          epubFragment === "pending" ||
          epubFragment === "resolved",
      })
      ? (savedPercent ?? null)
      : null,
    saved?.paragraphIndex,
    paragraphs.version,
  );
  const position = useReadingPosition(articleRef, paragraphs.layoutVersion);
  const liveSummary = useQuery(api.summaries.getByArticle, {
    articleId: articleKey,
  });
  const summary =
    liveSummary ??
    (offline.status.isOfflineMode
      ? ((offlineRecord?.summary ?? null) as typeof liveSummary)
      : undefined);
  const companion = useCompanion({
    articleId: articleKey,
    offline,
    savedThreads,
    unitIndex: unitIndex,
    containerRef: articleRef,
    title: article?.title ?? "",
    bibleStudySource: Boolean(sourceArticle?.bible?.displayVersionId),
    source:
      (sourceArticle ?? article)
        ? {
            content: (sourceArticle ?? article)?.content,
            contentHtml: (sourceArticle ?? article)?.contentHtml,
          }
        : undefined,
    settings,
  });
  const savedAnswer = useSavedAnswerBody(
    { articleId: articleKey, unitIndex: unit },
    (body) => {
      const annotationId = body.annotation?.id;
      if (
        annotationId &&
        body.turns.length === 1 &&
        annotations?.some((a) => a._id === annotationId)
      )
        handleAnnotationSelect(annotationId);
      else companion.open(body);
    },
  );
  const [wideAnswerId, setWideAnswerId] = useState<string | null>(null);
  const [answerDrafts, setAnswerDrafts] = useState(
    () => new Map<string, string>(),
  );
  const collapseAnswer = useCallback(() => {
    setWideAnswerId(null);
    savedAnswer.cancel();
    companion.collapse();
  }, [savedAnswer.cancel, companion.collapse]);
  const requestOpenNotes = useCallback(
    async (selection?: {
      text: string;
      startOffset?: number;
      endOffset?: number;
    }) => {
      const intent = ++surfaceIntent.current;
      if (!(await closeStudy()) || intent !== surfaceIntent.current) return;
      if (notesPanelOpen && notesRequestClose.current) {
        if (
          !(await notesRequestClose.current(
            () => intent === surfaceIntent.current,
          ))
        )
          return;
      }
      if (intent !== surfaceIntent.current) return;
      if (selection) setPendingSelection(selection);
      setWideAnswerId(null);
      setStudyHistoryOpen(false);
      setArticleAskOpen(false);
      collapseAnswer();
      setActiveAnnotation(null);
      setNotesPanelOpen(true);
    },
    [collapseAnswer, notesPanelOpen, closeStudy],
  );
  const requestCloseNotes = useCallback(async () => {
    const intent = ++surfaceIntent.current;
    let closed = true;
    if (notesRequestClose.current)
      closed = await notesRequestClose.current(
        () => intent === surfaceIntent.current,
      );
    else setNotesPanelOpen(false);
    if (intent !== surfaceIntent.current) return false;
    return closed;
  }, []);
  const prepareReadingSurface = useCallback(async () => {
    const intent = ++surfaceIntent.current;
    if (
      notesPanelOpen &&
      notesRequestClose.current &&
      !(await notesRequestClose.current(() => intent === surfaceIntent.current))
    )
      return false;
    if (intent !== surfaceIntent.current) return false;
    if (!(await closeStudy()) || intent !== surfaceIntent.current) return false;
    setNotesPanelOpen(false);
    setArticleAskOpen(false);
    setWideAnswerId(null);
    collapseAnswer();
    setActiveAnnotation(null);
    return true;
  }, [closeStudy, collapseAnswer, notesPanelOpen]);
  const requestWordStudy = useCallback(
    async (reference: string, wording?: DisplayedWord) => {
      if (!(await prepareReadingSurface()))
        return "Save or close the open draft before looking up a word.";
      setStudyHistoryOpen(false);
      setWordStudy({ articleKey, reference, ...wording });
    },
    [articleKey, prepareReadingSurface],
  );
  const requestStudy = useCallback(
    async (range: Range): Promise<string | null> => {
      const body = getArticleBody(articleRef.current);
      const selection =
        sourceArticle?.bible && body
          ? resolveStudySelection(
              sourceArticle.bible.reference,
              sourceArticle.content ?? "",
              body,
              range,
            )
          : null;
      if (!selection)
        return "Select an unambiguous range of up to 40 verses in one chapter. Headings and footnotes cannot be studied.";
      if (!(await prepareReadingSurface()))
        return "Your open pane could not close safely. Save its draft or retry closing it first.";
      setStudyHistoryOpen(false);
      await startStudy(selection);
      return null;
    },
    [sourceArticle, prepareReadingSurface, startStudy],
  );
  const requestStudyHistory = useCallback(async () => {
    if (await prepareReadingSurface()) setStudyHistoryOpen(true);
  }, [prepareReadingSurface]);
  const openSavedStudy = useCallback(
    async (
      studyId: Id<"scriptureStudies">,
      selection: StudySelection,
      runId: Id<"scriptureStudyRuns"> | null,
    ) => {
      if (!(await prepareReadingSurface())) return;
      setStudyHistoryOpen(false);
      await reopenStudy(studyId, selection, runId);
    },
    [prepareReadingSurface, reopenStudy],
  );
  const jumpToStudyVerse = useCallback(
    async (verseId: string) => {
      const body = getArticleBody(articleRef.current);
      const element =
        sourceArticle?.bible && body
          ? studyVerseElement(sourceArticle.bible.reference, body, verseId)
          : null;
      if (!element) return;
      if (
        window.matchMedia("(max-width: 1023px)").matches &&
        !(await closeStudy())
      )
        return;
      requestAnimationFrame(() => {
        element.scrollIntoView({ block: "center", behavior: "instant" });
        element.tabIndex = -1;
        element.focus({ preventScroll: true });
      });
    },
    [sourceArticle?.bible, closeStudy],
  );
  const speech = useQuery(api.userSettings.getSpeechVoice, {});
  const speechClip = useSpeechClip(articleKey, speech?.selected);
  const spokenPassage = useMemo(() => {
    const bible = sourceArticle?.bible;
    if (!bible?.displayVersionId) return;
    return {
      reference: bible.reference,
      text: bible.translation === "web" ? (sourceArticle?.content ?? "") : "",
    };
  }, [sourceArticle?.bible, sourceArticle?.content]);
  const listen = useListen(
    articleRef,
    articleId,
    unitKey,
    article?.content,
    article?.contentHtml,
    speechClip,
    spokenPassage
      ? {
          title: spokenPassage.reference,
          author: "World English Bible",
          passage: spokenPassage,
        }
      : article
        ? { title: article.title, author: article.author }
        : undefined,
    offline.status.isOfflineMode
      ? "offline"
      : !speech
        ? "loading"
        : speech.voices.some(
              (voice) => voice.id === speech.selected && voice.available,
            )
          ? "ready"
          : "missing",
    speech?.voices.find((voice) => voice.id === speech.selected)?.name,
  );
  useListenMediaSession(
    listen,
    article
      ? {
          title: spokenPassage?.reference ?? article.title,
          author: spokenPassage ? "World English Bible" : article.author,
          url: article.uploadedFileName ? undefined : article.url,
          container: articleRef,
        }
      : undefined,
  );
  const pageSource = usePageSource({
    articleId: articleKey,
    offline: offline.status.isOfflineMode,
    content: sourceArticle?.content,
    contentHtml: sourceArticle?.contentHtml,
    isBook,
    version: paragraphs.version,
    containerRef: articleRef,
  });
  const estimatedPageWords =
    pageSource.config?.paragraphWords.reduce(
      (total, words) => total + words,
      0,
    ) ?? article?.wordCount;
  const pageEstimate =
    !isBook &&
    estimatedPageWords != null &&
    estimatedPageWords >= WORDS_PER_ESTIMATED_PAGE
      ? formatPages(estimatedPageWords)
      : undefined;
  const {
    trackAnnotationOpen,
    finish,
    finishOffline,
    retry,
    saveError,
    progress: scrollPercent,
    pendingPageWords,
    pageTrackingUnavailable,
  } = useEngagementTracker({
    articleId,
    sessionId,
    sessionKey,
    requestedMinutes: searchParams.has("minutes")
      ? Number(searchParams.get("minutes"))
      : undefined,
    ready: Boolean(article),
    containerRef: articleRef,
    listening: listen.active,
    paragraphVersion: paragraphs.version,
    pageSource: pageSource.config,
    timeZone: readingTimeZone,
  });
  const recordBookProgress = useMutation(api.books.recordProgress);
  async function completeChapter() {
    if (unitIndex === null || !unitKey) return;
    try {
      await recordBookProgress({
        articleId: articleKey,
        unitIndex,
        unitKey,
        scrollPercent: 100,
      });
    } catch {
      toast.error(
        "Couldn't save your place. Check your connection and try again.",
      );
    }
  }
  useBookProgress(
    articleKey,
    unitIndex,
    unitKey,
    useCallback((lastBucket: number) => {
      const body = getArticleBody(articleRef.current);
      if (!body) return null;
      const rect = body.getBoundingClientRect();
      const percent = bookProgress(rect.top, rect.height, window.innerHeight);
      if (Math.min(100, Math.floor(percent / 5) * 5) === lastBucket)
        return null;
      const geometry = paragraphGeometry(articleRef.current);
      if (!geometry) return null;
      return {
        percent,
        paragraphIndex:
          paragraphAtViewTop(geometry.rects.map((rect) => rect.bottom)) ??
          undefined,
      };
    }, []),
    articleRef,
  );
  // The margin fills in ahead of the reader (rung 2f); a book's parts are written by the part
  const alongsideAnchor = useReadAlongside({
    articleId: articleKey,
    enabled: !isBook && article?.annotationStatus === "annotated",
    content: article?.content,
    progress: scrollPercent,
  });
  // A link to a part the book doesn't have opens its first
  useEffect(() => {
    if (missingUnit) {
      const params = new URLSearchParams(searchParams.toString());
      params.set("unit", "0");
      router.replace(`/read/${articleId}?${params}`);
    }
  }, [missingUnit, router, articleId, searchParams]);
  // The open answer's passage, found again by its text so a refresh can restore it.
  const [openRange, setOpenRange] = useState<Range | null>(null);
  const openThread = companion.thread;
  const answerPaneOpen = Boolean(
    openThread &&
      (wideAnswerId === openThread.id || companionNeedsPane(openThread)),
  );
  // biome-ignore lint/correctness/useExhaustiveDependencies: `paragraphs.version` signals the article HTML changed
  useEffect(() => {
    const body = getArticleBody(articleRef.current);
    if (!body || !openThread?.selection) {
      setOpenRange(null);
      return;
    }
    const preferred =
      openThread.paragraphIndex === null
        ? null
        : getParagraphs(body)[openThread.paragraphIndex];
    setOpenRange(
      findOccurrenceRange(
        body,
        openThread.selection,
        preferred,
        openThread.occurrence,
      ),
    );
  }, [
    openThread?.id,
    openThread?.selection,
    openThread?.paragraphIndex,
    openThread?.occurrence,
    paragraphs.version,
  ]);
  usePassageHighlight("companion-passage", openRange);

  // One margin card at a time: an auto annotation or a companion thread
  const [activeAnnotation, setActiveAnnotation] = useState<{
    id: string;
    paragraphIndex: number | null;
  } | null>(null);

  // Where the margin column is, a kept answer's passage is marked and the note is
  // its handle. Elsewhere every answer is marked, since the text is the handle.
  const naturalMarginMode = useMarginMode(
    articleRef,
    Boolean(article),
    settings,
  );
  const marginMode =
    bibleDisplay?.comparing && naturalMarginMode === "sidenotes"
      ? "sheet"
      : naturalMarginMode;
  // Streaming rebuilds `companion.answers` on every chunk, so the passages are
  // keyed by value: only a changed passage makes the text be searched again.
  const passageKey = JSON.stringify(
    [
      ...companion.answers.map((a) => ({
        _id: a.id,
        selection: a.selection,
        paragraphIndex: a.paragraphIndex ?? undefined,
        occurrence: a.occurrence,
        marked: Boolean(a.savedId || a.legacyId) || marginMode !== "sidenotes",
      })),
      ...(marginThreads ?? [])
        .filter(
          (doc) =>
            !companion.answers.some(
              (a) => a.id === doc._id || a.savedId === doc._id,
            ),
        )
        .map((doc) => ({
          _id: doc._id,
          selection: doc.selection,
          paragraphIndex: doc.paragraphIndex,
          occurrence: doc.occurrence,
          marked: true,
        })),
      ...notePassages(articleNotes ?? []),
    ].filter((p) => p.selection),
  );
  const passageSources = useMemo<PassageSource[]>(
    () => JSON.parse(passageKey),
    [passageKey],
  );

  const savedPassages = useSavedPassages({
    containerRef: articleRef,
    threads: passageSources,
    version: paragraphs.version,
    activeId: companion.thread?.savedId ?? companion.thread?.id,
    isOpen: (id) =>
      companion.thread?.id === id || companion.thread?.savedId === id,
    onOpen: ({ doc }) => {
      if (articleNotes?.some((note) => note._id === doc._id))
        void requestOpenNotes();
      else if (
        companion.thread?.id === doc._id ||
        companion.thread?.savedId === doc._id
      )
        collapseAnswer();
      else openAnswer(doc._id);
    },
  });

  // Highlighter and pen marks (registered after saved passages so those win on click)
  const createHighlight = useMutation(api.highlights.create);
  const removeHighlight = useMutation(api.highlights.remove);
  const recolourHighlight = useMutation(api.highlights.setColor);
  const marks = useHighlights({
    containerRef: articleRef,
    docs: highlightDocs,
    version: paragraphs.version,
  });

  useMarkPaint(marks, legacyMarkDefaults);

  const isMarked = useCallback(
    (kind: MarkKind, range: Range) => Boolean(findMark(marks, kind, range)),
    [marks],
  );

  const saveMark = useCallback(
    async (kind: MarkKind, range: Range, color: MarkColor) => {
      // Sweeps at once; the saved mark takes over when the doc arrives
      const cancelSweep =
        kind === "highlight" ? sweepHighlight(range, color) : undefined;
      const mark = {
        clientKey: crypto.randomUUID(),
        kind,
        color,
        text: rangeText(range),
        occurrence: markOccurrence(range),
        paragraphIndex: paragraphIndexOf(range.startContainer) ?? undefined,
        unitIndex: unit,
      };
      if (offline.status.isOfflineMode || navigator.onLine === false) {
        await offline.enqueueMutation({
          type: "highlight.create",
          articleId,
          ...mark,
        });
        return;
      }
      try {
        await createHighlight({ articleId: articleId as any, ...mark });
      } catch (error) {
        cancelSweep?.();
        throw error;
      }
    },
    [createHighlight, articleId, unit, offline],
  );

  // A failed toolbar or mark action is shown under the toolbar with Retry, not as a toast
  const [toolbarFailure, setToolbarFailure] = useState<{
    message: string;
    retry: () => Promise<void>;
    ai?: boolean;
  } | null>(null);
  const [toolbarRetrying, setToolbarRetrying] = useState(false);
  const [headingElement, setHeadingElement] =
    useState<HTMLHeadingElement | null>(null);
  const attemptToolbar = useCallback(
    async (message: string, run: () => Promise<void>): Promise<void> => {
      try {
        await run();
        invalidateTopicSearchCache();
        setToolbarFailure(null);
      } catch {
        setToolbarFailure({
          message,
          retry: () => attemptToolbar(message, run),
        });
      }
    },
    [],
  );
  const requestReannotation = async (): Promise<void> => {
    if (serviceNeeded) {
      setToolbarFailure({
        message: "Couldn't re-annotate.",
        retry: requestReannotation,
        ai: true,
      });
      return;
    }
    await attemptToolbar("Couldn't re-annotate.", async () => {
      const status = await reannotate({ articleId: articleId as any });
      if (status === "unchanged")
        toast("These notes already use your latest reading.");
      else if (status === "running")
        toast("Already re-annotating this article.");
      else toast.success("Re-annotating with latest vault…");
    });
  };
  const addMoreNotes = useCallback(async (): Promise<void> => {
    const waiting = toast.loading("Looking for more to note…");
    const reading = getParagraphs(getArticleBody(articleRef.current))[
      position.current ?? position.firstVisible ?? -1
    ];
    try {
      const added = await moreNotes({
        articleId: articleId as any,
        unitIndex: unit,
        progress: textProgress(
          article?.content ?? "",
          reading?.textContent ?? "",
          scrollPercent / 100,
        ),
      });
      toast.dismiss(waiting);
      setToolbarFailure(null);
      if (added === 0) toast("Nothing more here earned a note.");
      else
        toast.success(
          added === 1
            ? "1 more note in the margin"
            : `${added} more notes in the margin`,
        );
    } catch (error) {
      toast.dismiss(waiting);
      setToolbarFailure({
        message: failureSentence(error, "Couldn't add more notes."),
        retry: addMoreNotes,
        ai: true,
      });
    }
  }, [
    moreNotes,
    articleId,
    unit,
    scrollPercent,
    article?.content,
    position.current,
    position.firstVisible,
  ]);
  // The heart in the bar and the `v` key take the same path, so a failed love can be retried from the bar.
  const toggleLove = () =>
    void attemptToolbar("Couldn't update loved articles.", async () => {
      if (isLoved) await unloveArticle({ articleId: articleId as any });
      else await loveArticle({ articleId: articleId as any });
    });

  const toggleMark = useCallback(
    (kind: MarkKind, range: Range) =>
      attemptToolbar("Couldn't save that.", async () => {
        const existing = findMark(marks, kind, range);
        if (existing) {
          if (
            offline.status.isOfflineMode ||
            navigator.onLine === false ||
            isOfflineTempId(existing.doc._id)
          ) {
            await offline.enqueueMutation({
              type: "highlight.remove",
              highlightId: existing.doc._id,
              articleId,
              unitIndex: unit,
            });
            return;
          }
          await removeHighlight({ highlightId: existing.doc._id });
        } else await saveMark(kind, range, defaultColor(kind, settings));
      }),
    [
      marks,
      removeHighlight,
      saveMark,
      settings,
      attemptToolbar,
      offline,
      articleId,
      unit,
    ],
  );

  // Picking a colour marks the passage in it, or recolours the mark already
  // there, and becomes the default for that tool until another is picked.
  const markInColor = useCallback(
    async (kind: MarkKind, range: Range, color: MarkColor) => {
      setMarkDefault(kind, color);
      await attemptToolbar("Couldn't save that.", async () => {
        const existing = findMark(marks, kind, range);
        if (!existing) await saveMark(kind, range, color);
        else if (markColor(existing.doc, legacyMarkDefaults) !== color) {
          if (
            offline.status.isOfflineMode ||
            navigator.onLine === false ||
            isOfflineTempId(existing.doc._id)
          ) {
            await offline.enqueueMutation({
              type: "highlight.setColor",
              highlightId: existing.doc._id,
              articleId,
              unitIndex: unit,
              color,
            });
            return;
          }
          await recolourHighlight({ highlightId: existing.doc._id, color });
        }
      });
    },
    [
      marks,
      saveMark,
      recolourHighlight,
      setMarkDefault,
      legacyMarkDefaults,
      attemptToolbar,
      offline,
      articleId,
      unit,
    ],
  );

  const markedColor = useCallback(
    (kind: MarkKind, range: Range) => {
      const existing = findMark(marks, kind, range);
      return existing ? markColor(existing.doc, legacyMarkDefaults) : null;
    },
    [marks, legacyMarkDefaults],
  );

  const startCompanion = useCallback(
    async (args: Parameters<typeof companion.start>[0]) => {
      if (
        !articleRef.current?.contains(args.range.startContainer) ||
        !articleRef.current.contains(args.range.endContainer)
      )
        return;
      const summaryDefinition =
        args.mode === "define" && isSummarySelection(args.range);
      if (args.mode === "define" && article?.bible && !summaryDefinition) {
        const body = getArticleBody(articleRef.current);
        const selection =
          body && sourceArticle?.content
            ? resolveStudySelection(
                article.bible.reference,
                sourceArticle.content,
                body,
                args.range,
              )
            : null;
        if (
          !body ||
          !selection ||
          selection.startVerseId !== selection.endVerseId
        )
          return "Select a word or phrase within one verse to look it up.";
        return requestWordStudy(
          studyReferenceLabel(selection.referenceKey),
          displayedWord(
            article.bible.reference,
            body,
            selection.startVerseId,
            args.range,
          ),
        );
      }
      const intent = ++surfaceIntent.current;
      if (
        notesPanelOpen &&
        notesRequestClose.current &&
        !(await notesRequestClose.current(
          () => intent === surfaceIntent.current,
        ))
      )
        return;
      if (!(await closeStudy()) || intent !== surfaceIntent.current) return;
      setStudyHistoryOpen(false);
      setWideAnswerId(null);
      setArticleAskOpen(false);
      savedAnswer.cancel();
      setActiveAnnotation(null);
      const answerId = companion.start(args);
      if (summaryDefinition && answerId) setWideAnswerId(answerId);
    },
    [
      companion.start,
      savedAnswer.cancel,
      article?.bible,
      sourceArticle?.content,
      requestWordStudy,
      closeStudy,
      notesPanelOpen,
    ],
  );

  useReaderTheme(settings);
  // On a phone the note unfolds in the text; the sheet only opens for its sources and follow-up.
  const [phoneSheet, setPhoneSheet] = useState(false);
  const activeAnnotationId = activeAnnotation?.id ?? null;
  // biome-ignore lint/correctness/useExhaustiveDependencies: a different note starts folded
  useEffect(() => setPhoneSheet(false), [activeAnnotationId]);
  const closeAnnotation = useCallback(() => {
    if (marginMode === "phone" && phoneSheet) setPhoneSheet(false);
    else setActiveAnnotation(null);
  }, [marginMode, phoneSheet]);

  // A click on the page folds whichever note is open.
  const closeNote = useCallback(() => {
    if (companion.thread || savedAnswer.pendingId) collapseAnswer();
    else closeAnnotation();
  }, [
    companion.thread,
    savedAnswer.pendingId,
    collapseAnswer,
    closeAnnotation,
  ]);

  // Focus mode keeps the passage under discussion lit
  const companionParagraph =
    companion.thread?.paragraphIndex ??
    activeAnnotation?.paragraphIndex ??
    null;
  // biome-ignore lint/correctness/useExhaustiveDependencies: reapply after article HTML changes
  useEffect(() => {
    if (companionParagraph === null) return;
    const el = getParagraphs(getArticleBody(articleRef.current))[
      companionParagraph
    ];
    el?.setAttribute("data-companion", "");
    return () => el?.removeAttribute("data-companion");
  }, [companionParagraph, paragraphs.version]);

  // Every in-article jump (¶ links, the map, summary, idea map, cards) goes through here,
  // so Back can return the reader to where they were.
  const {
    top: returnTo,
    jump: jumpToParagraph,
    back: backToParagraph,
  } = useParagraphReturn(articleRef, `${articleId}:${unitIndex ?? ""}`);

  // A plain click on a link to another page opens the link menu rather than navigating
  const articleUrl = article?.url;
  const articleReady = Boolean(article);
  // articleReady and articleId say when the article element exists and when the reader has moved on
  // biome-ignore lint/correctness/useExhaustiveDependencies: those two are re-run triggers, not read inside
  useEffect(() => {
    const el = articleRef.current;
    if (!el || !articleUrl) return;
    const detach = attachLeavingLinks(el, articleUrl, setLeavingLink);
    return () => {
      detach();
      setLeavingLink(null);
    };
  }, [articleUrl, articleReady, articleId]);

  const keepAnswer = useCallback(
    (id: string) =>
      attemptToolbar("Couldn't keep that answer.", async () => {
        if (!(await companion.keep(id))) throw new Error("keep failed");
        toast.success("Kept in your notes");
      }),
    [companion.keep, attemptToolbar],
  );
  const deleteAnswer = useCallback(
    (id: string) =>
      attemptToolbar("Couldn't delete the kept answer.", () =>
        companion.remove(id),
      ),
    [companion.remove, attemptToolbar],
  );
  // A margin note opens whether its answer is from this visit or kept earlier.
  const openAnswer = useCallback(
    async (id: string) => {
      const intent = ++surfaceIntent.current;
      if (!(await closeStudy()) || intent !== surfaceIntent.current) return;
      if (notesPanelOpen) {
        if (
          notesRequestClose.current &&
          !(await notesRequestClose.current(
            () => intent === surfaceIntent.current,
          ))
        )
          return;
      }
      if (intent !== surfaceIntent.current) return;
      setNotesPanelOpen(false);
      setStudyHistoryOpen(false);
      setArticleAskOpen(false);
      setActiveAnnotation(null);
      const live = companion.answers.find(
        (a) => a.id === id || a.savedId === id,
      );
      setWideAnswerId(live && companionNeedsPane(live) ? live.id : null);
      if (live) {
        savedAnswer.cancel();
        companion.openAnswer(live.id);
      } else {
        companion.collapse();
        // SAFETY: IDs originate in previews or the URL; getBody validates the ID and ownership again.
        void savedAnswer.open(id as Id<"companionThreads">);
      }
    },
    [
      companion.answers,
      companion.openAnswer,
      companion.collapse,
      savedAnswer.cancel,
      savedAnswer.open,
      notesPanelOpen,
      closeStudy,
    ],
  );
  const answers = useMemo(
    () => answerNotesFromPreviews(companion.answers, marginThreads),
    [companion.answers, marginThreads],
  );

  // A link from Notes lands on its line, then opens the note or answer it was for, once.
  const linkedAnswer = searchParams.get("answer");
  const openedLink = useRef<string | null>(null);
  useEffect(() => {
    const key = `${articleId}:${unit ?? ""}:${linkedNote ?? ""}:${linkedAnswer ?? ""}`;
    if (openedLink.current === key) return;
    if (!scopeReady) return;
    const action = openAfterLanding({
      // Summary/whole-article answers need no matching body quote. Hydrate the
      // owned saved answer independently; passage landing can still finish later.
      landed: Boolean(linkedAnswer || noteTarget) || landed,
      note: linkedNote,
      answer: linkedAnswer,
      // Deep links may name an answer beyond the first preview page.
      loadedAnswerIds: linkedAnswer
        ? [linkedAnswer]
        : savedThreads?.map((t) => t._id),
    });
    if (!action) return;
    openedLink.current = key;
    if (action.open === "notes") void requestOpenNotes();
    else openAnswer(action.id);
  }, [
    landed,
    noteTarget,
    linkedNote,
    linkedAnswer,
    savedThreads,
    articleId,
    unit,
    scopeReady,
    openAnswer,
    requestOpenNotes,
  ]);

  // Said under the toolbar, where Listen lives, and gone again on its own.
  const [listenUnavailable, setListenUnavailable] = useState(false);
  useEffect(() => {
    if (!listenUnavailable) return;
    const timer = window.setTimeout(() => setListenUnavailable(false), 6000);
    return () => window.clearTimeout(timer);
  }, [listenUnavailable]);
  const toggleListen = useCallback(() => {
    if (listen.active || listen.needsKey) {
      listen.stop();
    } else if (!listen.supported) {
      setListenUnavailable(true);
    } else {
      listen.speakFrom(position.current ?? position.firstVisible ?? 0);
    }
  }, [listen, position.current, position.firstVisible]);

  // A Bible reading moves by verse. Until its verses are on screen the
  // paragraph cursor still works, so j and k are never dead.
  const verseCursor = useVerseCursor({
    articleRef,
    reference: article?.bible?.reference,
    enabled: Boolean(article?.bible),
    version: paragraphs.version,
  });
  const currentParagraph = () => {
    const focused = paragraphIndexOf(document.activeElement);
    return (
      getParagraphs(getArticleBody(articleRef.current))[
        paragraphIndexOf(verseCursor.startElement()) ??
          focused ??
          cursor ??
          position.current ??
          position.firstVisible ??
          0
      ] ?? null
    );
  };
  const getCurrentParagraphRange = () => {
    const verse = verseCursor.range();
    if (verse) return verse;
    const paragraph = currentParagraph();
    if (!paragraph) return null;
    const range = document.createRange();
    range.selectNodeContents(paragraph);
    return range;
  };
  // Unlike the range above, this is null until the reader has put a cursor somewhere.
  const getCursorRange = () => {
    const verse = verseCursor.range();
    if (verse) return verse;
    const at = paragraphIndexOf(document.activeElement) ?? cursor;
    const paragraph =
      at === null
        ? null
        : getParagraphs(getArticleBody(articleRef.current))[at];
    if (!paragraph) return null;
    const range = document.createRange();
    range.selectNodeContents(paragraph);
    return range;
  };
  const restoreCursorFocus = () => {
    if (verseCursor.active) {
      // A verse is not an element, so focus rests on the page and j/k keep working.
      const active = document.activeElement;
      if (active instanceof HTMLElement && active !== document.body)
        active.blur();
      return;
    }
    const at = cursor;
    if (at === null) return;
    getParagraphs(getArticleBody(articleRef.current))[at]?.focus({
      preventScroll: true,
    });
  };
  // A sample reads the start of the paragraph being heard, or the one the
  // reader is on, so voices are compared on the words they'll actually hear
  const voiceSampleText = () => {
    const body = getArticleBody(articleRef.current);
    const list = getParagraphs(body);
    const paragraph =
      (listen.index === null ? null : list[listen.index]) ?? currentParagraph();
    const text = narrationSample(body, list, paragraph, spokenPassage);
    const lang = document.documentElement.lang || "en";
    return (
      (text && splitLeading(text, lang)[0]) ||
      "This is how this voice will read to you."
    );
  };
  const moveParagraph = (direction: 1 | -1) => {
    const list = getParagraphs(getArticleBody(articleRef.current));
    // Verse markup is often divs, which are not numbered paragraphs, so this comes first.
    const from =
      list[
        paragraphIndexOf(document.activeElement) ??
          cursor ??
          position.current ??
          position.firstVisible ??
          0
      ] ?? null;
    if (verseCursor.move(direction, from)) {
      setCursor(null);
      return;
    }
    if (!list.length) return;
    const current = paragraphIndexOf(document.activeElement) ?? cursor;
    const next =
      current === null
        ? (position.current ?? position.firstVisible ?? 0)
        : Math.max(0, Math.min(list.length - 1, current + direction));
    window.getSelection()?.removeAllRanges();
    setCursor(next);
    list[next].tabIndex = -1;
    list[next].focus({ preventScroll: true });
    list[next].scrollIntoView({ block: "center", behavior: "instant" });
  };
  // biome-ignore lint/correctness/useExhaustiveDependencies: reapply after paragraph elements are replaced
  useEffect(() => {
    if (cursor === null) return;
    const el = getParagraphs(getArticleBody(articleRef.current))[cursor];
    el?.setAttribute("data-keyboard-cursor", "");
    return () => el?.removeAttribute("data-keyboard-cursor");
  }, [cursor, paragraphs.version]);

  useShortcuts(
    {
      // Backspace has no default action outside typing targets, which the shortcut dispatcher skips;
      // back() does nothing when there is nowhere to return to.
      Backspace: () => backToParagraph(),
      j: () => moveParagraph(1),
      k: () => moveParagraph(-1),
      r: () => rateArticle(),
      v: () => toggleLove(),
      n: () => void requestOpenNotes(),
      m: (event) => stepAnnotation(event.shiftKey ? -1 : 1),
      ",": () => emitCommand("open-settings"),
      u: () => emitCommand("toggle-summary"),
      l: () => toggleListen(),
      // Only while listening: otherwise Space scrolls and [ ] do nothing here
      " ": (event) => {
        if (!listen.active || isOnControl(event)) return false;
        listen.togglePause();
      },
      "[": () => (listen.active ? listen.previous() : false),
      "]": () => (listen.active ? listen.next() : false),
      o: () => {
        // A verse's markup may have no numbered paragraph around it.
        const verse = verseCursor.range();
        const paragraph = verse ? null : currentParagraph();
        if (!verse && !paragraph) return;
        // A quote crossing inline/UI boundaries can have multiple DOM marks.
        // Keyboard navigation visits the annotation, not each decoration part.
        const scope = verse ? verseCursor.key : paragraph;
        const annotationHandles = new Map<string, HTMLElement>();
        for (const mark of (verse
          ? getArticleBody(articleRef.current)
          : paragraph
        )?.querySelectorAll<HTMLElement>(".annotation-mark") ?? []) {
          if (verse && !verse.intersectsNode(mark)) continue;
          const id = mark.dataset.annotationId;
          if (id && !annotationHandles.has(id)) annotationHandles.set(id, mark);
        }
        const openers = [
          ...Array.from(annotationHandles.values()).map((annotation) => () => {
            annotation.focus({ preventScroll: true });
            annotation.click();
          }),
          ...savedPassages
            .filter((p) =>
              verse
                ? rangesOverlap(p.range, verse)
                : Boolean(paragraph && p.range.intersectsNode(paragraph)),
            )
            .map((passage) => () => {
              openAnswer(passage.doc._id);
            }),
        ];
        if (!openers.length) return;
        const next =
          passageCycle.current.scope === scope
            ? (passageCycle.current.index + 1) % openers.length
            : 0;
        passageCycle.current = { scope, index: next };
        openers[next]();
      },
    },
    Boolean(article),
    {
      help: {
        group: "Reading",
        keys: [
          ["j  k", "Next and previous paragraph, or verse in the Bible"],
          ["o", "Open the note or conversation on this paragraph or verse"],
          ["m  Shift+m", "Next and previous margin note"],
          ["r", "Rate the article"],
          ["v", "Love or unlove the article"],
          ["u", "Show or hide the summary"],
          ["n", "Open notes"],
          [",", "Reading settings"],
          ["l", "Listen"],
          ["Space", "Pause or resume, while listening"],
          ["[  ]", "Previous and next paragraph, while listening"],
          ["Backspace", "Back to where you were"],
          ["Esc", "Back to the room you came from"],
        ],
      },
    },
  );

  // ★ and `r` take the reader to the impression at the end, not a popover over the text.
  const rateArticle = useCallback(() => {
    const section = impressionRef.current;
    if (!section) return;
    const reduced = window.matchMedia(
      "(prefers-reduced-motion: reduce)",
    ).matches;
    washTimer.current = revealImpression(section, reduced, washTimer.current);
  }, []);

  // Esc goes back to the origin room, unless the reader has something open of its own.
  const readerPanelOpen = Boolean(
    wordStudyOpen ||
      activeAnnotation ||
      companion.thread ||
      savedAnswer.pendingId ||
      notesPanelOpen ||
      studyPane ||
      studyHistoryOpen ||
      articleAskOpen ||
      phoneSheet,
  );
  useEffect(() => {
    const onEscape = (e: KeyboardEvent) => {
      const selectionActive = !(window.getSelection()?.isCollapsed ?? true);
      if (
        !escapeGoesBack(
          {
            key: e.key,
            defaultPrevented: e.defaultPrevented,
            target: e.target,
          },
          { readerPanelOpen, selectionActive },
          document,
        )
      )
        return;
      e.preventDefault();
      router.push(back.href, { scroll: false });
    };
    window.addEventListener("keydown", onEscape);
    return () => window.removeEventListener("keydown", onEscape);
  }, [readerPanelOpen, back.href, router]);

  async function toggleArticleAsk() {
    const wasOpen = articleAskOpen;
    if (!(await prepareReadingSurface())) return;
    setStudyHistoryOpen(false);
    setActiveAnnotation(null);
    collapseAnswer();
    setWideAnswerId(null);
    setArticleAskOpen(!wasOpen);
  }

  const reflectionFlush = useRef<(() => Promise<boolean>) | null>(null);
  const [doneFailed, setDoneFailed] = useState(false);
  const handleDone = useCallback(async () => {
    if (finishing) return;
    setFinishing(true);
    setDoneFailed(false);
    try {
      // Never navigate away from a reflection that failed its acknowledged save.
      if (reflectionFlush.current && !(await reflectionFlush.current()))
        throw new Error("Reflection wasn't saved");
      if (offline.status.isOfflineMode || navigator.onLine === false) {
        await offline.enqueueMutation({
          type: "article.finish",
          articleId: articleKey,
          finishedAt: Date.now(),
          checkpoints: finishOffline(),
        });
      } else {
        await finish();
      }
      markFinished();
      dropFromDeskPlace(articleId);
      const destination = doneDestination(back);
      if (destination.finishing)
        router.push(destination.href, { transitionTypes: [FINISH_ARTICLE] });
      else router.push(destination.href, { scroll: false });
    } catch {
      setDoneFailed(true);
    } finally {
      setFinishing(false);
    }
  }, [finish, finishOffline, finishing, router, back, offline, articleKey]);
  const doneError = doneFailed && (
    <InlineError
      message="Couldn't save your reading activity. Check your connection."
      onRetry={() => void handleDone()}
      busy={finishing}
    />
  );

  const restoreArticle = useMutation(api.articles.restore);
  const handleRestore = useCallback(
    () =>
      attemptToolbar("Couldn't mark this unread.", async () => {
        if (offline.status.isOfflineMode || navigator.onLine === false) {
          await offline.enqueueMutation({
            type: "article.restore",
            articleId: articleKey,
          });
          toast.success("Back in Up next");
          return;
        }
        await restoreArticle({ articleId: articleKey });
        toast.success("Back in Up next");
      }),
    [articleKey, restoreArticle, attemptToolbar, offline],
  );

  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [sharing, setSharing] = useState(false);
  const menuButtonRef = useRef<HTMLButtonElement>(null);
  const requestDelete = async () => {
    if (offline.status.isOfflineMode || navigator.onLine === false) {
      toast.error(`Reconnect to delete this ${isBook ? "book" : "article"}.`);
      return;
    }
    if (await prepareReadingSurface()) setConfirmingDelete(true);
  };
  const handleDeleted = () => {
    invalidateTopicSearchCache();
    void offline.forgetArticle(articleId);
    dropFromDeskPlace(articleId);
    toast.success(`Deleted “${article?.title ?? "Untitled"}”`);
    router.push(back.href, { scroll: false });
  };

  const handleAnnotationSelect = useCallback(
    (annotationId: string | null) => {
      // The click that ends selecting text inside an annotated sentence is a
      // selection, not a request to open its note: opening it would also fold
      // the answer the reader is about to ask for
      const selection = window.getSelection();
      if (selection && !selection.isCollapsed && selection.toString().trim())
        return;
      if (!annotationId) {
        setActiveAnnotation(null);
        return;
      }
      collapseAnswer();
      const mark = articleRef.current?.querySelector(
        `[data-annotation-id="${CSS.escape(annotationId)}"]`,
      );
      setActiveAnnotation({
        id: annotationId,
        paragraphIndex: paragraphIndexOf(mark ?? null),
      });
      trackAnnotationOpen(annotationId);
    },
    [trackAnnotationOpen, collapseAnswer],
  );

  const openAnnotation = annotations?.find(
    (a) => a._id === activeAnnotation?.id,
  );
  const stepAnnotation = (delta: 1 | -1) => {
    const marks = marksInOrder(getArticleBody(articleRef.current));
    const next = stepFrom(
      marks.map((mark) => ({
        id: mark.dataset.annotationId ?? "",
        top: mark.getBoundingClientRect().top,
      })),
      activeAnnotation?.id,
      delta,
    );
    if (next !== null) openMark(marks[next]);
  };
  const openMarks = openAnnotation
    ? marksInOrder(getArticleBody(articleRef.current)).map(
        (mark) => mark.dataset.annotationId,
      )
    : [];
  const openPlace = {
    index: openMarks.indexOf(openAnnotation?._id),
    total: openMarks.length,
  };
  const copiedSource = article
    ? { title: article.title, url: article.url }
    : undefined;
  const openAnnotationKept = Boolean(
    openAnnotation &&
      savedThreads?.some((t) => t.annotation?.id === openAnnotation._id),
  );
  const [keepingAnnotation, setKeepingAnnotation] = useState(false);
  const handleKeepAnnotation = () => {
    if (!openAnnotation || keepingAnnotation) return;
    const annotationId = openAnnotation._id;
    const paragraphIndex = activeAnnotation?.paragraphIndex ?? undefined;
    const note =
      storedAnnotations?.find((a) => a._id === annotationId) ?? openAnnotation;
    void attemptToolbar("Couldn't keep that note.", async () => {
      setKeepingAnnotation(true);
      try {
        if (offline.status.isOfflineMode || navigator.onLine === false)
          await offline.enqueueMutation({
            type: "marginNote.keep",
            clientKey: crypto.randomUUID(),
            annotationId,
            articleId,
            unitIndex: unit,
            paragraphIndex,
            kind: note.type,
            fallacyName: note.fallacyName,
            selection: note.anchorText,
            content: note.content,
          });
        else await keepAnnotation({ annotationId, paragraphIndex });
        toast.success("Kept in your notes");
      } finally {
        setKeepingAnnotation(false);
      }
    });
  };
  const handleDiscussAnnotation = () => {
    if (!openAnnotation) return;
    const paragraphIndex = activeAnnotation?.paragraphIndex ?? null;
    const annotationAnswerId = `annotation:${openAnnotation._id}`;
    const keptThread = savedThreads?.find(
      (t) =>
        t.annotation?.id === openAnnotation._id ||
        t.answerId === annotationAnswerId,
    );
    setPhoneSheet(false);
    setActiveAnnotation(null);
    if (keptThread) {
      openAnswer(keptThread._id);
      return;
    }
    companion.openAnnotationThread({
      annotationId: openAnnotation._id,
      type: openAnnotation.type,
      fallacyName: openAnnotation.fallacyName,
      selection: openAnnotation.anchorText,
      content: openAnnotation.content,
      paragraphIndex,
    });
  };
  const [dismissingAnnotation, setDismissingAnnotation] = useState(false);
  const handleDismissAnnotation = () => {
    if (!openAnnotation || dismissingAnnotation) return;
    if (offline.status.isOfflineMode || navigator.onLine === false) {
      toast.error("Reconnect to hide margin notes.");
      return;
    }
    const annotationId = openAnnotation._id;
    void attemptToolbar("Couldn't hide that note.", async () => {
      setDismissingAnnotation(true);
      try {
        await dismissAnnotation({ annotationId });
        setActiveAnnotation((current) =>
          current?.id === annotationId ? null : current,
        );
        toast.success("Note hidden");
      } finally {
        setDismissingAnnotation(false);
      }
    });
  };
  const removeNote = useMutation(api.userNotes.remove);

  const handleReflect = useCallback(
    async (text: string) => {
      if (!openAnnotation) return;
      const escapeHtml = (value: string) =>
        value
          .replace(/&/g, "&amp;")
          .replace(/</g, "&lt;")
          .replace(/>/g, "&gt;");
      const paragraphs = text
        .split(/\n{2,}/)
        .map((p) => `<p>${escapeHtml(p).replace(/\n/g, "<br>")}</p>`)
        .join("");
      const content = `<blockquote><p>${escapeHtml(openAnnotation.content)}</p></blockquote>${paragraphs}`;
      if (offline.status.isOfflineMode || navigator.onLine === false) {
        await offline.enqueueMutation({
          type: "note.create",
          clientKey: crypto.randomUUID(),
          articleId,
          annotationId: openAnnotation._id,
          prompt: openAnnotation.content,
          selectedText: openAnnotation.anchorText,
          unitIndex: unit,
          content,
          contentPlain: text,
        });
        invalidateTopicSearchCache();
        return;
      }
      await createNote({
        articleId: articleId as any,
        annotationId: openAnnotation._id as any,
        prompt: openAnnotation.content,
        selectedText: openAnnotation.anchorText,
        unitIndex: unit,
        content,
        contentPlain: text,
        clientKey: crypto.randomUUID(),
      });
      invalidateTopicSearchCache();
    },
    [openAnnotation, createNote, articleId, unit, offline],
  );

  const handleDeleteReflection = useCallback(
    (id: string) =>
      void attemptToolbar("Couldn't delete your reflection.", async () => {
        if (
          offline.status.isOfflineMode ||
          navigator.onLine === false ||
          isOfflineTempId(id)
        ) {
          await offline.enqueueMutation({
            type: "note.remove",
            noteId: id,
            articleId,
            unitIndex: unit,
          });
          return;
        }
        await removeNote({ noteId: id as any });
      }),
    [attemptToolbar, removeNote, articleId, unit, offline],
  );

  const handleAddNote = useCallback(
    (selection: { text: string; startOffset?: number; endOffset?: number }) => {
      void requestOpenNotes(selection);
    },
    [requestOpenNotes],
  );

  if (!article) {
    if (missingArticle)
      return (
        <main
          id="main-content"
          tabIndex={-1}
          className="mx-auto max-w-3xl px-6 pt-24 font-sans"
        >
          <p className="text-[var(--reader-fg)]">
            {offline.status.isOfflineMode
              ? "This reading is not available offline on this device. Licensed Bible editions and items not yet synced require a connection."
              : "This article is no longer in your library."}
          </p>
          <Link
            href={back.href}
            className="mt-3 inline-flex min-h-11 items-center text-sm underline underline-offset-4"
          >
            Back to {back.label}
          </Link>
        </main>
      );
    if (bibleDisplay?.error)
      return (
        <main
          id="main-content"
          tabIndex={-1}
          className="mx-auto max-w-3xl px-6 pt-24"
        >
          <InlineError
            message={bibleDisplay.error}
            onRetry={bibleDisplay.retry}
          />
        </main>
      );
    // Opened from the desk, the heading is already known: it is there for the
    // morph to land on while the body loads.
    return (
      <ReaderOpening
        articleId={articleId}
        title={sourceArticle?.title}
        bibleTools={Boolean(sourceArticle?.bible)}
        showSummary={!isBook}
        meta={
          sourceArticle && !sourceArticle.bible?.displayVersionId
            ? readerMeta({
                url: sourceArticle.url,
                uploaded: Boolean(sourceArticle.uploadedFileName),
                uploadedFileName: sourceArticle.uploadedFileName,
                format: bookFormat,
                author: sourceArticle.author,
                minutes: sourceArticle.estimatedReadMinutes,
              })
            : undefined
        }
        columnStyle={
          {
            maxWidth: MAX_WIDTHS[settings.width],
            "--reader-font": TYPEFACE_FAMILIES[settings.typeface],
            "--reader-size": `${settings.size / 16}rem`,
            "--reader-leading": `${LINE_HEIGHTS[settings.spacing]}`,
          } as React.CSSProperties
        }
      />
    );
  }

  const estimatedMinRemaining = article.estimatedReadMinutes
    ? Math.max(
        1,
        Math.round(article.estimatedReadMinutes * (1 - scrollPercent / 100)),
      )
    : null;

  const noteCount =
    (articleNotes?.length ?? 0) +
    (savedThreads ?? []).filter((t) => t.keptAt !== undefined).length;

  const annotationCard = (inline: boolean) =>
    openAnnotation && activeAnnotation ? (
      <AnnotationCard
        key={inline ? undefined : openAnnotation._id}
        scripture={Boolean(sourceArticle?.bible && biblePreferences?.enabled)}
        inline={inline}
        annotation={openAnnotation}
        paragraphIndex={activeAnnotation.paragraphIndex}
        reflections={(articleNotes ?? [])
          .filter((note) => note.annotationId === openAnnotation._id)
          .sort((a, b) => a.createdAt - b.createdAt)}
        onReflect={handleReflect}
        onDeleteReflection={handleDeleteReflection}
        kept={openAnnotationKept}
        keeping={keepingAnnotation}
        onKeep={handleKeepAnnotation}
        onDiscuss={handleDiscussAnnotation}
        onDismiss={handleDismissAnnotation}
        source={copiedSource}
        place={openPlace}
        onStep={stepAnnotation}
        containerRef={articleRef}
        layoutVersion={paragraphs.layoutVersion}
        onClose={closeAnnotation}
        onJump={jumpToParagraph}
      />
    ) : null;

  const answerThread = companion.thread;
  const answerCard = (inline: boolean, wide = false) =>
    answerThread && (
      <CompanionCard
        key={answerThread.id}
        inline={inline}
        thread={answerThread}
        isBook={isBook}
        wide={wide}
        draft={answerDrafts.get(answerThread.id) ?? ""}
        onDraftChange={(value) =>
          setAnswerDrafts((current) =>
            new Map(current).set(answerThread.id, value),
          )
        }
        onExpand={() => setWideAnswerId(answerThread.id)}
        range={openRange}
        containerRef={articleRef}
        layoutVersion={paragraphs.layoutVersion}
        readerTypography={
          {
            "--reader-pane-size": `${settings.size / 16}rem`,
            "--reader-leading": `${LINE_HEIGHTS[settings.spacing]}`,
            fontFamily: TYPEFACE_FAMILIES[settings.typeface],
          } satisfies React.CSSProperties & {
            "--reader-pane-size": string;
            "--reader-leading": string;
          }
        }
        onClose={collapseAnswer}
        onDelete={() => deleteAnswer(answerThread.id)}
        onFollowUp={companion.followUp}
        onRegenerate={companion.regenerate}
        onStop={() => companion.stop(answerThread.id)}
        onJump={jumpToParagraph}
        onKeep={() => keepAnswer(answerThread.id)}
        onResync={() => companion.resync(answerThread.id)}
      />
    );

  return (
    <>
      {bibleDisplay?.fontCss ? (
        <>
          <link
            rel="stylesheet"
            href="https://cdn.youversion.com/platform/1/bible.css"
            referrerPolicy="no-referrer"
            precedence="default"
          />
          <style>{bibleDisplay.fontCss}</style>
        </>
      ) : null}
      {/* Reading progress bar */}
      <div
        aria-hidden="true"
        className="reading-progress"
        style={{ width: `${scrollPercent}%` }}
      />

      <ReaderToolbar
        pageGoal={
          <ReaderPageGoal
            pendingWords={pendingPageWords}
            savingError={saveError}
          />
        }
        tools={
          article.bible ? (
            <BibleReaderTools
              key={articleId}
              bible={article.bible}
              annotationStatus={article.annotationStatus}
              reflectionMissing={reflection === null}
              articleId={article._id}
              skipReason={article.skipReason}
              display={bibleDisplay}
              onWordStudy={(reference) => void requestWordStudy(reference)}
              onStudyHistory={
                biblePreferences?.enabled
                  ? () => void requestStudyHistory()
                  : undefined
              }
            />
          ) : isBook && outline && unitIndex !== null ? (
            <BookContents
              articleId={articleId}
              outline={outline}
              unitIndex={unitIndex}
              epub={bookFormat === "epub"}
            />
          ) : undefined
        }
        unitIndex={unitIndex}
        title={article.title}
        headingElement={headingElement}
        originalUrl={
          article.uploadedFileName
            ? undefined
            : (safeHttpUrl(article.url) ?? undefined)
        }
        backHref={back.href}
        backLabel={back.label}
        maxWidth={`max(${MAX_WIDTHS[settings.width]}, 42rem)`}
        noteCount={noteCount}
        noteCountHasMore={readerData.hasMore}
        onToggleNotes={() => {
          if (notesPanelOpen) void requestCloseNotes();
          else void requestOpenNotes();
        }}
        rating={impression?.rating ?? undefined}
        onRate={isBook ? undefined : rateArticle}
        loved={Boolean(isLoved)}
        onToggleLove={toggleLove}
        listening={listen.active}
        onToggleListen={toggleListen}
        onToggleSummary={
          isBook ? undefined : () => emitCommand("toggle-summary")
        }
        onMarkUnread={article.finishedAt === undefined ? null : handleRestore}
        onReannotate={isBook ? null : () => void requestReannotation()}
        onMoreNotes={
          article.bible || (!isBook && article.annotationStatus !== "annotated")
            ? null
            : () => void addMoreNotes()
        }
        menuButtonRef={menuButtonRef}
        onShare={() => setSharing(true)}
        onDelete={article.bible ? null : () => void requestDelete()}
        settings={{
          settings,
          update: updateSettings,
          paragraphCount: paragraphs.count,
          resetText,
          listening: listen.active,
          onToggleListen: toggleListen,
          listenSpeed: { value: listen.speed, onChange: listen.setSpeed },
          voiceSample: {
            articleId: articleKey,
            text: voiceSampleText,
            kind: () => {
              if (spokenPassage) return "prose";
              const list = getParagraphs(getArticleBody(articleRef.current));
              const paragraph =
                (listen.index === null ? null : list[listen.index]) ??
                currentParagraph();
              if (paragraph && spokenBlock(paragraph)?.heading)
                return "heading";
              return paragraph?.closest("li") ? "list" : "prose";
            },
            listenPlaying:
              listen.active && !listen.paused && listen.status !== "failed",
            listenPaused: listen.paused,
            toggleListenPause: listen.togglePause,
            output: {
              mode: listen.mode,
              local: listen.local,
              deviceSupported: listen.deviceSupported,
              preparation: listen.devicePreparation,
              select: listen.setOutput,
            },
          },
        }}
      />

      {sharing && (
        <ShareArticleDialog
          articleId={articleKey}
          title={article.title}
          returnFocus={menuButtonRef}
          onClose={() => setSharing(false)}
        />
      )}

      {confirmingDelete && (
        <DeleteArticleDialog
          articleId={articleKey}
          title={article.title}
          isBook={isBook}
          unsent={unsentWork(offline.outbox, articleId)}
          returnFocus={menuButtonRef}
          onClose={() => setConfirmingDelete(false)}
          onDeleted={handleDeleted}
        />
      )}

      {/* Fixed at the bottom, but next to the toolbar in Tab order, so its
          controls are reached before the article, not after its back matter */}
      <ListenBar
        status={listen.status}
        voice={listen.voiceName}
        onOpenVoices={() => emitCommand("open-listening")}
        onPlayLocal={
          offline.status.isOfflineMode
            ? undefined
            : () => listen.local.choose("Maeve")
        }
        index={listen.index}
        total={paragraphs.count}
        error={listen.error}
        needsKey={listen.needsKey}
        deviceSupported={listen.mode === "natural" && listen.deviceSupported}
        onTogglePause={listen.togglePause}
        onPrevious={listen.previous}
        onNext={listen.next}
        onStop={listen.stop}
        onRetry={listen.retry}
        onUseDeviceVoice={listen.chooseDeviceVoice}
        following={listen.following}
        speed={listen.speed}
        onFollow={listen.follow}
        onSpeed={() => listen.setSpeed(nextSpeed(listen.speed))}
      />

      {listenUnavailable && (
        <div
          role="status"
          className="fixed z-40 left-3 right-3 top-[calc(3.5rem+env(safe-area-inset-top))] rounded-md bg-[var(--reader-surface)] p-3 font-sans text-sm text-[var(--ink)] ring-1 ring-[var(--reader-border)] sm:left-auto sm:right-[calc(var(--notes-inset)+1.5rem)] sm:max-w-sm"
        >
          This browser can't read aloud.
        </div>
      )}

      {toolbarFailure && (
        <div className="fixed z-40 left-3 right-3 top-[calc(3.5rem+env(safe-area-inset-top))] rounded-md bg-[var(--reader-surface)] p-3 font-sans ring-1 ring-[var(--reader-border)] sm:left-auto sm:right-[calc(var(--notes-inset)+1.5rem)] sm:max-w-sm">
          {toolbarFailure.ai && serviceNeeded ? (
            <ConnectService onDismiss={() => setToolbarFailure(null)} />
          ) : (
            <InlineError
              message={toolbarFailure.message}
              busy={toolbarRetrying}
              onRetry={async () => {
                setToolbarRetrying(true);
                await toolbarFailure.retry();
                setToolbarRetrying(false);
              }}
            />
          )}
        </div>
      )}

      <nav
        aria-label="Reading controls"
        className="mobile-reader-bar sm:hidden"
      >
        <button
          aria-label={isBook ? "Ask about this book" : "Ask about this article"}
          aria-expanded={articleAskOpen}
          aria-controls={articleAskOpen ? "article-question" : undefined}
          disabled={listen.active || Boolean(saveError)}
          onClick={toggleArticleAsk}
        >
          <MessagesSquare size={19} />
          Ask
        </button>
        <button onClick={() => void requestOpenNotes()}>
          <span className="relative">
            <NotebookPen size={19} />
            {alongsideAnchor && marginMode !== "sidenotes" && (
              <span
                aria-hidden="true"
                title="Reading ahead"
                className="absolute -right-1.5 -top-0.5 size-1.5 rounded-full bg-[var(--pencil)] motion-safe:animate-pulse"
              />
            )}
          </span>
          <span>
            Notes
            {noteCount || readerData.hasMore
              ? ` · ${noteCount}${readerData.hasMore ? "+" : ""}`
              : ""}
          </span>
        </button>
        {alongsideAnchor && marginMode !== "sidenotes" && (
          <span role="status" className="sr-only">
            Reading ahead
          </span>
        )}
        <button onClick={toggleListen} aria-pressed={listen.active}>
          <Headphones size={19} />
          {listen.active ? "Stop" : "Listen"}
        </button>
        {isBook && unitIndex !== null && outline?.[unitIndex + 1] ? (
          <Link
            href={`/read/${articleId}?unit=${unitIndex + 1}`}
            aria-label={`Next, ${outline[unitIndex + 1].title}`}
            prefetch={false}
            onNavigate={completeChapter}
          >
            <ChevronRight size={19} aria-hidden />
            Next
          </Link>
        ) : article?.finishedAt === undefined ? (
          <button
            disabled={finishing}
            onClick={isBook ? completeChapter : handleDone}
          >
            <Check size={19} />
            {finishing ? "Saving…" : isBook ? "Finish book" : "Done"}
          </button>
        ) : (
          <button onClick={handleRestore}>
            <RotateCcw size={19} />
            Mark unread
          </button>
        )}
      </nav>
      {doneError && (
        <div className="fixed z-40 left-3 right-3 bottom-20 rounded-lg bg-[var(--reader-surface)] p-3 text-sm font-sans ring-1 ring-[var(--reader-border)] sm:hidden">
          {doneError}
        </div>
      )}
      {saveError && (
        <div
          role="status"
          className="fixed z-40 left-3 right-3 bottom-20 rounded-lg bg-[var(--reader-surface)] p-3 text-sm font-sans ring-1 ring-[var(--reader-border)]"
        >
          Reading activity is waiting to sync.{" "}
          <button
            className="underline min-h-11"
            onClick={() => void retry().catch(() => {})}
          >
            Retry
          </button>
        </div>
      )}

      {/* Selection toolbar — Ask / Explain / Simplify, note and copy */}
      {(savedAnswer.pendingId || savedAnswer.error) && (
        <div
          role="status"
          className="fixed z-40 left-3 right-3 top-[calc(3.5rem+env(safe-area-inset-top))] rounded-md bg-[var(--reader-surface)] p-3 font-sans text-sm text-[var(--ink)] ring-1 ring-[var(--reader-border)] sm:left-auto sm:right-[calc(var(--notes-inset)+1.5rem)] sm:max-w-sm"
        >
          {savedAnswer.error ?? "Loading saved answer…"}{" "}
          <button
            type="button"
            className="underline min-h-11"
            onClick={savedAnswer.cancel}
          >
            {savedAnswer.pendingId ? "Cancel" : "Dismiss"}
          </button>
        </div>
      )}
      <div role="status" aria-live="polite" className="sr-only">
        {verseCursor.announcement}
      </div>
      <SelectionToolbar
        containerRef={articleRef}
        getCurrentParagraphRange={getCurrentParagraphRange}
        getCursorRange={getCursorRange}
        restoreCursorFocus={restoreCursorFocus}
        onAddNote={handleAddNote}
        onCompanion={startCompanion}
        verseWords={Boolean(article.bible)}
        onDeepStudy={
          sourceArticle?.bible && biblePreferences?.enabled
            ? requestStudy
            : undefined
        }
        depth={settings.answerDepth}
        onDepthChange={(answerDepth) => updateSettings({ answerDepth })}
        web={webSearchEnabled(settings)}
        onWebChange={(on) =>
          updateSettings({ webSearch: on ? "always" : "off" })
        }
        isMarked={isMarked}
        onToggleMark={toggleMark}
        onMarkInColor={markInColor}
        markedColor={markedColor}
        defaultColors={{
          highlight: settings.highlighter,
          underline: settings.pen,
        }}
      />

      {settings.map && (
        <ReaderMap
          containerRef={articleRef}
          version={paragraphs.version}
          position={position}
          marked={companionParagraph}
          saved={savedPassages.map((p) => p.doc.paragraphIndex ?? -1)}
          ticks={(highlightDocs ?? []).flatMap((d) =>
            d.paragraphIndex === undefined ? [] : [d.paragraphIndex],
          )}
          onJump={jumpToParagraph}
          minutesLeft={estimatedMinRemaining}
        />
      )}

      {/* Article content; padded so the docked notes pane never covers the text */}
      <main
        id="main-content"
        tabIndex={-1}
        className="reader-reflow pr-[var(--notes-inset)] transition-[padding] duration-200"
        onTransitionEnd={(e) => {
          // Margin cards measure the gutter on resize, so tell them it changed.
          if (e.target === e.currentTarget)
            window.dispatchEvent(new Event("resize"));
        }}
      >
        <div
          className={
            bibleDisplay?.comparison
              ? "reader-comparison-layout mx-auto grid max-w-[100rem] items-start md:grid-cols-2 md:gap-8"
              : undefined
          }
        >
          <article
            ref={articleRef}
            tabIndex={-1}
            className={cn(
              READER_COLUMN,
              "reader-arriving transition-[max-width] duration-300",
              settings.numbers && "reader-numbers",
              settings.focus && "reader-focus",
              settings.align === "justify" && "reader-justify",
              settings.paragraphs === "indented" && "reader-indented",
              // A PDF's first block is often a licence line or an author list, so
              // nothing in it is a lead worth a drop cap
              settings.dropCap !== "off" &&
                !article.uploadedFileName &&
                "reader-dropcap",
            )}
            data-reading-id={articleId}
            data-reading-unit={isBook ? unitIndex : undefined}
            data-reading-author={article.author}
            data-reading-source={
              article.uploadedFileName ? undefined : article.url
            }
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
              <ReaderTitle
                articleId={articleId}
                title={article.title}
                headingRef={setHeadingElement}
              />
              <p
                data-testid="reader-meta"
                className="text-sm font-sans text-[var(--ink-muted)]"
              >
                {readerMeta({
                  url: article.url,
                  uploaded: Boolean(article.uploadedFileName),
                  uploadedFileName: article.uploadedFileName,
                  format: bookFormat,
                  author: article.author,
                  minutes: article.estimatedReadMinutes,
                  part:
                    isBook && outline && unitIndex !== null
                      ? {
                          index: unitIndex,
                          of: outline.length,
                          title: unitTitle,
                        }
                      : undefined,
                })}
                {pageEstimate
                  ? ` · About ${pageEstimate} ${pageEstimate === "1" ? "page" : "pages"}`
                  : ""}
              </p>
              {article.readingList && (
                <p className="mt-2 font-sans text-[13px] text-[var(--ink-muted)]">
                  {[
                    article.readingList.source,
                    article.readingList.folder,
                    ...(article.readingList.tags ?? []),
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </p>
              )}
              {feed && <ReaderSource key={feed._id} feed={feed} />}
              {(pageSource.message || pageTrackingUnavailable) && (
                <p
                  className="mt-2 font-sans text-xs text-[var(--ink-muted)]"
                  role={pageSource.failed ? "status" : undefined}
                >
                  {pageSource.message ??
                    "Estimated pages are paused for this source or timezone. Reopen the article to retry."}
                  {pageSource.failed && (
                    <>
                      {" "}
                      <button
                        type="button"
                        className="underline"
                        onClick={pageSource.retry}
                      >
                        Retry
                      </button>
                    </>
                  )}
                </p>
              )}
              <ArticleTags articleId={articleId as any} />
              {impression && <ImpressionSummary impression={impression} />}
            </header>

            {(!isBook || summary) && (
              <div ref={setFrontMatter}>
                <SummaryPanel
                  studySource={Boolean(sourceArticle?.bible?.displayVersionId)}
                  articleId={articleKey}
                  title={article.title}
                  content={(sourceArticle ?? article).content}
                  contentHtml={(sourceArticle ?? article).contentHtml}
                  wordCount={article.wordCount}
                  summary={summary}
                  containerRef={articleRef}
                  onJump={(index) => {
                    const verse = bibleDisplay?.anchors.find(
                      (anchor) => anchor.sourceParagraph === index,
                    );
                    const target = verse
                      ? articleRef.current?.querySelector(
                          `[data-usfm~="${verse.verseId}"]`,
                        )
                      : null;
                    jumpToParagraph(
                      target ? (paragraphIndexOf(target) ?? index) : index,
                    );
                  }}
                  canGenerate={!isBook}
                  notice={
                    article.annotationStatus === "annotated"
                      ? undefined
                      : aiServiceNotice
                  }
                  onExpandedChange={setSummaryOpen}
                  contentVersion={paragraphs.version}
                />
              </div>
            )}
            <div
              data-yv-sdk={bibleDisplay?.primary ? "" : undefined}
              data-slot={
                bibleDisplay?.primary ? "yv-bible-renderer" : undefined
              }
              className={
                bibleDisplay?.primary
                  ? "licensed-bible-text licensed-bible-view"
                  : undefined
              }
              dir="auto"
              lang={bibleDisplay?.primary?.language}
            >
              {!isBook &&
                !article.bible &&
                !article.uploadedFileName &&
                !article.content &&
                !article.contentHtml &&
                article.extractionStatus !== "extracted" && (
                  <ArticleRecovery
                    key={articleId}
                    articleId={articleKey}
                    title={article.title}
                    url={article.url}
                    pending={article.extractionStatus === "pending"}
                  />
                )}
              <ArticleRenderer
                content={article.content ?? ""}
                contentHtml={article.contentHtml ?? ""}
                annotations={annotations ?? []}
                activeAnnotationId={activeAnnotation?.id ?? null}
                onAnnotationSelect={handleAnnotationSelect}
              />
            </div>

            {/* Back matter: the Ask pill steps aside while it is in view */}
            <div ref={setBackMatter}>
              {article.bible ? (
                <BibleAttribution
                  bible={article.bible}
                  display={bibleDisplay}
                />
              ) : null}
              {isBook && outline && unitIndex !== null && (
                <BookUnitNav
                  articleId={articleId}
                  unitIndex={unitIndex}
                  outline={outline}
                  summaries={summaries}
                  epub={bookFormat === "epub"}
                  finished={article.finishedAt !== undefined}
                  onComplete={completeChapter}
                  onAsk={
                    listen.active || saveError ? undefined : toggleArticleAsk
                  }
                />
              )}
              {!isBook && (
                <ArticleBackMatter
                  articleId={articleId}
                  reflection={reflection}
                  impressionRef={impressionRef}
                  reflectionFlush={reflectionFlush}
                  onDone={handleDone}
                  doneError={doneError}
                  finished={article.finishedAt !== undefined}
                  onMarkUnread={handleRestore}
                />
              )}
            </div>
            {readerData.hasMore && (
              <button
                type="button"
                className="mt-6 min-h-11 font-sans text-sm underline"
                disabled={readerData.loadingMore}
                onClick={readerData.loadMore}
              >
                {readerData.loadingMore
                  ? "Loading more…"
                  : "Load more margin notes and marks"}
              </button>
            )}
          </article>
          {bibleDisplay?.comparison ? (
            <aside
              aria-label={`Compare with ${bibleDisplay.comparison.title}`}
              className="reader-comparison licensed-bible-view min-w-0 px-6 pb-24 pt-8 md:pt-[calc(5rem+env(safe-area-inset-top))]"
              style={
                {
                  fontSize: `${settings.size / 16}rem`,
                  lineHeight: LINE_HEIGHTS[settings.spacing],
                  "--reader-font": TYPEFACE_FAMILIES[settings.typeface],
                  "--reader-size": `${settings.size / 16}rem`,
                  "--reader-leading": LINE_HEIGHTS[settings.spacing],
                } as React.CSSProperties
              }
            >
              <h2 className="mb-5 font-sans text-base">
                {bibleDisplay.comparison.title} ·{" "}
                {bibleDisplay.comparison.abbreviation}
              </h2>
              <div
                data-yv-sdk=""
                data-slot="yv-bible-renderer"
                dir="auto"
                lang={bibleDisplay.comparison.language}
                className="licensed-bible-text"
                dangerouslySetInnerHTML={{
                  __html: sanitizeHtml(bibleDisplay.comparison.html, {
                    ADD_TAGS: ["sup"],
                    ADD_ATTR: ["style", "class", "target"],
                  }),
                }}
              />
              <p className="mt-6 whitespace-pre-line font-sans text-xs leading-5 text-[var(--reader-fg-soft)]">
                {bibleDisplay.comparison.copyright}
              </p>
              {safeHttpUrl(bibleDisplay.comparison.publisherUrl) ? (
                <a
                  className="inline-flex min-h-11 items-center font-sans text-sm underline underline-offset-4"
                  href={safeHttpUrl(bibleDisplay.comparison.publisherUrl)!}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  {bibleDisplay.comparison.publisher}
                </a>
              ) : (
                <p className="font-sans text-sm text-[var(--reader-fg-soft)]">
                  {bibleDisplay.comparison.publisher}
                </p>
              )}
            </aside>
          ) : null}
        </div>
      </main>

      <Sidenotes
        key={`${articleId}:${unitIndex ?? ""}`}
        containerRef={articleRef}
        mode={marginMode}
        version={paragraphs.version}
        layoutKey={settings}
        annotations={annotations}
        userNotes={articleNotes}
        hasMoreUserNotes={readerData.hasMore}
        marks={marks}
        waiting={marginNotesPending(article) || alongsideAnchor !== null}
        waitingAnchor={alongsideAnchor}
        openId={activeAnnotationId}
        answers={answers}
        openAnswerId={answerPaneOpen ? null : companion.openId}
        onOpenAnswer={openAnswer}
        onClose={closeNote}
        onOpenNotes={() => void requestOpenNotes()}
        openCard={
          companion.thread && !answerPaneOpen
            ? answerCard(true)
            : annotationCard(true)
        }
      />

      {marginMode === "phone" && companion.thread && !answerPaneOpen && (
        <AnswerUnfold
          containerRef={articleRef}
          version={paragraphs.version}
          id={companion.thread.id}
          paragraphIndex={companion.thread.paragraphIndex}
        >
          {answerCard(true)}
        </AnswerUnfold>
      )}

      {marginMode === "sheet" &&
        companion.thread &&
        !answerPaneOpen &&
        answerCard(false)}

      {marginMode !== "sidenotes" && (
        <FoldedArticleAnswers
          containerRef={articleRef}
          version={paragraphs.version}
          items={answers.filter(
            (a) =>
              a.paragraphIndex === null &&
              !a.selection &&
              a.id !== companion.openId,
          )}
          onOpen={openAnswer}
        />
      )}

      {marginMode === "phone" && (
        <NoteUnfold
          containerRef={articleRef}
          version={paragraphs.version}
          annotation={openAnnotation ?? null}
          paragraph={
            activeAnnotation?.paragraphIndex != null
              ? activeAnnotation.paragraphIndex + 1
              : null
          }
          sheetOpen={phoneSheet}
          kept={openAnnotationKept}
          keeping={keepingAnnotation}
          onKeep={handleKeepAnnotation}
          source={copiedSource}
          place={openPlace}
          onStep={stepAnnotation}
          onFold={closeAnnotation}
          onOpenCard={() => setPhoneSheet(true)}
        />
      )}

      {marginMode !== "sidenotes" &&
        (marginMode !== "phone" || phoneSheet) &&
        annotationCard(false)}

      {/* A book is asked about through its outline and matching passages, with the part on screen as the ¶ numbers' home */}
      <ArticleAsk
        noun={isBook ? "book" : "article"}
        open={articleAskOpen}
        onOpenChange={setArticleAskOpen}
        hidden={Boolean(
          wordStudyOpen ||
            companion.thread ||
            studyPane ||
            studyHistoryOpen ||
            activeAnnotation ||
            notesPanelOpen ||
            listen.active ||
            saveError,
        )}
        hideTrigger={backMatterInView || Boolean(!isBook && frontMatterInView)}
        onAsk={async (question) => {
          if (!(await prepareReadingSurface())) return false;
          setStudyHistoryOpen(false);
          savedAnswer.cancel();
          setActiveAnnotation(null);
          companion.startArticle(question);
          return true;
        }}
        depth={settings.answerDepth}
        onDepthChange={(answerDepth) => updateSettings({ answerDepth })}
        web={webSearchEnabled(settings)}
        onWebChange={(on) =>
          updateSettings({ webSearch: on ? "always" : "off" })
        }
        history={articleHistoryFromPreviews(companion.answers, savedThreads)}
        onOpen={openAnswer}
      />

      <div
        className={
          listen.active || articleAskOpen ? "hidden sm:contents" : "contents"
        }
      >
        <ReaderReturnChip entry={returnTo} onBack={backToParagraph} />
      </div>
      {leavingLink ? (
        <ReaderLinkMenu
          key={leavingLink.href}
          link={leavingLink}
          onClose={closeLeavingLink}
        />
      ) : null}

      {answerThread && answerPaneOpen && answerCard(false, true)}

      {wordStudy?.articleKey === articleKey && (
        <ReaderPane
          title={
            wordStudy.selectedText
              ? `Word study · ${wordStudy.selectedText}`
              : "Original-language word study"
          }
          focusFallback={articleRef}
          style={{
            "--reader-pane-size": `${settings.size / 16}rem`,
            "--reader-leading": `${LINE_HEIGHTS[settings.spacing]}`,
            "--reader-font": TYPEFACE_FAMILIES[settings.typeface],
            fontFamily: TYPEFACE_FAMILIES[settings.typeface],
          }}
          onClose={() => {
            surfaceIntent.current++;
            setWordStudy(null);
          }}
        >
          <div className="text-[length:var(--reader-size)] leading-[var(--reader-leading)]">
            <BibleWordStudy
              key={`${wordStudy.reference}:${wordStudy.selectedText ?? ""}`}
              reference={wordStudy.reference}
              selectedText={wordStudy.selectedText}
              sentence={wordStudy.sentence}
              offset={wordStudy.offset}
            />
          </div>
        </ReaderPane>
      )}

      {(studyPane || studyHistoryOpen) && (
        <ReaderPane
          title={
            studyPane
              ? `Deep study · ${studyReferenceLabel(studyPane.selection.referenceKey)}`
              : "Saved deep studies"
          }
          onClose={() => {
            if (studyHistoryOpen) setStudyHistoryOpen(false);
            else void closeStudy();
          }}
          focusFallback={articleRef}
          style={
            {
              "--reader-pane-size": `${settings.size / 16}rem`,
              "--reader-leading": `${LINE_HEIGHTS[settings.spacing]}`,
              fontFamily: TYPEFACE_FAMILIES[settings.typeface],
            } satisfies React.CSSProperties & {
              "--reader-pane-size": string;
              "--reader-leading": string;
            }
          }
        >
          <div className="pb-8 text-[length:var(--reader-size)] leading-[var(--reader-leading)]">
            <QueryBoundary
              key={
                studyPane?.studyId ??
                (studyHistoryOpen ? "history" : "starting")
              }
              fallback={(retry) => (
                <InlineError
                  message="This saved study could not load. Reopen its latest result or try again."
                  onRetry={retry}
                />
              )}
            >
              {studyHistoryOpen ? (
                <ScriptureStudyHistory
                  articleId={articleKey}
                  onOpen={(...args) => void openSavedStudy(...args)}
                />
              ) : studyPane?.studyId ? (
                <ScriptureStudyContent
                  key={studyPane.studyId}
                  studyId={studyPane.studyId}
                  onAnchor={(verseId) => void jumpToStudyVerse(verseId)}
                  onRun={trackStudyRun}
                  onRemoved={forgetStudy}
                />
              ) : studyPane?.pending ? (
                <StudySkeleton />
              ) : null}
            </QueryBoundary>
            {studyPane?.error && (
              <AiFailure>
                <InlineError
                  message={studyPane.error}
                  onRetry={() => {
                    if (studyPane.studyId) void closeStudy();
                    else void startStudy(studyPane.selection);
                  }}
                />
              </AiFailure>
            )}
          </div>
        </ReaderPane>
      )}

      {/* Notes side panel */}
      <NotesPanel
        articleId={articleId}
        unitIndex={unit}
        isOpen={notesPanelOpen}
        initialNoteId={linkedNote}
        onClose={() => setNotesPanelOpen(false)}
        pendingSelection={pendingSelection}
        onClearSelection={() => setPendingSelection(null)}
        onJump={jumpToParagraph}
        onAnswerDeleted={companion.forget}
        onRegisterRequestClose={registerNotesRequestClose}
      />
    </>
  );
}
