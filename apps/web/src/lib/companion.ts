"use client";
import { api } from "@marginalia/backend/convex/_generated/api";
import type { Doc, Id } from "@marginalia/backend/convex/_generated/dataModel";
import {
  DEVICE_MODEL,
  isDeviceAnswer,
  localUsage,
} from "@marginalia/backend/local-context";
import type { PreparedReference } from "@marginalia/backend/prepared-representation";
import { useMutation } from "convex/react";
import { useCallback, useEffect, useRef, useState } from "react";
import { abortable } from "./abortable";
import { answerBuffer } from "./answer-buffer";
import {
  type CompanionContext,
  companionContext,
  isSummarySelection,
  passageSentence,
} from "./companion-context";
import {
  clearAnswers,
  leaveArticle,
  restoreAnswers,
  type StoredAnswer,
  stayOnArticle,
  writeAnswers,
} from "./companion-session";
import { answerOnDevice } from "./device-companion";
import { failureSentence } from "./failure-copy";
import { occurrencesBefore, senseOf, sentenceAround, termOf } from "./lookups";
import type { OfflineContextValue } from "./offline/context";
import {
  isOfflineTempId,
  mutationTarget,
  offlineTempId,
} from "./offline/overlay";
import { getArticleBody, paragraphIndexOf, paragraphText } from "./paragraphs";
import { preparedAsk } from "./prepared-ask";
import { type ReaderSettings, webSearchEnabled } from "./reader-settings";
import { postReaderRequest, type ReaderTransport } from "./reader-transport";
import { rangeText } from "./text-range";

/** "article" is a question about the whole piece, with no highlighted passage. */
export type CompanionMode =
  | "explain"
  | "simplify"
  | "define"
  | "ask"
  | "article";

export interface CompanionTurn {
  role: "user" | "assistant";
  content: string;
}

export interface CompanionThread {
  /** Local identity for the answer; stays the same once it is kept. */
  id: string;
  /** The saved record, once the reader has kept the answer. */
  savedId?: Id<"companionThreads">;
  mode: CompanionMode;
  selection: string;
  usage?: string;
  usageOffset?: number;
  question?: string;
  paragraphIndex: number | null;
  summaryDefinition?: boolean;
  turns: CompanionTurn[];
  status: "streaming" | "done" | "error";
  error?: string;
  errorCode?: string;
  planPaused?: boolean;
  model?: string | null;
  reopenedOffline?: boolean;
  /** Keep has been pressed and the record is being written. */
  keeping?: boolean;
  /** A follow-up finished but the kept record didn't take it; the card offers Retry. */
  syncFailed?: boolean;
  /** The server's sentence for that failure, when it gave one. */
  syncError?: string;
  /** Which match of the selected words in its paragraph was selected. */
  occurrence?: number;
  /**
   * The same, counting the term without its surrounding punctuation, as the
   * lookup log's key does: "bass," and "bass." in one sentence are the first
   * and second "bass", not two first matches that the log would merge.
   */
  wordOccurrence?: number;
  /** The last paragraph the selection crosses, when it crosses more than one. */
  paragraphEnd?: number;
  /** The last completed transcript: what a refresh restores, however a follow-up ends. */
  doneTurns?: CompanionTurn[];
  /** A thread saved before answers became temporary: shown as a temporary copy until kept. */
  legacyId?: Id<"companionThreads">;
  annotation?: Doc<"companionThreads">["annotation"];
}

/** Unplaced definitions cannot use a paragraph-anchored margin card. This also
 * covers hydrated/legacy definitions, not only this visit's explicit expansion. */
export function companionNeedsPane(
  thread: Pick<CompanionThread, "mode" | "paragraphIndex">,
) {
  return (
    thread.mode === "article" ||
    (thread.mode === "define" && thread.paragraphIndex === null)
  );
}

/** A request the backend refused with a reason the reader can act on. */
export class ReaderRequestError extends Error {
  constructor(
    message: string,
    readonly code?: string,
  ) {
    super(message);
  }
}

export function canAnswerLocally(error: Error) {
  if (error instanceof TypeError) return true;
  if (!(error instanceof ReaderRequestError)) return false;
  return [
    "no_provider",
    "rate_limited",
    "models_unavailable",
    "chatgpt_usage_limit",
    "chatgpt_not_eligible",
    "chatgpt_plan_disabled",
    "chatgpt_reconnect",
    "chatgpt_configuration",
    "device_only",
  ].includes(error.code ?? "");
}

/** The backend's reason for a failed request, e.g. a missing provider key. */
export async function readerRequestError(res: Response, signal?: AbortSignal) {
  const text = signal
    ? await abortable(res.text(), signal)
    : await res.text().catch(() => "");
  try {
    const body = JSON.parse(text) as { error?: unknown; code?: unknown };
    if (typeof body.error === "string")
      return new ReaderRequestError(
        body.error,
        typeof body.code === "string" ? body.code : undefined,
      );
  } catch {}
  return new ReaderRequestError(text || `Request failed (${res.status})`);
}

/** Streams a plain-text answer from one of the Convex HTTP endpoints. */
export async function streamFromConvex(
  path: "/api/companion" | "/api/library",
  body: Record<string, unknown>,
  handlers: {
    signal: AbortSignal;
    transport?: ReaderTransport;
    onModel: (model: string | null) => void;
    onText: (chunk: string) => void;
  },
) {
  const res = await postReaderRequest(
    path.replace(/^\/api\//, ""),
    body,
    handlers.signal,
    handlers.transport,
  );
  if (!res.ok || !res.body)
    throw await readerRequestError(res, handlers.signal);
  handlers.onModel(res.headers.get("X-Companion-Model"));
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  try {
    for (;;) {
      const { done, value } = await abortable(reader.read(), handlers.signal);
      if (done) break;
      handlers.onText(value);
    }
  } finally {
    // Do not wait for a broken upstream's cancellation handshake.
    void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

/** Which match of the selected words in its paragraph the range is. */
function occurrenceOf(range: Range, term = rangeText(range)): number {
  const paragraph = (
    range.startContainer instanceof Element
      ? range.startContainer
      : range.startContainer.parentElement
  )?.closest("[data-para]");
  if (!paragraph) return 0;
  const before = document.createRange();
  before.selectNodeContents(paragraph);
  before.setEnd(range.startContainer, range.startOffset);
  return occurrencesBefore(rangeText(before), term);
}

/** The last paragraph a selection crosses, when it crosses more than one. */
function paragraphEndOf(range: Range): number | undefined {
  const start = paragraphIndexOf(range.startContainer);
  let end = paragraphIndexOf(range.endContainer);
  if (start === null || end === null || end <= start) return undefined;
  // A selection that stops at the very start of a block has not entered it.
  if (range.endOffset === 0) end -= 1;
  return end > start ? end : undefined;
}

/** An unkept answer with a completed transcript is held for a refresh. */
const holdsForRefresh = (a: CompanionThread) =>
  !a.savedId && (a.doneTurns?.length ?? 0) > 0;

const toStored = (a: CompanionThread): StoredAnswer => ({
  id: a.id,
  mode: a.mode,
  selection: a.selection,
  usage: a.usage,
  usageOffset: a.usageOffset,
  question: a.question,
  paragraphIndex: a.paragraphIndex,
  summaryDefinition: a.summaryDefinition,
  // Not `turns`: a follow-up that is still streaming or failed must not cost
  // the completed answer before it.
  turns: a.doneTurns ?? a.turns,
  model: a.model ?? null,
  occurrence: a.occurrence,
  wordOccurrence: a.wordOccurrence,
  paragraphEnd: a.paragraphEnd,
  legacyId: a.legacyId,
  annotation: a.annotation,
});

const fromStored = (a: StoredAnswer): CompanionThread => ({
  ...a,
  doneTurns: a.turns,
  // SAFETY: only fromDoc sets legacyId, from a companionThreads document's own _id.
  legacyId: a.legacyId as Id<"companionThreads"> | undefined,
  annotation: a.annotation
    ? {
        ...a.annotation,
        id: a.annotation.id as Id<"annotations">,
      }
    : undefined,
  status: "done",
});

type ReopenThread = Pick<
  Doc<"companionThreads">,
  | "_id"
  | "mode"
  | "selection"
  | "question"
  | "paragraphIndex"
  | "occurrence"
  | "paragraphEnd"
  | "summaryDefinition"
  | "turns"
  | "model"
  | "keptAt"
  | "annotation"
> & { reopenedOffline?: boolean };

const fromDoc = (doc: ReopenThread): CompanionThread => ({
  id: doc._id,
  // Only an answer the reader chose to keep is a kept record. An older,
  // automatically saved thread is a temporary copy: its follow-ups stay
  // temporary, and Keep upgrades that same row.
  savedId: doc.keptAt === undefined ? undefined : doc._id,
  legacyId: doc.keptAt === undefined ? doc._id : undefined,
  mode: doc.mode,
  selection: doc.selection,
  question: doc.question,
  paragraphIndex: doc.paragraphIndex ?? null,
  occurrence: doc.occurrence,
  paragraphEnd: doc.paragraphEnd,
  summaryDefinition: doc.summaryDefinition,
  annotation: doc.annotation,
  turns: doc.turns,
  doneTurns: doc.turns,
  status: "done",
  model: doc.model ?? null,
  reopenedOffline: doc.reopenedOffline,
});

function isSavedDefinition(thread: CompanionThread) {
  return (
    thread.mode === "define" &&
    (thread.savedId || thread.legacyId) &&
    !thread.summaryDefinition &&
    thread.paragraphIndex !== null
  );
}

function savedDefinitionUsage(
  container: HTMLElement | null,
  thread: CompanionThread,
) {
  const { paragraphIndex, paragraphEnd, selection, occurrence } = thread;
  if (paragraphIndex === null) return;
  if (paragraphEnd !== undefined && paragraphEnd !== paragraphIndex) return;
  const paragraph = getArticleBody(container)?.querySelector<HTMLElement>(
    `[data-para="${paragraphIndex + 1}"]`,
  );
  if (!paragraph || paragraph.closest("[data-marginalia-ui]")) return;
  const text = paragraphText(paragraph);
  const count = occurrencesBefore(text, selection);
  if (occurrence === undefined && count !== 1) return;
  const index = occurrence ?? 0;
  if (!Number.isSafeInteger(index) || index < 0 || index >= count) return;
  return localUsage(text, selection, index);
}

type OfflineLibrary = Pick<
  OfflineContextValue,
  "enqueueMutation" | "outbox"
> & {
  status: { isOfflineMode: boolean };
};

function writeOffline(library?: OfflineLibrary, threadId?: string) {
  if (!library) return;
  if (
    library.status.isOfflineMode ||
    navigator.onLine === false ||
    (threadId &&
      (isOfflineTempId(threadId) ||
        library.outbox.some((entry) => mutationTarget(entry) === threadId)))
  )
    return library.enqueueMutation;
}

export function useCompanion({
  articleId,
  containerRef,
  title,
  settings,
  offline,
  savedThreads,
  unitIndex = null,
  source,
  bibleStudySource = false,
}: {
  articleId: Id<"articles">;
  /** The part of a book on screen. Answers belong to it: their paragraph numbers are its own. */
  unitIndex?: number | null;
  containerRef: React.RefObject<HTMLElement | null>;
  title: string;
  settings: ReaderSettings;
  offline?: OfflineLibrary;
  savedThreads?: readonly { _id: Id<"companionThreads">; answerId?: string }[];
  /** Bootstrap prose only; annotations/layout must not invalidate preparation. */
  source?: { content?: string; contentHtml?: string };
  /** A licensed edition is displayed; AI receives only the saved public-domain source. */
  bibleStudySource?: boolean;
}) {
  // The ref is the truth; the state mirrors it for rendering. Handlers read
  // the ref, so a quick second action never acts on a stale render.
  const answersRef = useRef<CompanionThread[]>([]);
  const [answers, setAnswersState] = useState<CompanionThread[]>([]);
  const [openId, setOpenState] = useState<string | null>(null);
  const openIdRef = useRef<string | null>(null);
  const controllers = useRef(new Map<string, AbortController>());
  const flushers = useRef(new Map<string, () => void>());
  const preparedRef = useRef<{
    scope: string;
    content?: string;
    contentHtml?: string;
    container: HTMLElement | null;
    value: ReturnType<typeof preparedAsk>;
  } | null>(null);
  const sourceReady = source !== undefined;
  const sourceContent = source?.content;
  const sourceHtml = source?.contentHtml;
  // What this visit's answers are filed under in session storage
  const scope = unitIndex === null ? articleId : `${articleId}:${unitIndex}`;
  // The article whose answers may be written to session storage; null once left.
  const live = useRef<string | null>(null);
  const latest = useRef({ title, settings, offline });
  useEffect(() => {
    latest.current = { title, settings, offline };
  });

  const keepThread = useMutation(api.companionThreads.keep);
  const updateTurns = useMutation(api.companionThreads.updateTurns);
  const removeThread = useMutation(api.companionThreads.remove);
  const recordLookup = useMutation(api.lookups.record);

  const set = useCallback((next: CompanionThread[], save = false) => {
    answersRef.current = next;
    setAnswersState(next);
    if (save && live.current)
      writeAnswers(live.current, next.filter(holdsForRefresh).map(toStored));
  }, []);
  const discardEmptyDefinition = useCallback(
    (id: string) => {
      const lookup = answersRef.current.find((answer) => answer.id === id);
      if (
        lookup?.mode !== "define" ||
        lookup.status !== "error" ||
        lookup.savedId ||
        lookup.legacyId ||
        lookup.doneTurns?.length ||
        lookup.turns.some(
          (turn) => turn.role === "assistant" && turn.content.trim(),
        )
      )
        return;
      controllers.current.delete(id);
      flushers.current.delete(id);
      set(answersRef.current.filter((answer) => answer.id !== id));
    },
    [set],
  );
  const setOpenId = useCallback(
    (next: string | null) => {
      const previous = openIdRef.current;
      openIdRef.current = next;
      setOpenState(next);
      if (previous && previous !== next) discardEmptyDefinition(previous);
    },
    [discardEmptyDefinition],
  );
  const patch = useCallback(
    (
      id: string,
      change: (t: CompanionThread) => CompanionThread,
      save = false,
    ) =>
      set(
        answersRef.current.map((a) => (a.id === id ? change(a) : a)),
        save,
      ),
    [set],
  );

  useEffect(() => {
    if (!savedThreads?.length) return;
    for (const answer of answersRef.current) {
      if (!answer.savedId || !isOfflineTempId(answer.savedId)) continue;
      const saved = savedThreads.find(
        (thread) =>
          thread.answerId &&
          !isOfflineTempId(thread._id) &&
          offlineTempId("answer", thread.answerId) === answer.savedId,
      );
      if (saved)
        patch(answer.id, (current) => ({ ...current, savedId: saved._id }));
    }
  }, [savedThreads, patch]);

  /** Writes a kept answer's transcript to its record, marking the card when that fails. */
  const syncKept = useCallback(
    (id: string, savedId: Id<"companionThreads">) => {
      const current = answersRef.current.find((a) => a.id === id);
      if (!current) return;
      patch(id, (t) => ({ ...t, syncFailed: false, syncError: undefined }));
      const write = writeOffline(latest.current.offline, savedId);
      const update = {
        threadId: savedId,
        turns: current.turns,
        model: current.model ?? undefined,
      };
      const saving = write
        ? write({
            type: "answer.update",
            articleId,
            unitIndex: unitIndex ?? undefined,
            ...update,
          })
        : updateTurns(update);
      saving.catch((error) =>
        patch(id, (t) => ({
          ...t,
          syncFailed: true,
          syncError: failureSentence(error, "Couldn't update the kept answer."),
        })),
      );
    },
    [articleId, unitIndex, patch, updateTurns],
  );

  // Arriving on an article restores a refresh's answers; leaving it clears them.
  // Cleanup does not run on a refresh, so a refresh never clears.
  useEffect(() => {
    live.current = scope;
    stayOnArticle(scope);
    set(restoreAnswers(scope).map(fromStored));
    setOpenId(null);
    const running = controllers.current;
    return () => {
      live.current = null;
      preparedRef.current = null;
      for (const flush of flushers.current.values()) flush();
      flushers.current.clear();
      leaveArticle(scope);
      for (const controller of running.values()) controller.abort();
      running.clear();
    };
  }, [scope, set, setOpenId]);

  useEffect(() => {
    // Prose replacement invalidates in-flight answers, not annotation renders.
    if (
      answersRef.current.some(
        (a) =>
          a.status === "streaming" &&
          controllers.current.get(a.id)?.signal.aborted,
      )
    )
      set(
        answersRef.current.map((a) =>
          a.status === "streaming" &&
          controllers.current.get(a.id)?.signal.aborted
            ? {
                ...a,
                status: "error",
                error: "The displayed text changed. Ask again.",
              }
            : a,
        ),
      );
    return () => {
      const cached = preparedRef.current;
      if (
        cached?.scope === scope &&
        cached.content === sourceContent &&
        cached.contentHtml === sourceHtml
      )
        preparedRef.current = null;
      if (sourceReady)
        for (const controller of controllers.current.values())
          controller.abort();
    };
  }, [scope, sourceReady, sourceContent, sourceHtml, set]);

  // Coming back from the back/forward cache restores the page as it was, but
  // the reader left the article: its unkept answers are gone, as after any leave.
  useEffect(() => {
    const onPageShow = (event: PageTransitionEvent) => {
      if (!event.persisted) return;
      clearAnswers(scope);
      for (const a of answersRef.current)
        if (!a.savedId) controllers.current.get(a.id)?.abort();
      set(answersRef.current.filter((a) => a.savedId));
      if (!answersRef.current.some((a) => a.id === openIdRef.current))
        setOpenId(null);
    };
    window.addEventListener("pageshow", onPageShow);
    return () => window.removeEventListener("pageshow", onPageShow);
  }, [scope, set, setOpenId]);

  const run = useCallback(
    async (base: CompanionThread, history: CompanionTurn[]) => {
      controllers.current.get(base.id)?.abort();
      if (
        isSavedDefinition(base) &&
        (bibleStudySource || !savedDefinitionUsage(containerRef.current, base))
      ) {
        patch(base.id, (answer) => ({
          ...answer,
          usage: undefined,
          usageOffset: undefined,
          status: "error",
          error: "This passage changed. Select the word again to ask about it.",
        }));
        return;
      }
      const controller = new AbortController();
      controllers.current.set(base.id, controller);

      const streaming: CompanionThread = {
        ...base,
        turns: [...history, { role: "assistant", content: "" }],
        status: "streaming",
        error: undefined,
        errorCode: undefined,
      };
      set(
        answersRef.current.some((a) => a.id === base.id)
          ? answersRef.current.map((a) => (a.id === base.id ? streaming : a))
          : [...answersRef.current, streaming],
      );
      setOpenId(base.id);

      const { title, settings, offline } = latest.current;
      const retrieval =
        !bibleStudySource &&
        sourceReady &&
        (base.mode === "ask" || base.mode === "article");
      const { sentenceOffset, ...context }: CompanionContext =
        base.summaryDefinition
          ? { paragraphs: [] }
          : bibleStudySource
            ? {
                paragraphs: (sourceContent ?? "")
                  .split(/\n\n+/)
                  .filter(Boolean),
              }
            : retrieval
              ? { paragraphs: [] }
              : companionContext(containerRef.current, base);
      const { paragraphs } = context;

      const sentence =
        context.sentence ??
        (base.mode === "ask" && !bibleStudySource
          ? passageSentence(containerRef.current, base)
          : undefined) ??
        (base.mode === "define"
          ? sentenceAround(
              base.paragraphIndex === null
                ? ""
                : (paragraphs[
                    context.paragraphIndices?.indexOf(base.paragraphIndex) ??
                      base.paragraphIndex
                  ] ?? ""),
              base.selection,
              base.occurrence,
            )
          : undefined);

      if (base.mode === "define" && sentence)
        patch(base.id, (thread) => ({
          ...thread,
          usage: sentence,
          usageOffset: sentenceOffset,
        }));

      let answer = "";
      let model: string | null = base.model ?? null;
      const current = () =>
        controllers.current.get(base.id) === controller &&
        live.current === scope;
      const buffer = answerBuffer(() => {
        if (!current()) return;
        patch(base.id, (t) => {
          const turns = t.turns.slice();
          turns[turns.length - 1] = { role: "assistant", content: answer };
          return { ...t, turns };
        });
      });
      flushers.current.set(base.id, buffer.flush);
      const continuingOnDevice =
        isDeviceAnswer(base.model) || base.reopenedOffline;
      try {
        if (
          continuingOnDevice ||
          offline?.status.isOfflineMode ||
          navigator.onLine === false
        ) {
          throw new ReaderRequestError(
            continuingOnDevice
              ? "This conversation stays on this device. Check offline answers in Reading settings or start a new question."
              : "Offline answers aren’t ready in this browser. Check Reading settings when you reconnect.",
            "device_only",
          );
        }
        let prepared: PreparedReference | undefined;
        let preparation: ReturnType<typeof preparedAsk> | undefined;
        if (retrieval) {
          let cached = preparedRef.current;
          if (
            !cached ||
            cached.scope !== scope ||
            cached.content !== sourceContent ||
            cached.contentHtml !== sourceHtml ||
            cached.container !== containerRef.current
          ) {
            cached = {
              scope,
              content: sourceContent,
              contentHtml: sourceHtml,
              container: containerRef.current,
              value: preparedAsk({
                articleId,
                unitIndex,
                content: sourceContent,
                contentHtml: sourceHtml,
                container: containerRef.current,
              }),
            };
            preparedRef.current = cached;
          }
          preparation = cached.value;
          prepared = await preparation.get(controller.signal);
        }
        const send = () =>
          streamFromConvex(
            "/api/companion",
            {
              mode: base.mode,
              summaryDefinition: base.summaryDefinition,
              articleId,
              // A book is answered from its outline and matching passages, with this part on screen
              unitIndex:
                base.mode === "article" || prepared
                  ? (unitIndex ?? undefined)
                  : undefined,
              title,
              ...context,
              prepared,
              selection: base.selection,
              paragraphIndex: context.paragraphIndex ?? base.paragraphIndex,
              paragraphEnd: context.paragraphEnd ?? base.paragraphEnd,
              sentence,
              // Define names the usage; a passage Ask's long paragraph is cut around it
              occurrence:
                sentence || base.mode === "ask"
                  ? (base.occurrence ?? 0)
                  : undefined,
              question: base.question,
              history,
              length: settings.answerLength,
              level: settings.answerLevel,
              depth: settings.answerDepth,
              web: webSearchEnabled(settings),
            },
            {
              signal: controller.signal,
              onModel: (m) => {
                if (!current()) return;
                model = m;
                patch(base.id, (t) => ({ ...t, model: m }));
              },
              onText: (chunk) => {
                if (!current() || controller.signal.aborted) return;
                answer += chunk;
                buffer.schedule();
              },
            },
          );
        try {
          await send();
        } catch (error) {
          // Exactly one retry, only an explicit miss before any provider/output.
          if (
            !preparation ||
            answer ||
            !(error instanceof ReaderRequestError) ||
            error.code !== "prepared_reference_miss"
          )
            throw error;
          prepared = await preparation.get(controller.signal, true);
          await send();
        }
        if (!answer.trim()) throw new Error("No answer came back. Try again.");
      } catch (error) {
        if (controller.signal.aborted || !current()) return;
        if (
          error instanceof ReaderRequestError &&
          error.code === "chatgpt_usage_limit"
        )
          patch(base.id, (thread) => ({ ...thread, planPaused: true }));
        let completedLocally = false;
        if (
          !answer &&
          !bibleStudySource &&
          !base.summaryDefinition &&
          error instanceof Error &&
          canAnswerLocally(error)
        ) {
          const local = await answerOnDevice({
            thread: { ...base, usageOffset: sentenceOffset },
            settings,
            sentence,
            title,
            history,
            container: containerRef.current,
            signal: controller.signal,
          }).catch(() => null);
          if (!current() || controller.signal.aborted) return;
          if (local) {
            completedLocally = true;
            model = DEVICE_MODEL;
            answer = local;
          }
        }
        if (!completedLocally) {
          patch(base.id, (t) => ({
            ...t,
            status: "error",
            errorCode:
              error instanceof ReaderRequestError ? error.code : undefined,
            error:
              error instanceof TypeError
                ? "Couldn’t finish the request. Check your connection and try again."
                : error instanceof Error && error.message
                  ? error.message
                  : "Something went wrong.",
          }));
          return;
        }
      } finally {
        buffer.flush();
        if (current()) {
          flushers.current.delete(base.id);
          if (openIdRef.current !== base.id) discardEmptyDefinition(base.id);
        }
      }

      if (!current() || controller.signal.aborted) return;

      const turns = [
        ...history,
        { role: "assistant" as const, content: answer },
      ];
      patch(
        base.id,
        (t) => ({ ...t, turns, doneTurns: turns, model, status: "done" }),
        true,
      );

      // A kept answer is the reader's record, so its follow-ups join it.
      const savedId = answersRef.current.find((a) => a.id === base.id)?.savedId;
      if (savedId) syncKept(base.id, savedId);

      // The lookup log keeps every completed Define, kept or not (D-DES-058).
      // Follow-ups are not new lookups, and Regenerate repeats the same one.
      if (base.mode === "define" && history.length === 0) {
        const lookup = {
          word: base.selection,
          sentence: sentence ?? "",
          paragraphIndex: base.paragraphIndex ?? undefined,
          occurrence: base.wordOccurrence ?? base.occurrence ?? 0,
          sense: senseOf(answer),
        };
        const place = { articleId, unitIndex: unitIndex ?? undefined };
        const write = writeOffline(latest.current.offline);
        const saving = write
          ? write({ type: "lookup.record", ...place, lookup })
          : recordLookup({ ...place, ...lookup });
        saving.catch((error) =>
          console.error("Couldn't log the lookup", error),
        );
      }
    },
    [
      articleId,
      containerRef,
      discardEmptyDefinition,
      patch,
      recordLookup,
      set,
      setOpenId,
      syncKept,
      unitIndex,
      scope,
      sourceReady,
      sourceContent,
      sourceHtml,
      bibleStudySource,
    ],
  );

  const start = useCallback(
    (args: { mode: CompanionMode; range: Range; question?: string }) => {
      const container = containerRef.current;
      if (
        !container?.contains(args.range.startContainer) ||
        !container.contains(args.range.endContainer)
      )
        return;
      const selection = rangeText(args.range);
      if (!selection) return;
      const summaryDefinition =
        args.mode === "define" && isSummarySelection(args.range);
      const id = crypto.randomUUID();
      if (bibleStudySource && !summaryDefinition) {
        // Never mistake an English translation's selected wording for a lemma.
        run(
          {
            id,
            mode: "article",
            selection: "",
            paragraphIndex: null,
            question:
              args.question?.trim() ||
              "Explain the meaning and context of this Bible passage using the supplied World English Bible study source. This is a passage study, not a definition of the wording in the displayed translation.",
            turns: [],
            status: "streaming",
          },
          [],
        );
        return id;
      }
      run(
        {
          id,
          mode: args.mode,
          summaryDefinition: summaryDefinition || undefined,
          selection,
          question: args.question,
          paragraphIndex: summaryDefinition
            ? null
            : paragraphIndexOf(args.range.startContainer),
          occurrence: occurrenceOf(args.range),
          wordOccurrence: occurrenceOf(
            args.range,
            termOf(rangeText(args.range)) || rangeText(args.range),
          ),
          paragraphEnd: paragraphEndOf(args.range),
          turns: [],
          status: "streaming",
        },
        [],
      );
      return id;
    },
    [run, bibleStudySource, containerRef],
  );

  const startArticle = useCallback(
    (question: string) => {
      if (!question.trim()) return;
      run(
        {
          id: crypto.randomUUID(),
          mode: "article",
          selection: "",
          question: question.trim(),
          paragraphIndex: null,
          turns: [],
          status: "streaming",
        },
        [],
      );
    },
    [run],
  );

  /** Opens an answer already in this visit. */
  const openAnswer = useCallback(
    (id: string) => {
      const thread = answersRef.current.find((item) => item.id === id);
      if (thread && isSavedDefinition(thread)) {
        const usage = bibleStudySource
          ? undefined
          : savedDefinitionUsage(containerRef.current, thread);
        patch(id, (answer) => ({
          ...answer,
          usage: usage?.sentence,
          usageOffset: usage?.sentenceOffset,
        }));
      }
      setOpenId(id);
    },
    [bibleStudySource, containerRef, patch, setOpenId],
  );

  /** Opens a kept answer without calling the model again. */
  const open = useCallback(
    (doc: ReopenThread) => {
      const existing = answersRef.current.find(
        (a) => a.id === doc._id || a.savedId === doc._id,
      );
      if (!existing) set([...answersRef.current, fromDoc(doc)]);
      openAnswer(existing?.id ?? doc._id);
    },
    [openAnswer, set],
  );

  const openThread = useCallback(
    () => answersRef.current.find((a) => a.id === openIdRef.current),
    [],
  );

  const followUp = useCallback(
    (question: string) => {
      const current = openThread();
      if (
        !current ||
        current.status === "streaming" ||
        current.keeping ||
        !question.trim()
      )
        return;
      run(current, [
        ...current.turns,
        { role: "user", content: question.trim() },
      ]);
    },
    [openThread, run],
  );

  const regenerate = useCallback(() => {
    const current = openThread();
    if (!current || current.keeping) return;
    const history =
      current.turns[current.turns.length - 1]?.role === "assistant"
        ? current.turns.slice(0, -1)
        : current.turns;
    run(current, history);
  }, [openThread, run]);

  /** Keeps an answer: the one place a new reader writes a thread. */
  const keep = useCallback(
    async (id: string): Promise<boolean> => {
      const current = answersRef.current.find((a) => a.id === id);
      // One Keep at a time per answer, and only for a finished, unkept answer.
      if (
        !current ||
        current.savedId ||
        current.keeping ||
        current.status !== "done"
      )
        return false;
      patch(id, (t) => ({ ...t, keeping: true }));
      try {
        const answer = {
          answerId: current.id,
          legacyId: current.legacyId,
          mode: current.mode,
          summaryDefinition: current.summaryDefinition,
          selection: current.selection,
          question: current.question,
          paragraphIndex: current.paragraphIndex ?? undefined,
          occurrence: current.occurrence,
          paragraphEnd: current.paragraphEnd,
          turns: current.turns,
          model: current.model ?? undefined,
          annotation: current.annotation,
        };
        const place = { articleId, unitIndex: unitIndex ?? undefined };
        const write = writeOffline(latest.current.offline);
        let savedId: Id<"companionThreads">;
        if (write) {
          await write({ type: "answer.keep", ...place, answer });
          savedId =
            current.legacyId ??
            (offlineTempId(
              "answer",
              answer.answerId,
            ) as Id<"companionThreads">);
        } else {
          savedId = await keepThread({ ...place, ...answer });
        }
        // Saving it drops it from session storage: the record is now the copy.
        patch(
          id,
          (t) => ({ ...t, savedId, legacyId: undefined, keeping: false }),
          true,
        );
        return true;
      } catch {
        patch(id, (t) => ({ ...t, keeping: false }));
        return false;
      }
    },
    [articleId, unitIndex, keepThread, patch],
  );

  /** Retries writing a kept answer's latest transcript after a failed update. */
  const resync = useCallback(
    (id: string) => {
      const savedId = answersRef.current.find((a) => a.id === id)?.savedId;
      if (savedId) syncKept(id, savedId);
    },
    [syncKept],
  );

  /** Folds the open answer back into the margin; it stays for the visit. */
  const collapse = useCallback(() => setOpenId(null), [setOpenId]);

  const stop = useCallback(
    (id: string) => {
      if (
        answersRef.current.find((answer) => answer.id === id)?.status !==
        "streaming"
      )
        return;
      flushers.current.get(id)?.();
      controllers.current.get(id)?.abort();
      patch(id, (t) => ({ ...t, status: "error", error: "Stopped." }));
    },
    [patch],
  );

  const remove = useCallback(
    async (id: string) => {
      const current = answersRef.current.find((a) => a.id === id);
      // Dismissing while Keep is writing would leave the new record behind.
      if (!current || current.keeping) return;
      // Deleting an older saved answer deletes its row too, or it would return.
      // The row goes first: if that fails the answer is still here to Retry.
      const recordId = current.savedId ?? current.legacyId;
      if (recordId) {
        const write = writeOffline(latest.current.offline, recordId);
        if (write)
          await write({
            type: "answer.remove",
            articleId,
            unitIndex: unitIndex ?? undefined,
            threadId: recordId,
          });
        else await removeThread({ threadId: recordId });
      }
      controllers.current.get(id)?.abort();
      controllers.current.delete(id);
      set(
        answersRef.current.filter((a) => a.id !== id),
        true,
      );
      if (openIdRef.current === id) setOpenId(null);
    },
    [articleId, unitIndex, removeThread, set, setOpenId],
  );

  /** Drops an answer whose record was deleted elsewhere, such as in the notes pane. */
  const forget = useCallback(
    (recordId: string) => {
      const gone = answersRef.current.filter(
        (a) =>
          a.id === recordId ||
          a.savedId === recordId ||
          a.legacyId === recordId,
      );
      if (!gone.length) return;
      for (const a of gone) controllers.current.get(a.id)?.abort();
      set(
        answersRef.current.filter((a) => !gone.includes(a)),
        true,
      );
      if (gone.some((a) => a.id === openIdRef.current)) setOpenId(null);
    },
    [set, setOpenId],
  );

  const openAnnotationThread = useCallback(
    (note: {
      annotationId: string;
      type: NonNullable<Doc<"companionThreads">["annotation"]>["type"];
      fallacyName?: string;
      selection: string;
      content: string;
      paragraphIndex: number | null;
    }) => {
      const id = `annotation:${note.annotationId}`;
      const existing = answersRef.current.find(
        (a) => a.id === id || a.annotation?.id === note.annotationId,
      );
      if (existing) {
        setOpenId(existing.id);
        return;
      }
      const turns: CompanionTurn[] = [
        { role: "assistant", content: note.content },
      ];
      const thread: CompanionThread = {
        id,
        mode: "explain",
        selection: note.selection,
        paragraphIndex: note.paragraphIndex,
        turns,
        doneTurns: turns,
        status: "done",
        annotation: {
          id: note.annotationId as Id<"annotations">,
          type: note.type,
          fallacyName: note.fallacyName,
        },
      };
      set([...answersRef.current, thread], true);
      setOpenId(id);
    },
    [set, setOpenId],
  );

  return {
    answers,
    openId,
    thread: answers.find((a) => a.id === openId) ?? null,
    start,
    startArticle,
    open,
    openAnswer,
    openAnnotationThread,
    collapse,
    stop,
    followUp,
    regenerate,
    keep,
    resync,
    remove,
    forget,
  };
}

/** Tints a range with the CSS Custom Highlight API, so the article DOM is never mutated. */
export function usePassageHighlight(name: string, range: Range | null) {
  useEffect(() => {
    if (!range || typeof CSS === "undefined" || !("highlights" in CSS)) return;
    CSS.highlights.set(name, new Highlight(range));
    return () => {
      CSS.highlights.delete(name);
    };
  }, [name, range]);
}
