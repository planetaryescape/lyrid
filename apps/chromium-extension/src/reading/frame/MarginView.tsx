import type { KeptAnswer, MarginNote, Reading, ReadingNote } from "@lyrid/capture/reading";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { LivePassage, ReadingSession, Rect } from "../bridge";
import { AnswerCard, type LiveAnswerState } from "./AnswerCard";
import {
  keepItem,
  prepareAskTurns,
  ReadingApiError,
  recordLookup,
  removeKept,
  streamAsk,
} from "./api";
import { answerModeLabel, kindLabel, kindOf, plainNote } from "./kinds";
import { type LayoutNote, layoutMargin, type Placement } from "./margin-layout";
import { MarginNoteCard } from "./MarginNoteCard";
import { ReaderNoteCard } from "./ReaderNoteCard";
import { PencilWave, UndoBar } from "./ui";
import type { ReadingController } from "./use-reading-session";

interface LiveNewNote {
  id: string;
  clientKey: string;
  live: LivePassage;
}

type MarginEntry =
  | { key: string; kind: "margin"; note: MarginNote; replies: number; kept: boolean }
  | { key: string; kind: "note"; note: ReadingNote }
  | { key: string; kind: "kept"; kept: KeptAnswer }
  | { key: string; kind: "liveAnswer"; answer: LiveAnswerState }
  | { key: string; kind: "liveNote"; liveNote: LiveNewNote }
  | { key: "waiting"; kind: "waiting" };

const COLLAPSED_HEIGHT = 22;
const DEFAULT_RESTING_HEIGHT = 76;
const HIT_PADDING = 8;

function keptToAnswerState(kept: KeptAnswer, top: number): LiveAnswerState {
  return {
    id: `kept:${kept.id}`,
    answerId: kept.answerId ?? kept.id,
    mode: kept.mode,
    passage: kept.anchor ? { text: kept.anchor.text } : null,
    sentence: "",
    top,
    phase: "done",
    turns: [...kept.turns],
    error: null,
    errorCode: null,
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
  const { surface, tops, undo, openRequest, startRequest, postToPage } = ctrl;
  const [openKey, setOpenKey] = useState<string | null>(null);
  const [liveAnswers, setLiveAnswers] = useState<LiveAnswerState[]>([]);
  const [liveNewNote, setLiveNewNote] = useState<LiveNewNote | null>(null);
  const [keepingMarginId, setKeepingMarginId] = useState<string | null>(null);
  const [placements, setPlacements] = useState<Record<string, Placement>>({});

  const rootRef = useRef<HTMLDivElement>(null);
  const itemNodes = useRef(new Map<string, HTMLElement>());
  const abortControllers = useRef(new Map<string, AbortController>());
  const streamEpochs = useRef(new Map<string, number>());
  const lastCardsJson = useRef("");
  const lastOpenSeq = useRef(0);
  const lastStartSeq = useRef(0);
  const liveAnswersRef = useRef(liveAnswers);
  liveAnswersRef.current = liveAnswers;

  const setDirty = useCallback(
    (unsaved: boolean) => postToPage({ type: "writing", unsaved }),
    [postToPage],
  );

  const runAnswerStream = useCallback(
    async (answerId: string, questionText?: string, retry = false) => {
      const target = liveAnswersRef.current.find((a) => a.id === answerId);
      if (!target) return;
      abortControllers.current.get(answerId)?.abort();
      const controller = new AbortController();
      abortControllers.current.set(answerId, controller);
      const epoch = (streamEpochs.current.get(answerId) ?? 0) + 1;
      streamEpochs.current.set(answerId, epoch);

      const { history, question, nextTurns } = prepareAskTurns(
        target.turns,
        questionText,
        retry,
      );

      setLiveAnswers((prev) =>
        prev.map((item) =>
          item.id === answerId
            ? { ...item, phase: "streaming", turns: nextTurns, error: null, errorCode: null }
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
              if (streamEpochs.current.get(answerId) !== epoch) return;
              accumulated += chunk;
              setLiveAnswers((prev) =>
                prev.map((item) => {
                  if (item.id !== answerId) return item;
                  const turns = [...item.turns];
                  if (turns.at(-1)?.role === "assistant") {
                    turns[turns.length - 1] = { role: "assistant", content: accumulated };
                  }
                  return { ...item, turns };
                }),
              );
            },
          },
        );
        if (streamEpochs.current.get(answerId) !== epoch) return;
        setLiveAnswers((prev) =>
          prev.map((item) => (item.id === answerId ? { ...item, phase: "done" } : item)),
        );
        ctrl.announce("Answer ready");
        if (target.mode === "define" && target.passage && accumulated.trim()) {
          void recordLookup(session, {
            passage: target.passage,
            sentence: target.sentence,
            sense: accumulated.trim(),
          });
        }
      } catch (error) {
        if (streamEpochs.current.get(answerId) !== epoch) return;
        if (error instanceof DOMException && error.name === "AbortError") {
          setLiveAnswers((prev) =>
            prev.map((item) => (item.id === answerId ? { ...item, phase: "done" } : item)),
          );
          return;
        }
        if (ctrl.handleApiError(error, session.readUrl)) return;
        setLiveAnswers((prev) =>
          prev.map((item) =>
            item.id === answerId
              ? {
                  ...item,
                  phase: "error",
                  error:
                    error instanceof Error
                      ? error.message
                      : "Could not finish that answer.",
                  errorCode:
                    error instanceof ReadingApiError ? error.code : "request_failed",
                }
              : item,
          ),
        );
      } finally {
        if (abortControllers.current.get(answerId) === controller) {
          abortControllers.current.delete(answerId);
        }
      }
    },
    [ctrl, session],
  );

  useEffect(() => {
    const controllers = abortControllers.current;
    return () => {
      for (const c of controllers.values()) c.abort();
      controllers.clear();
    };
  }, []);

  const toggleKeepAnswer = useCallback(
    async (answerId: string) => {
      const target = liveAnswersRef.current.find((a) => a.id === answerId);
      if (!target || target.keeping) return;
      setLiveAnswers((prev) =>
        prev.map((a) => (a.id === answerId ? { ...a, keeping: true } : a)),
      );
      try {
        if (target.keptId) {
          await removeKept(session, target.keptId);
          ctrl.removeKeptFromState(target.keptId);
          setLiveAnswers((prev) =>
            prev.map((a) =>
              a.id === answerId ? { ...a, keptId: null, keeping: false } : a,
            ),
          );
        } else {
          const firstUser = target.turns.find((t) => t.role === "user");
          const saved = await keepItem(session, {
            answerId: target.answerId,
            mode: target.mode,
            ...(target.passage ? { passage: target.passage } : {}),
            ...(firstUser ? { question: firstUser.content } : {}),
            turns: target.turns,
          });
          ctrl.addKeptToState(saved);
          setLiveAnswers((prev) =>
            prev.map((a) =>
              a.id === answerId ? { ...a, keptId: saved.id, keeping: false } : a,
            ),
          );
        }
      } catch (error) {
        setLiveAnswers((prev) =>
          prev.map((a) => (a.id === answerId ? { ...a, keeping: false } : a)),
        );
        ctrl.handleApiError(error, session.readUrl);
      }
    },
    [ctrl, session],
  );

  const closeOpenCard = useCallback(
    (returnFocus = true) => {
      if (!openKey) return;
      const closingKey = openKey;
      setOpenKey(null);
      setDirty(false);
      postToPage({ type: "emphasise", id: null });
      if (returnFocus) postToPage({ type: "returnFocus" });

      if (closingKey.startsWith("live-note:")) {
        setLiveNewNote(null);
        return;
      }
      const closingLive = liveAnswersRef.current.find((a) => a.id === closingKey);
      if (closingLive && !closingLive.keptId) {
        abortControllers.current.get(closingLive.id)?.abort();
        setLiveAnswers((prev) => prev.filter((a) => a.id !== closingLive.id));
        if (closingLive.turns.length > 0) {
          const snapshot = {
            ...closingLive,
            phase:
              closingLive.phase === "streaming" ? ("done" as const) : closingLive.phase,
          };
          ctrl.showUndo("Answer closed", () => {
            ctrl.clearUndo();
            setLiveAnswers((prev) => [
              ...prev.filter((a) => a.id !== snapshot.id),
              snapshot,
            ]);
            setOpenKey(snapshot.id);
          });
        }
      }
    },
    [ctrl, openKey, postToPage, setDirty],
  );

  const openItemByKey = useCallback(
    (key: string) => {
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
          prev.some((a) => a.id === key)
            ? prev
            : [...prev, keptToAnswerState(kept, tops[key] ?? 0)],
        );
        postToPage({ type: "emphasise", id: key });
        setOpenKey(key);
        return;
      }
      setOpenKey(key);
    },
    [ctrl, postToPage, reading.kept, tops],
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

    if (action === "note") {
      const id = `live-note:${Date.now()}`;
      setLiveAnswers((prev) => prev.filter((a) => a.phase !== "asking"));
      setLiveNewNote({ id, clientKey: `lyrid:ext:${crypto.randomUUID()}`, live });
      setOpenKey(id);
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
      turns: action === "ask" ? [] : [{ role: "assistant", content: "" }],
      error: null,
      errorCode: null,
      keptId: null,
      keeping: false,
    };

    setLiveNewNote(null);
    setLiveAnswers((prev) => {
      const next = [...prev.filter((a) => a.phase !== "asking"), created];
      liveAnswersRef.current = next;
      return next;
    });
    setOpenKey(id);
    if (action !== "ask") void runAnswerStream(id);
  }, [runAnswerStream, startRequest]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing || e.keyCode === 229) return;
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
    for (const note of reading.notes) {
      if (!note.anchor || note.marginNoteId) continue;
      const key = `note:${note.id}`;
      if (typeof tops[key] !== "number") continue;
      list.push({ key, kind: "note", note });
    }
    const openKeptIds = new Set(liveAnswers.map((a) => a.id));
    for (const kept of reading.kept) {
      if (!kept.anchor || kept.marginNoteId) continue;
      const key = `kept:${kept.id}`;
      if (openKeptIds.has(key) || typeof tops[key] !== "number") continue;
      list.push({ key, kind: "kept", kept });
    }
    for (const answer of liveAnswers) {
      list.push({ key: answer.id, kind: "liveAnswer", answer });
    }
    if (liveNewNote) {
      list.push({ key: liveNewNote.id, kind: "liveNote", liveNote: liveNewNote });
    }
    return list;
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

  const computeAndReport = useCallback(() => {
    if (surface.layout === "gutter") {
      const layoutNotes: LayoutNote[] = [];
      for (const entry of entries) {
        const anchor =
          entry.kind === "waiting"
            ? 16
            : entry.kind === "liveAnswer"
              ? (typeof tops[entry.key] === "number"
                  ? (tops[entry.key] as number)
                  : entry.answer.top)
              : entry.kind === "liveNote"
                ? entry.liveNote.live.top
                : typeof tops[entry.key] === "number"
                  ? (tops[entry.key] as number)
                  : null;
        if (anchor === null) continue;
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
          hand: entry.kind === "note" || entry.kind === "liveNote" ? "pen" : "pencil",
          mergeable: entry.kind !== "waiting" && !isOpen,
        });
      }
      const nextMap: Record<string, Placement> = {};
      for (const p of layoutMargin(layoutNotes, {
        contentEnd: surface.contentBottom,
        openId: openKey ?? undefined,
      })) {
        nextMap[p.id] = p;
      }
      setPlacements((prev) =>
        JSON.stringify(prev) === JSON.stringify(nextMap) ? prev : nextMap,
      );
    }

    requestAnimationFrame(() => {
      const container = rootRef.current;
      if (!container) return;
      const rects: Rect[] = [];
      for (const node of container.querySelectorAll<HTMLElement>(
        '[data-hit-rect="true"]',
      )) {
        const r = node.getBoundingClientRect();
        if (r.width <= 0 || r.height <= 0) continue;
        rects.push({
          left: Math.max(0, Math.floor(r.left - HIT_PADDING)),
          top: Math.max(0, Math.floor(r.top - HIT_PADDING)),
          width: Math.ceil(r.width + HIT_PADDING * 2),
          height: Math.ceil(r.height + HIT_PADDING * 2),
        });
      }
      const openTop = !openKey
        ? null
        : surface.layout === "popover"
          ? 0
          : itemNodes.current.get(openKey)
            ? Math.max(
                0,
                Math.floor(
                  itemNodes.current.get(openKey)!.getBoundingClientRect().top,
                ),
              )
            : null;
      const json = JSON.stringify({ rects, openTop });
      if (json !== lastCardsJson.current) {
        lastCardsJson.current = json;
        postToPage({ type: "cards", rects, openTop });
      }
    });
  }, [entries, openKey, postToPage, surface.contentBottom, surface.layout, tops]);

  useLayoutEffect(() => {
    computeAndReport();
  }, [computeAndReport, undo]);

  useEffect(() => {
    const container = rootRef.current;
    if (!container || typeof ResizeObserver === "undefined") return;
    let raf = 0;
    const observer = new ResizeObserver(() => {
      if (raf) return;
      raf = requestAnimationFrame(() => {
        raf = 0;
        computeAndReport();
      });
    });
    observer.observe(container);
    for (const node of itemNodes.current.values()) observer.observe(node);
    return () => {
      if (raf) cancelAnimationFrame(raf);
      observer.disconnect();
    };
  }, [computeAndReport, entries, openKey]);

  const registerNode = (key: string) => (el: HTMLElement | null) => {
    if (el) itemNodes.current.set(key, el);
    else itemNodes.current.delete(key);
  };

  const renderOpenCard = (entry: MarginEntry) => {
    if (entry.kind === "margin") {
      return (
        <MarginNoteCard
          articleId={session.articleId}
          note={entry.note}
          replies={repliesByMargin.get(entry.note.id) ?? []}
          kept={entry.kept}
          keeping={keepingMarginId === entry.note.id}
          onReply={(text) => ctrl.addReadingNote(text, entry.note.id)}
          onDeleteReply={ctrl.deleteNoteWithUndo}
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
            void ctrl.dismissMarginNote(entry.note);
          }}
          onClose={() => closeOpenCard(true)}
          onJumpParagraph={ctrl.jumpParagraph}
          onDraftDirty={setDirty}
        />
      );
    }
    if (entry.kind === "note" || entry.kind === "liveNote") {
      return (
        <ReaderNoteCard
          articleId={session.articleId}
          readUrl={session.readUrl}
          note={entry.kind === "note" ? entry.note : null}
          liveNew={entry.kind === "liveNote" ? entry.liveNote : null}
          onCreatePassageNote={ctrl.saveNewPassageNote}
          onUpdateNote={ctrl.saveEditedNote}
          onDeleteNote={(n) => {
            setOpenKey(null);
            postToPage({ type: "emphasise", id: null });
            ctrl.deleteNoteWithUndo(n);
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
          onSendQuestion={(q) => void runAnswerStream(entry.answer.id, q, false)}
          onStop={() => abortControllers.current.get(entry.answer.id)?.abort()}
          onRetry={() => void runAnswerStream(entry.answer.id, undefined, true)}
          onToggleKeep={() => void toggleKeepAnswer(entry.answer.id)}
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
      ? entries.find((e) => e.key === openKey) ?? null
      : null;
    const maxHeight = Math.max(240, Math.round(surface.viewportHeight * 0.6) - 16);
    return (
      <div ref={rootRef} className="popover-root">
        {activeEntry && (
          <div
            className="popover-shell"
            style={{ "--popover-max-h": `${maxHeight}px` } as React.CSSProperties}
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
      style={{
        minHeight: `${Math.max(surface.contentBottom, surface.viewportHeight)}px`,
      }}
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
        const kind = entry.kind === "margin" ? kindOf(entry.note.kind) : undefined;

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
            entry.answer.turns.find((t) => t.role === "assistant")?.content ?? "",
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
                aria-hidden="true"
              />
            )}
            <button
              type="button"
              className="resting-hit"
              onClick={() => openItemByKey(entry.key)}
              aria-label={`${heading}: ${preview.slice(0, 120)}`}
            >
              <span className="resting-body">
                <span className="resting-kind" data-family={kind?.family}>
                  {kind && <i className="kind-dot" aria-hidden="true" />}
                  <span className="resting-kind-name">{heading}</span>
                  {family && <span className="resting-family"> · {family}</span>}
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

      <UndoBar undo={undo} className="undo-banner undo-banner-fixed" hitRect />
    </div>
  );
}
