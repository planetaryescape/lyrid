import type {
  KeptAnswer,
  MarginNote,
  Reading,
  ReadingNote,
} from "@lyrid/capture/reading";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { ReadingSession, Rect } from "../bridge";
import { AnswerCard, type LiveAnswerState } from "./AnswerCard";
import {
  keepItem,
  prepareAskTurns,
  ReadingApiError,
  recordLookup,
  removeKept,
  streamAsk,
} from "./api";
import { passageDraftPlace, readOrCreateClientKey } from "./drafts";
import { answerModeLabel, kindLabel, kindOf, plainNote } from "./kinds";
import { MarginNoteCard } from "./MarginNoteCard";
import { type LayoutNote, layoutMargin, type Placement } from "./margin-layout";
import { type LiveNewNote, ReaderNoteCard } from "./ReaderNoteCard";
import { PencilWave, UndoBar } from "./ui";
import type { ReadingController } from "./use-reading-session";

type MarginEntry =
  | {
      key: string;
      kind: "margin";
      note: MarginNote;
      replies: number;
      kept: boolean;
    }
  | { key: string; kind: "note"; note: ReadingNote }
  | { key: string; kind: "kept"; kept: KeptAnswer }
  | { key: string; kind: "liveAnswer"; answer: LiveAnswerState }
  | { key: string; kind: "liveNote"; liveNote: LiveNewNote }
  | { key: "waiting"; kind: "waiting" };

const COLLAPSED_HEIGHT = 22;
const DEFAULT_RESTING_HEIGHT = 76;
const HIT_PADDING = 8;
const UNDO_KEY = "undo";
const UNDO_HEIGHT = 38;

function anchorOf(entry: MarginEntry, tops: Record<string, number | null>) {
  if (entry.kind === "waiting") return 16;
  if (entry.kind === "liveNote") return entry.liveNote.live.top;
  return (
    tops[entry.key] ?? (entry.kind === "liveAnswer" ? entry.answer.top : 16)
  );
}

function keptToAnswerState(kept: KeptAnswer, top: number): LiveAnswerState {
  return {
    id: `kept:${kept.id}`,
    answerId: kept.answerId,
    mode: kept.mode,
    passage: kept.anchor ? { text: kept.anchor.text } : null,
    sentence: "",
    top,
    phase: "done",
    turns: [...kept.turns],
    error: null,
    errorCode: null,
    keepError: null,
    keptId: kept.id,
    keeping: false,
  };
}

export function MarginView({
  session,
  reading,
  ctrl,
}: {
  session: ReadingSession;
  reading: Reading;
  ctrl: ReadingController;
}) {
  const {
    surface,
    tops,
    undo,
    clearUndo,
    openRequest,
    startRequest,
    postToPage,
  } = ctrl;
  const [openKey, setOpenKey] = useState<string | null>(null);
  const [liveAnswers, renderLiveAnswers] = useState<LiveAnswerState[]>([]);
  const liveAnswersRef = useRef(liveAnswers);
  const setLiveAnswers = useCallback(
    (change: (current: LiveAnswerState[]) => LiveAnswerState[]) => {
      liveAnswersRef.current = change(liveAnswersRef.current);
      renderLiveAnswers(liveAnswersRef.current);
    },
    [],
  );
  const [liveNewNote, setLiveNewNote] = useState<LiveNewNote | null>(null);
  const [reopenedNoteState, setReopenedNoteState] = useState<{
    noteId: string;
    draft: string;
    error: string;
  } | null>(null);
  const [keepingMarginId, setKeepingMarginId] = useState<string | null>(null);
  const [placements, setPlacements] = useState<Record<string, Placement>>({});

  const rootRef = useRef<HTMLDivElement>(null);
  const itemNodes = useRef(new Map<string, HTMLElement>());
  const abortControllers = useRef(new Map<string, AbortController>());
  const streamEpochs = useRef(new Map<string, number>());
  const lastCardsJson = useRef("");
  const lastOpenSeq = useRef(0);
  const lastStartSeq = useRef(0);
  const openedByKeyboard = useRef<string | null>(null);
  const placementsRef = useRef(placements);
  placementsRef.current = placements;

  const setDirty = useCallback(
    (unsaved: boolean) => postToPage({ type: "writing", unsaved }),
    [postToPage],
  );

  const syncKeptAnswer = useCallback(
    async (answerIdKey: string) => {
      const target = liveAnswersRef.current.find((a) => a.id === answerIdKey);
      if (!target?.keptId || !target.answerId) return;
      setLiveAnswers((prev) =>
        prev.map((a) =>
          a.id === answerIdKey ? { ...a, keeping: true, keepError: null } : a,
        ),
      );
      try {
        const asked = target.turns[0]?.role === "user" && target.turns[0];
        const saved = await keepItem(session, {
          answerId: target.answerId,
          mode: target.mode,
          ...(target.passage ? { passage: target.passage } : {}),
          ...(asked ? { question: asked.content } : {}),
          turns: target.turns,
        });
        ctrl.addKeptToState(saved);
        setLiveAnswers((prev) =>
          prev.map((a) =>
            a.id === answerIdKey
              ? { ...a, keptId: saved.id, keeping: false, keepError: null }
              : a,
          ),
        );
      } catch (error) {
        if (ctrl.handleApiError(error, session.readUrl)) return;
        setLiveAnswers((prev) =>
          prev.map((a) =>
            a.id === answerIdKey
              ? {
                  ...a,
                  keeping: false,
                  keepError:
                    error instanceof Error
                      ? error.message
                      : "Could not update the kept answer.",
                }
              : a,
          ),
        );
      }
    },
    [ctrl, session, setLiveAnswers],
  );

  const runAnswerStream = useCallback(
    async (answerIdKey: string, questionText?: string, retry = false) => {
      const target = liveAnswersRef.current.find((a) => a.id === answerIdKey);
      if (!target) return;
      abortControllers.current.get(answerIdKey)?.abort();
      const controller = new AbortController();
      abortControllers.current.set(answerIdKey, controller);
      const epoch = (streamEpochs.current.get(answerIdKey) ?? 0) + 1;
      streamEpochs.current.set(answerIdKey, epoch);

      const { history, question, nextTurns } = prepareAskTurns(
        target.turns,
        questionText,
        retry,
      );

      setLiveAnswers((prev) =>
        prev.map((item) =>
          item.id === answerIdKey
            ? {
                ...item,
                phase: "streaming",
                turns: nextTurns,
                error: null,
                errorCode: null,
                keepError: null,
              }
            : item,
        ),
      );

      let accumulated = "";
      try {
        await streamAsk(
          session,
          {
            mode: target.mode,
            ...(target.passage ? { passage: target.passage } : {}),
            ...(target.sentence ? { sentence: target.sentence } : {}),
            ...(question ? { question } : {}),
            ...(history.length > 0 ? { history } : {}),
          },
          {
            signal: controller.signal,
            onChunk: (chunk) => {
              if (streamEpochs.current.get(answerIdKey) !== epoch) return;
              accumulated += chunk;
              setLiveAnswers((prev) =>
                prev.map((item) => {
                  if (item.id !== answerIdKey) return item;
                  const turns = [...item.turns];
                  if (turns.at(-1)?.role === "assistant") {
                    turns[turns.length - 1] = {
                      role: "assistant",
                      content: accumulated,
                    };
                  }
                  return { ...item, turns };
                }),
              );
            },
          },
        );
        if (streamEpochs.current.get(answerIdKey) !== epoch) return;
        const completedTurns = nextTurns.map((t, i) =>
          i === nextTurns.length - 1
            ? { role: "assistant" as const, content: accumulated }
            : t,
        );
        setLiveAnswers((prev) =>
          prev.map((item) =>
            item.id === answerIdKey
              ? { ...item, phase: "done", turns: completedTurns }
              : item,
          ),
        );
        ctrl.announce("Answer ready");
        if (target.mode === "define" && target.passage && accumulated.trim()) {
          void recordLookup(session, {
            passage: target.passage,
            sentence: target.sentence,
            sense: accumulated.trim(),
          });
        }
        const updated = liveAnswersRef.current.find(
          (a) => a.id === answerIdKey,
        );
        if (updated?.keptId && updated.answerId) {
          void syncKeptAnswer(answerIdKey);
        }
      } catch (error) {
        if (streamEpochs.current.get(answerIdKey) !== epoch) return;
        if (error instanceof DOMException && error.name === "AbortError") {
          setLiveAnswers((prev) =>
            prev.map((item) =>
              item.id === answerIdKey ? { ...item, phase: "done" } : item,
            ),
          );
          return;
        }
        if (ctrl.handleApiError(error, session.readUrl)) return;
        setLiveAnswers((prev) =>
          prev.map((item) =>
            item.id === answerIdKey
              ? {
                  ...item,
                  phase: "error",
                  error:
                    error instanceof Error
                      ? error.message
                      : "Could not finish that answer.",
                  errorCode:
                    error instanceof ReadingApiError
                      ? error.code
                      : "request_failed",
                }
              : item,
          ),
        );
      } finally {
        if (abortControllers.current.get(answerIdKey) === controller) {
          abortControllers.current.delete(answerIdKey);
        }
      }
    },
    [ctrl, session, syncKeptAnswer, setLiveAnswers],
  );

  useEffect(() => {
    const controllers = abortControllers.current;
    return () => {
      for (const c of controllers.values()) c.abort();
      controllers.clear();
    };
  }, []);

  const toggleKeepAnswer = useCallback(
    async (answerIdKey: string) => {
      const target = liveAnswersRef.current.find((a) => a.id === answerIdKey);
      if (!target || target.keeping) return;
      setLiveAnswers((prev) =>
        prev.map((a) =>
          a.id === answerIdKey ? { ...a, keeping: true, keepError: null } : a,
        ),
      );
      try {
        if (target.keptId) {
          await removeKept(session, target.keptId);
          ctrl.removeKeptFromState(target.keptId);
          setLiveAnswers((prev) =>
            prev.map((a) =>
              a.id === answerIdKey
                ? { ...a, keptId: null, keeping: false, keepError: null }
                : a,
            ),
          );
        } else {
          const effectiveAnswerId = target.answerId ?? crypto.randomUUID();
          const asked = target.turns[0]?.role === "user" && target.turns[0];
          const saved = await keepItem(session, {
            answerId: effectiveAnswerId,
            mode: target.mode,
            ...(target.passage ? { passage: target.passage } : {}),
            ...(asked ? { question: asked.content } : {}),
            turns: target.turns,
          });
          ctrl.addKeptToState(saved);
          setLiveAnswers((prev) =>
            prev.map((a) =>
              a.id === answerIdKey
                ? {
                    ...a,
                    answerId: saved.answerId ?? effectiveAnswerId,
                    keptId: saved.id,
                    keeping: false,
                    keepError: null,
                  }
                : a,
            ),
          );
        }
      } catch (error) {
        setLiveAnswers((prev) =>
          prev.map((a) =>
            a.id === answerIdKey
              ? {
                  ...a,
                  keeping: false,
                  keepError:
                    error instanceof Error
                      ? error.message
                      : "Could not update kept status.",
                }
              : a,
          ),
        );
        ctrl.handleApiError(error, session.readUrl);
      }
    },
    [ctrl, session, setLiveAnswers],
  );

  const cardTopFor = useCallback(
    (key: string, fallback = 16) => {
      const pTop = placementsRef.current[key]?.top;
      if (typeof pTop === "number") return pTop;
      const t = tops[key];
      if (typeof t === "number") return t;
      return fallback;
    },
    [tops],
  );

  const closeOpenCard = useCallback(
    (returnFocus = true) => {
      if (!openKey) return;
      const closingKey = openKey;
      setOpenKey(null);
      setReopenedNoteState(null);
      setDirty(false);
      postToPage({ type: "emphasise", id: null });
      if (returnFocus && openedByKeyboard.current === closingKey)
        window.setTimeout(() =>
          itemNodes.current
            .get(closingKey)
            ?.querySelector<HTMLElement>(".resting-hit")
            ?.focus({ preventScroll: true }),
        );
      else if (returnFocus) postToPage({ type: "returnFocus" });
      openedByKeyboard.current = null;

      if (closingKey.startsWith("live-note:")) {
        setLiveNewNote(null);
        return;
      }
      const closingLive = liveAnswersRef.current.find(
        (a) => a.id === closingKey,
      );
      if (closingLive) {
        abortControllers.current.get(closingLive.id)?.abort();
        setLiveAnswers((prev) => prev.filter((a) => a.id !== closingLive.id));
        if (!closingLive.keptId && closingLive.turns.length > 0) {
          const top = cardTopFor(closingLive.id, closingLive.top);
          const snapshot = {
            ...closingLive,
            phase:
              closingLive.phase === "streaming"
                ? ("done" as const)
                : closingLive.phase,
          };
          ctrl.showUndo(
            "Answer closed",
            () => {
              ctrl.clearUndo();
              setLiveAnswers((prev) => [
                ...prev.filter((a) => a.id !== snapshot.id),
                snapshot,
              ]);
              setOpenKey(snapshot.id);
            },
            top,
          );
        }
      }
    },
    [cardTopFor, ctrl, openKey, postToPage, setDirty, setLiveAnswers],
  );

  const openItemByKey = useCallback(
    (key: string) => {
      setReopenedNoteState(null);
      if (key.startsWith("margin:")) {
        ctrl.markMarginViewed(key.slice(7));
        postToPage({ type: "emphasise", id: key });
        setOpenKey(key);
        return;
      }
      if (key.startsWith("note:")) {
        postToPage({ type: "emphasise", id: key });
        setOpenKey(key);
        return;
      }
      if (key.startsWith("kept:")) {
        const kept = reading.kept.find((k) => k.id === key.slice(5));
        if (!kept) return;
        setLiveAnswers((prev) =>
          prev.some((a) => a.id === key || a.keptId === kept.id)
            ? prev
            : [...prev, keptToAnswerState(kept, tops[key] ?? 0)],
        );
        postToPage({ type: "emphasise", id: key });
        setOpenKey(key);
        return;
      }
      setOpenKey(key);
    },
    [ctrl, postToPage, reading.kept, tops, setLiveAnswers],
  );

  useEffect(() => {
    if (!openRequest || openRequest.seq === lastOpenSeq.current) return;
    lastOpenSeq.current = openRequest.seq;
    openItemByKey(openRequest.id);
  }, [openItemByKey, openRequest]);

  useEffect(() => {
    if (!startRequest || startRequest.seq === lastStartSeq.current) return;
    lastStartSeq.current = startRequest.seq;
    const { action, live } = startRequest;
    clearUndo();

    if (action === "note") {
      const place = passageDraftPlace(live.passage);
      const id = `live-note:${place}`;
      setLiveAnswers((prev) => prev.filter((a) => a.phase !== "asking"));
      void readOrCreateClientKey(session.articleId, place).then((clientKey) => {
        setLiveNewNote({ id, place, clientKey, live, savedNoteId: null });
        setOpenKey(id);
      });
      return;
    }

    const answerUid = crypto.randomUUID();
    const id = `live-answer:${answerUid}`;
    const created: LiveAnswerState = {
      id,
      answerId: answerUid,
      mode: action,
      passage: live.passage,
      sentence: live.sentence,
      top: live.top,
      phase: action === "ask" ? "asking" : "streaming",
      turns: [],
      error: null,
      errorCode: null,
      keepError: null,
      keptId: null,
      keeping: false,
    };

    setLiveNewNote(null);
    setLiveAnswers((prev) => [
      ...prev.filter((a) => a.phase !== "asking"),
      created,
    ]);
    setOpenKey(id);
    if (action !== "ask") void runAnswerStream(id);
  }, [
    clearUndo,
    runAnswerStream,
    session.articleId,
    startRequest,
    setLiveAnswers,
  ]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing || e.keyCode === 229) return;
      if (e.key === "Escape" && openKey) {
        e.preventDefault();
        closeOpenCard(true);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [closeOpenCard, openKey]);

  const repliesByMargin = useMemo(() => {
    const map = new Map<string, ReadingNote[]>();
    for (const n of reading.notes) {
      if (!n.marginNoteId) continue;
      const list = map.get(n.marginNoteId);
      if (list) list.push(n);
      else map.set(n.marginNoteId, [n]);
    }
    return map;
  }, [reading.notes]);

  const keptByMargin = useMemo(
    () =>
      new Set(
        reading.kept
          .map((k) => k.marginNoteId)
          .filter((id): id is string => Boolean(id)),
      ),
    [reading.kept],
  );

  const entries = useMemo<MarginEntry[]>(() => {
    const list: MarginEntry[] = [];
    if (reading.margin.status === "writing") {
      list.push({ key: "waiting", kind: "waiting" });
    }
    for (const note of reading.margin.notes) {
      const key = `margin:${note.id}`;
      if (typeof tops[key] !== "number") continue;
      list.push({
        key,
        kind: "margin",
        note,
        replies: repliesByMargin.get(note.id)?.length ?? 0,
        kept: keptByMargin.has(note.id),
      });
    }
    const hiddenNoteId = liveNewNote?.savedNoteId ?? null;
    for (const note of reading.notes) {
      if (!note.anchor || note.marginNoteId || note.id === hiddenNoteId)
        continue;
      const key = `note:${note.id}`;
      if (typeof tops[key] !== "number") continue;
      list.push({ key, kind: "note", note });
    }
    const liveEntryIds = new Set(liveAnswers.map((a) => a.id));
    const liveKeptIds = new Set(
      liveAnswers
        .map((a) => a.keptId)
        .filter((id): id is string => Boolean(id)),
    );
    for (const kept of reading.kept) {
      if (!kept.anchor || kept.marginNoteId) continue;
      const key = `kept:${kept.id}`;
      if (
        liveEntryIds.has(key) ||
        liveKeptIds.has(kept.id) ||
        typeof tops[key] !== "number"
      ) {
        continue;
      }
      list.push({ key, kind: "kept", kept });
    }
    for (const answer of liveAnswers) {
      list.push({ key: answer.id, kind: "liveAnswer", answer });
    }
    if (liveNewNote) {
      list.push({
        key: liveNewNote.id,
        kind: "liveNote",
        liveNote: liveNewNote,
      });
    }
    return list.sort((a, b) => anchorOf(a, tops) - anchorOf(b, tops));
  }, [
    keptByMargin,
    liveAnswers,
    liveNewNote,
    reading.kept,
    reading.margin.notes,
    reading.margin.status,
    reading.notes,
    repliesByMargin,
    tops,
  ]);

  const arrange = useCallback(() => {
    if (surface.layout === "gutter") {
      const layoutNotes: LayoutNote[] = [];
      for (const entry of entries) {
        const anchor = anchorOf(entry, tops);
        const el = itemNodes.current.get(entry.key);
        const isOpen = entry.key === openKey;
        const height = el
          ? Math.max(
              COLLAPSED_HEIGHT,
              Math.ceil(
                isOpen
                  ? el.offsetHeight
                  : (el.querySelector<HTMLElement>(".resting-body")
                      ?.scrollHeight ?? el.offsetHeight),
              ),
            )
          : DEFAULT_RESTING_HEIGHT;
        layoutNotes.push({
          id: entry.key,
          anchor: Math.max(8, anchor),
          height,
          collapsedHeight: entry.kind === "waiting" ? height : COLLAPSED_HEIGHT,
          hand:
            entry.kind === "note" || entry.kind === "liveNote"
              ? "pen"
              : "pencil",
          mergeable: entry.kind !== "waiting" && !isOpen,
        });
      }
      if (undo) {
        const height =
          rootRef.current?.querySelector<HTMLElement>(".undo-banner-margin")
            ?.offsetHeight ?? UNDO_HEIGHT;
        layoutNotes.push({
          id: UNDO_KEY,
          anchor: Math.max(8, undo.top ?? 16),
          height,
          collapsedHeight: height,
          mergeable: false,
        });
      }
      const nextMap: Record<string, Placement> = {};
      for (const p of layoutMargin(layoutNotes, {
        contentEnd: surface.contentBottom,
        openId: openKey ?? (undo ? UNDO_KEY : undefined),
      })) {
        nextMap[p.id] = p;
      }
      setPlacements((prev) =>
        JSON.stringify(prev) === JSON.stringify(nextMap) ? prev : nextMap,
      );
    }
  }, [entries, openKey, surface.contentBottom, surface.layout, tops, undo]);

  const report = useCallback(() => {
    window.setTimeout(() => {
      const container = rootRef.current;
      if (!container) return;
      const rects: Rect[] = [];
      for (const node of container.querySelectorAll<HTMLElement>(
        "[data-hit-rect]",
      )) {
        const r = node.getBoundingClientRect();
        const line = node.dataset.hitRect === "line";
        if (r.width <= 0 || (r.height <= 0 && !line)) continue;
        const item = node.closest<HTMLElement>(".margin-item");
        const settled = item ? Number.parseFloat(item.style.top) : Number.NaN;
        const top = Number.isNaN(settled)
          ? r.top
          : r.top - (item?.getBoundingClientRect().top ?? 0) + settled;
        const pad = line ? 1 : HIT_PADDING;
        rects.push({
          left: Math.max(0, Math.floor(r.left - pad)),
          top: Math.max(0, Math.floor(top - pad)),
          width: Math.ceil(r.width + pad * 2),
          height: Math.ceil(r.height + pad * 2),
        });
      }
      const openNode = openKey && itemNodes.current.get(openKey);
      const openTop = !openKey
        ? null
        : surface.layout === "popover"
          ? 0
          : openNode
            ? Number.parseFloat(openNode.style.top)
            : null;
      const json = JSON.stringify({ rects, openTop });
      if (json !== lastCardsJson.current) {
        lastCardsJson.current = json;
        postToPage({ type: "cards", rects, openTop });
      }
    });
  }, [openKey, postToPage, surface.layout]);

  useLayoutEffect(arrange, [arrange]);

  useLayoutEffect(() => {
    void entries;
    void placements;
    void undo;
    report();
  }, [entries, placements, report, undo]);

  useEffect(() => {
    void entries;
    void openKey;
    const container = rootRef.current;
    if (!container || typeof ResizeObserver === "undefined") return;
    let timer = 0;
    const observer = new ResizeObserver(() => {
      if (timer) return;
      timer = window.setTimeout(() => {
        timer = 0;
        arrange();
        report();
      });
    });
    observer.observe(container);
    for (const node of itemNodes.current.values()) observer.observe(node);
    return () => {
      window.clearTimeout(timer);
      observer.disconnect();
    };
  }, [arrange, entries, openKey, report]);

  const registerNode = (key: string) => (el: HTMLElement | null) => {
    if (el) itemNodes.current.set(key, el);
    else itemNodes.current.delete(key);
  };

  const handleSaveFailedAfterClose = useCallback(
    (info: {
      noteId: string | null;
      liveNew: LiveNewNote | null;
      draft: string;
      error: string;
    }) => {
      if (info.noteId) {
        setReopenedNoteState({
          noteId: info.noteId,
          draft: info.draft,
          error: info.error,
        });
        const key = `note:${info.noteId}`;
        postToPage({ type: "emphasise", id: key });
        setOpenKey(key);
      } else if (info.liveNew) {
        const reopened: LiveNewNote = {
          ...info.liveNew,
          initialDraft: info.draft,
          initialError: info.error,
        };
        setLiveNewNote(reopened);
        setOpenKey(reopened.id);
      }
    },
    [postToPage],
  );

  const renderOpenCard = (entry: MarginEntry) => {
    if (entry.kind === "margin") {
      const top = cardTopFor(entry.key);
      return (
        <MarginNoteCard
          articleId={session.articleId}
          readUrl={session.readUrl}
          note={entry.note}
          replies={repliesByMargin.get(entry.note.id) ?? []}
          kept={entry.kept}
          keeping={keepingMarginId === entry.note.id}
          onReply={async (text, clientKey) => {
            await ctrl.addReadingNote(text, clientKey, entry.note.id);
          }}
          onUpdateReply={ctrl.saveEditedNote}
          onDeleteReply={(reply) => ctrl.deleteNoteWithUndo(reply, top)}
          onToggleKeep={async () => {
            setKeepingMarginId(entry.note.id);
            try {
              await ctrl.toggleKeepMarginNote(entry.note);
            } finally {
              setKeepingMarginId(null);
            }
          }}
          onDismiss={() => {
            setOpenKey(null);
            postToPage({ type: "emphasise", id: null });
            void ctrl.dismissMarginNote(entry.note, top);
          }}
          onClose={() => closeOpenCard(true)}
          onJumpParagraph={ctrl.jumpParagraph}
          onDraftDirty={setDirty}
        />
      );
    }
    if (entry.kind === "note" || entry.kind === "liveNote") {
      const isExisting = entry.kind === "note";
      const reopened =
        isExisting && reopenedNoteState?.noteId === entry.note.id
          ? reopenedNoteState
          : null;
      const top = cardTopFor(
        entry.key,
        entry.kind === "liveNote" ? entry.liveNote.live.top : 16,
      );
      return (
        <ReaderNoteCard
          articleId={session.articleId}
          readUrl={session.readUrl}
          note={isExisting ? entry.note : null}
          liveNew={entry.kind === "liveNote" ? entry.liveNote : null}
          initialDraft={reopened?.draft}
          initialError={reopened?.error}
          onCreatePassageNote={ctrl.saveNewPassageNote}
          onCreatedNoteId={(newId) =>
            setLiveNewNote((cur) =>
              cur ? { ...cur, savedNoteId: newId } : cur,
            )
          }
          onUpdateNote={ctrl.saveEditedNote}
          onSaveFailedAfterClose={handleSaveFailedAfterClose}
          onDeleteNote={(n) => {
            setOpenKey(null);
            postToPage({ type: "emphasise", id: null });
            ctrl.deleteNoteWithUndo(n, top);
          }}
          onClose={() => closeOpenCard(true)}
          onDraftDirty={setDirty}
        />
      );
    }
    if (entry.kind === "liveAnswer") {
      return (
        <AnswerCard
          articleId={session.articleId}
          answer={entry.answer}
          settingsUrl={reading.answers.settingsUrl}
          onSendQuestion={(q) =>
            void runAnswerStream(entry.answer.id, q, false)
          }
          onStop={() => abortControllers.current.get(entry.answer.id)?.abort()}
          onRetry={() => void runAnswerStream(entry.answer.id, undefined, true)}
          onToggleKeep={() => void toggleKeepAnswer(entry.answer.id)}
          onRetrySyncKeep={() => void syncKeptAnswer(entry.answer.id)}
          onClose={() => closeOpenCard(true)}
          onJumpParagraph={ctrl.jumpParagraph}
          onDraftDirty={setDirty}
        />
      );
    }
    return null;
  };

  if (surface.layout === "popover") {
    const activeEntry = openKey
      ? (entries.find((e) => e.key === openKey) ?? null)
      : null;
    const maxHeight = Math.max(
      240,
      Math.round(surface.viewportHeight * 0.6) - 16,
    );
    return (
      <div ref={rootRef} className="popover-root">
        {activeEntry && (
          <div
            className="popover-shell"
            style={
              { "--popover-max-h": `${maxHeight}px` } as React.CSSProperties
            }
          >
            {renderOpenCard(activeEntry)}
          </div>
        )}
        <UndoBar undo={undo} hitRect />
      </div>
    );
  }

  return (
    <div
      ref={rootRef}
      className="margin-root"
      style={{ minHeight: `${surface.contentBottom}px` }}
    >
      {entries.map((entry) => {
        const placement = placements[entry.key];
        const isOpen = entry.key === openKey;
        if (!placement && !isOpen) return null;
        const top = placement?.top ?? 16;
        const elbow = placement?.elbow ?? 0;

        if (entry.kind === "waiting") {
          return (
            <div
              key={entry.key}
              ref={registerNode(entry.key)}
              className="margin-item margin-waiting"
              style={{ top }}
              role="status"
              data-hit-rect="true"
            >
              <PencilWave />
              <div className="waiting-row">
                <span>
                  {ctrl.pollTimedOut
                    ? "Margin notes are taking longer than expected."
                    : "Writing margin notes…"}
                </span>
                {ctrl.pollTimedOut && (
                  <button
                    type="button"
                    className="inline-error-action"
                    onClick={ctrl.retryPolling}
                  >
                    Try again
                  </button>
                )}
              </div>
            </div>
          );
        }

        const isPen = entry.kind === "note" || entry.kind === "liveNote";
        const kind =
          entry.kind === "margin" ? kindOf(entry.note.kind) : undefined;

        if (isOpen) {
          return (
            <div
              key={entry.key}
              ref={registerNode(entry.key)}
              className="margin-item margin-item-open"
              style={
                {
                  top,
                  "--elbow": `${elbow}px`,
                  "--kind-color": kind?.color ?? "var(--pencil)",
                } as React.CSSProperties
              }
              data-hand={isPen ? "pen" : "pencil"}
            >
              <span
                className="margin-connector margin-connector-open"
                data-bent={elbow > 1 ? "true" : "false"}
                data-hit-rect="line"
                aria-hidden="true"
              />
              {renderOpenCard(entry)}
            </div>
          );
        }

        let heading = "";
        let family = "";
        let preview = "";

        if (entry.kind === "margin") {
          const detail = kindLabel(entry.note.kind, {
            fallacyName: entry.note.fallacyName,
            hasReadUrl: Boolean(entry.note.source?.readUrl),
          });
          heading = detail.name;
          family = entry.replies
            ? `${detail.family} · ${entry.replies === 1 ? "1 reply" : `${entry.replies} replies`}`
            : detail.family;
          preview = plainNote(entry.note.content);
        } else if (entry.kind === "note") {
          heading = "your note";
          preview = entry.note.body.trim();
        } else if (entry.kind === "kept") {
          heading = `${answerModeLabel(entry.kept.mode)} · kept`;
          preview = plainNote(
            entry.kept.turns.find((t) => t.role === "assistant")?.content ??
              entry.kept.question ??
              "",
          );
        } else if (entry.kind === "liveAnswer") {
          heading = entry.answer.keptId
            ? `${answerModeLabel(entry.answer.mode)} · kept`
            : answerModeLabel(entry.answer.mode);
          preview = plainNote(
            entry.answer.turns.find((t) => t.role === "assistant")?.content ??
              "",
          );
        }

        return (
          <div
            key={entry.key}
            ref={registerNode(entry.key)}
            className="margin-item margin-item-resting"
            style={
              {
                top,
                "--elbow": `${elbow}px`,
                "--kind-color": kind?.color ?? "var(--pencil)",
              } as React.CSSProperties
            }
            data-hand={isPen ? "pen" : "pencil"}
            data-collapsed={placement?.collapsed ? "true" : "false"}
            data-hit-rect="true"
          >
            {(placement?.connector ?? true) && (
              <span
                className="margin-connector"
                data-bent={elbow > 1 ? "true" : "false"}
                data-hit-rect="line"
                aria-hidden="true"
              />
            )}
            <button
              type="button"
              className="resting-hit"
              onClick={(event) => {
                openedByKeyboard.current = event.detail ? null : entry.key;
                openItemByKey(entry.key);
              }}
              aria-label={`${heading}: ${preview.slice(0, 120)}`}
            >
              <span className="resting-body">
                <span className="resting-kind" data-family={kind?.family}>
                  {kind && <i className="kind-dot" aria-hidden="true" />}
                  <span className="resting-kind-name">{heading}</span>
                  {family && (
                    <span className="resting-family"> · {family}</span>
                  )}
                </span>
                <span
                  className={
                    isPen ? "resting-text resting-text-pen" : "resting-text"
                  }
                >
                  {preview}
                </span>
              </span>
              <span className="resting-line" aria-hidden="true">
                {kind && <i className="kind-dot" />}
                <span>{heading}</span>
              </span>
            </button>
          </div>
        );
      })}

      <UndoBar
        undo={undo}
        className="undo-banner undo-banner-margin"
        style={
          undo
            ? {
                top: `${placements[UNDO_KEY]?.top ?? Math.max(8, undo.top ?? 16)}px`,
              }
            : undefined
        }
        hitRect
      />
    </div>
  );
}
