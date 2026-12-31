import type {
  KeptAnswer,
  MarginNote,
  Reading,
  ReadingNote,
  Turn,
} from "@lyrid/capture/reading";
import {
  ArrowUpRight,
  PenLine,
  Plus,
  RotateCcw,
  Square,
  Trash2,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { PanelTab, ReadingSession } from "../bridge";
import {
  conversationFull,
  prepareAskTurns,
  ReadingApiError,
  streamAsk,
} from "./api";
import { readArticleConversation, writeArticleConversation } from "./drafts";
import {
  answerModeLabel,
  capitalize,
  formatWhen,
  IDEA_ROLES,
  kindLabel,
  kindOf,
  LINK_RELATIONS,
  plainNote,
  starterQuestions,
} from "./kinds";
import { MarkdownText } from "./markdown";
import { standaloneNotes } from "./sync";
import {
  autoSize,
  CloseBtn,
  Composer,
  CopyBtn,
  caretToEnd,
  ExtLink,
  Ic,
  InlineError,
  KeepBtn,
  PencilWave,
  Skeleton,
  UndoBar,
} from "./ui";
import { saveLabel, useAutosave } from "./use-autosave";
import { useDraft } from "./use-draft";
import {
  type AnswerInput,
  answerKey,
  extendsTurns,
  hasAnswer,
  keptFor,
  useKeeper,
} from "./use-keeper";
import type { ReadingController } from "./use-reading-session";

type NoteFilter = "all" | "mine" | "margin" | "kept";

interface UnifiedNoteItem {
  id: string;
  prefixedId: string | null;
  category: "mine" | "margin" | "kept";
  sortParagraph: number;
  sortOccurrence: number;
  sortTime: number;
  unplaced: boolean;
  paragraphIndex: number | null;
  quote: string | null;
  label: string;
  labelColor?: string;
  body: string;
  isPen: boolean;
  isKeptBadge?: boolean;
  rawNote?: ReadingNote;
  rawMargin?: MarginNote;
  rawKept?: KeptAnswer;
}

const PAGE_SIZE = 50;
const TABS: { id: PanelTab; label: string }[] = [
  { id: "summary", label: "Summary" },
  { id: "ask", label: "Ask" },
  { id: "notes", label: "Notes" },
];

function articleInput(
  answerId: string,
  turns: readonly Turn[],
  replaces: readonly string[],
): AnswerInput {
  return { answerId, mode: "article", turns, replaces };
}

function InlineNoteEditor({
  articleId,
  readUrl,
  note,
  onSave,
  onFailedAfterClose,
  onClose,
  onDirtyChange,
}: {
  articleId: string;
  readUrl: string;
  note: ReadingNote;
  onSave: (noteId: string, text: string) => Promise<void>;
  onFailedAfterClose: (noteId: string | null, message: string) => void;
  onClose: () => void;
  onDirtyChange: (dirty: boolean) => void;
}) {
  const areaRef = useRef<HTMLTextAreaElement>(null);
  const { value, state, error, change, flush, settle } = useAutosave({
    articleId,
    noteId: note.id,
    body: note.body,
    update: onSave,
    onFailedAfterClose,
    onDirty: onDirtyChange,
  });

  useEffect(() => {
    void value;
    if (areaRef.current) autoSize(areaRef.current, 220);
  }, [value]);

  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      const el = areaRef.current;
      el?.focus({ preventScroll: true });
      el?.setSelectionRange(el.value.length, el.value.length);
    });
    return () => cancelAnimationFrame(frame);
  }, []);

  if (note.formatted) {
    return (
      <div className="panel-inline-card">
        <p className="reader-hand-text">{note.body}</p>
        <div className="panel-inline-footer">
          <ExtLink
            href={`${readUrl}?note=${encodeURIComponent(note.id)}`}
            className="quiet-link"
          >
            <span>Edit in Lyrid</span>
            <Ic as={ArrowUpRight} size={12} />
          </ExtLink>
          <button type="button" className="text-btn" onClick={onClose}>
            Done
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="panel-inline-card">
      <textarea
        ref={areaRef}
        rows={3}
        value={value}
        onChange={(e) => change(e.target.value)}
        onBlur={settle}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing || e.keyCode === 229) return;
          if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
            e.preventDefault();
            flush();
          } else if (e.key === "Escape") {
            e.preventDefault();
            e.stopPropagation();
            e.nativeEvent.stopImmediatePropagation();
            settle();
            onClose();
          }
        }}
        aria-label="Edit note"
        className="note-editor-area"
      />
      {error && (
        <InlineError message={error} action="Try again" onAction={flush} />
      )}
      <div className="panel-inline-footer">
        <span className="save-status" aria-live="polite">
          {saveLabel(state)}
        </span>
        <button
          type="button"
          className="text-btn"
          onClick={() => {
            settle();
            onClose();
          }}
        >
          Done
        </button>
      </div>
    </div>
  );
}

export function PanelView({
  session,
  reading,
  ctrl,
}: {
  session: ReadingSession;
  reading: Reading;
  ctrl: ReadingController;
}) {
  const { activeTab, setActiveTab, tops, postToPage, keptRow } = ctrl;
  const tabRefs = useRef<Record<PanelTab, HTMLButtonElement | null>>({
    summary: null,
    ask: null,
    notes: null,
  });

  const keeper = useKeeper(session, ctrl);
  const { keep: keepAnswer } = keeper;
  const [workError, setWorkError] = useState<string | null>(null);
  const [askAnswerId, setAskAnswerId] = useState<string>(() =>
    crypto.randomUUID(),
  );
  const [askTurns, setAskTurns] = useState<Turn[]>([]);
  const [askLoaded, setAskLoaded] = useState(false);
  const [askStreaming, setAskStreaming] = useState(false);
  const [askCopyError, setAskCopyError] = useState(false);
  const [askError, setAskError] = useState<{
    message: string;
    code: string;
  } | null>(null);
  const {
    value: askDraft,
    update: updateAskDraft,
    clear: clearAskDraft,
  } = useDraft(session.articleId, "panel:ask");
  const askAbortRef = useRef<AbortController | null>(null);
  const askEpochRef = useRef(0);
  const askTurnsRef = useRef(askTurns);
  askTurnsRef.current = askTurns;
  const askKept = Boolean(keptFor(reading.kept, askAnswerId));
  const askKeeping = keeper.status(askAnswerId);
  const askUnsaved = askKeeping.unsaved;
  const askReplaced = useRef<readonly string[]>([]);
  const askAnswerIdRef = useRef(askAnswerId);
  askAnswerIdRef.current = askAnswerId;
  const askScrollRef = useRef<HTMLDivElement>(null);

  const [noteFilter, setNoteFilter] = useState<NoteFilter>("all");
  const [visibleLimit, setVisibleLimit] = useState(PAGE_SIZE);
  const [addingNote, setAddingNote] = useState(false);
  const newNote = useDraft(session.articleId, "panel:new-note");
  const newNoteRef = useRef<HTMLTextAreaElement>(null);

  const [editingNoteId, setEditingNoteId] = useState<string | null>(null);
  const [inlineEditDirty, setInlineEditDirty] = useState(false);
  const [openKeptId, setOpenKeptId] = useState<string | null>(null);
  const [keptCopyErrorId, setKeptCopyErrorId] = useState<string | null>(null);
  const [openOffPageId, setOpenOffPageId] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    setAskLoaded(false);
    void readArticleConversation(session.articleId)
      .then((saved) => {
        if (!active || !saved) return;
        const kept = keptRow(saved.answerId);
        const current =
          !kept || saved.unsaved || extendsTurns(saved.turns, kept.turns);
        setAskAnswerId(saved.answerId);
        setAskTurns([...(current ? saved.turns : kept.turns)]);
        askReplaced.current = saved.replaced;
        if (saved.unsaved)
          keepAnswer(articleInput(saved.answerId, saved.turns, saved.replaced));
      })
      .finally(() => {
        if (active) setAskLoaded(true);
      });
    return () => {
      active = false;
      askAbortRef.current?.abort();
    };
  }, [keepAnswer, keptRow, session.articleId]);

  useEffect(() => {
    if (!askLoaded || askStreaming) return;
    void writeArticleConversation(
      session.articleId,
      askTurns.length > 0
        ? {
            answerId: askAnswerId,
            turns: askTurns,
            replaced: askReplaced.current,
            unsaved: askUnsaved,
          }
        : null,
    );
  }, [
    askAnswerId,
    askLoaded,
    askStreaming,
    askTurns,
    askUnsaved,
    session.articleId,
  ]);

  useEffect(() => {
    postToPage({
      type: "writing",
      unsaved:
        askDraft.trim().length > 0 ||
        (addingNote && newNote.value.trim().length > 0) ||
        inlineEditDirty,
    });
  }, [addingNote, askDraft, inlineEditDirty, newNote.value, postToPage]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (
        e.defaultPrevented ||
        e.isComposing ||
        e.keyCode === 229 ||
        e.key !== "Escape"
      )
        return;
      e.preventDefault();
      if (addingNote) {
        setAddingNote(false);
        return;
      }
      if (editingNoteId) {
        setEditingNoteId(null);
        return;
      }
      if (openKeptId) {
        setOpenKeptId(null);
        return;
      }
      postToPage({ type: "close" });
      postToPage({ type: "returnFocus" });
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [addingNote, editingNoteId, openKeptId, postToPage]);

  useEffect(() => {
    if (addingNote) {
      requestAnimationFrame(() => {
        const el = newNoteRef.current;
        if (!el) return;
        el.focus({ preventScroll: true });
        caretToEnd(el);
      });
    }
  }, [addingNote]);

  const handleTabKeyDown = (e: React.KeyboardEvent, index: number) => {
    const nextIndex =
      e.key === "ArrowRight"
        ? (index + 1) % TABS.length
        : e.key === "ArrowLeft"
          ? (index - 1 + TABS.length) % TABS.length
          : e.key === "Home"
            ? 0
            : e.key === "End"
              ? TABS.length - 1
              : null;
    if (nextIndex === null) return;
    e.preventDefault();
    const target = TABS[nextIndex];
    if (!target) return;
    setActiveTab(target.id);
    tabRefs.current[target.id]?.focus();
  };

  const runArticleAsk = useCallback(
    async (questionText?: string, retry = false) => {
      askAbortRef.current?.abort();
      const controller = new AbortController();
      askAbortRef.current = controller;
      const epoch = ++askEpochRef.current;

      const before = askTurnsRef.current;
      const { history, question, nextTurns, dropped } = prepareAskTurns(
        before,
        questionText,
        retry,
      );
      if (!question) return;
      setAskTurns(nextTurns);
      setAskStreaming(true);
      setAskError(null);
      if (!hasAnswer(before)) {
        askAnswerIdRef.current = crypto.randomUUID();
        setAskAnswerId(askAnswerIdRef.current);
        askReplaced.current = [];
      }
      const answerId = askAnswerIdRef.current;
      const replaced = [...askReplaced.current, ...dropped].slice(-10);
      askReplaced.current = replaced;
      requestAnimationFrame(() => {
        const el = askScrollRef.current;
        if (el) el.scrollTop = el.scrollHeight;
      });

      let accumulated = "";
      const conversation = () =>
        nextTurns.map((turn, i) =>
          i === nextTurns.length - 1
            ? { role: "assistant" as const, content: accumulated }
            : turn,
        );
      const storeIfKept = () => {
        if (accumulated.trim())
          keeper.follow(articleInput(answerId, conversation(), replaced));
      };
      try {
        await streamAsk(
          session,
          {
            mode: "article",
            question,
            ...(history.length > 0 ? { history } : {}),
          },
          {
            signal: controller.signal,
            onChunk: (chunk) => {
              if (askEpochRef.current !== epoch) return;
              accumulated += chunk;
              setAskTurns((prev) => {
                const updated = [...prev];
                if (updated.at(-1)?.role === "assistant") {
                  updated[updated.length - 1] = {
                    role: "assistant",
                    content: accumulated,
                  };
                }
                return updated;
              });
            },
          },
        );
        if (askEpochRef.current !== epoch) return;
        setAskTurns(conversation());
        setAskStreaming(false);
        ctrl.announce("Answer ready");
        storeIfKept();
      } catch (error) {
        if (askEpochRef.current !== epoch) return;
        setAskStreaming(false);
        if (retry && !accumulated.trim()) setAskTurns(before);
        if (error instanceof DOMException && error.name === "AbortError") {
          storeIfKept();
          return;
        }
        if (ctrl.handleApiError(error, session.readUrl)) return;
        setAskError({
          message:
            error instanceof Error
              ? error.message
              : "Could not finish that answer.",
          code:
            error instanceof ReadingApiError ? error.code : "request_failed",
        });
      } finally {
        if (askAbortRef.current === controller) askAbortRef.current = null;
      }
    },
    [ctrl, keeper, session],
  );

  const keepArticleAsk = (keep: boolean) => {
    if (keep)
      keepAnswer(articleInput(askAnswerId, askTurns, askReplaced.current));
    else keeper.remove(askAnswerId);
  };

  const submitNewArticleNote = async () => {
    if (newNote.sending || !newNote.value.trim()) return;
    setAddingNote(!(await newNote.send(ctrl.addReadingNote, ctrl.showNotice)));
  };

  const starters = useMemo(
    () => starterQuestions(reading.summary),
    [reading.summary],
  );
  const ideaMap = useMemo(
    () => new Map(reading.summary.ideas.map((i) => [i.id, i])),
    [reading.summary.ideas],
  );
  const keptMarginIds = useMemo(
    () =>
      new Set(
        reading.kept
          .map((k) => k.marginNoteId)
          .filter((id): id is string => Boolean(id)),
      ),
    [reading.kept],
  );

  const allItems = useMemo<UnifiedNoteItem[]>(() => {
    const items: UnifiedNoteItem[] = [];
    for (const mn of reading.margin.notes) {
      const prefixedId = `margin:${mn.id}`;
      const kind = kindOf(mn.kind);
      const label = kindLabel(mn.kind, {
        fallacyName: mn.fallacyName,
        hasReadUrl: Boolean(mn.source?.readUrl),
      });
      items.push({
        id: prefixedId,
        prefixedId,
        category: "margin",
        sortParagraph: mn.anchor.paragraphIndex ?? Number.MAX_SAFE_INTEGER,
        sortOccurrence: mn.anchor.occurrence ?? 0,
        sortTime: 0,
        unplaced: tops[prefixedId] === null,
        paragraphIndex: mn.anchor.paragraphIndex,
        quote: mn.anchor.text,
        label: capitalize(label.name),
        labelColor: kind?.color,
        body: plainNote(mn.content),
        isPen: false,
        isKeptBadge: keptMarginIds.has(mn.id),
        rawMargin: mn,
      });
    }
    for (const note of standaloneNotes(reading)) {
      const prefixedId = note.anchor ? `note:${note.id}` : null;
      items.push({
        id: `note:${note.id}`,
        prefixedId,
        category: "mine",
        sortParagraph: note.anchor
          ? (note.anchor.paragraphIndex ?? Number.MAX_SAFE_INTEGER)
          : -1,
        sortOccurrence: note.anchor?.occurrence ?? 0,
        sortTime: note.createdAt,
        unplaced: prefixedId ? tops[prefixedId] === null : false,
        paragraphIndex: note.anchor?.paragraphIndex ?? null,
        quote: note.anchor?.text ?? null,
        label: note.marginNoteId
          ? "Your reply"
          : note.anchor
            ? "Your note"
            : "Note on this article",
        body: note.body,
        isPen: true,
        rawNote: note,
      });
    }
    for (const kept of reading.kept) {
      const prefixedId = kept.anchor ? `kept:${kept.id}` : null;
      items.push({
        id: `kept:${kept.id}`,
        prefixedId,
        category: "kept",
        sortParagraph: kept.anchor
          ? (kept.anchor.paragraphIndex ?? Number.MAX_SAFE_INTEGER)
          : -1,
        sortOccurrence: kept.anchor?.occurrence ?? 0,
        sortTime: kept.keptAt,
        unplaced: prefixedId ? tops[prefixedId] === null : false,
        paragraphIndex: kept.anchor?.paragraphIndex ?? null,
        quote: kept.anchor?.text ?? kept.question ?? null,
        label: `${answerModeLabel(kept.mode)} · kept`,
        body: plainNote(
          kept.turns.find((t) => t.role === "assistant")?.content ??
            kept.question ??
            "",
        ),
        isPen: false,
        rawKept: kept,
      });
    }
    items.sort(
      (a, b) =>
        a.sortParagraph - b.sortParagraph ||
        a.sortOccurrence - b.sortOccurrence ||
        b.sortTime - a.sortTime,
    );
    return items;
  }, [keptMarginIds, reading, tops]);

  const counts = useMemo(
    () => ({
      all: allItems.filter((i) => !i.rawKept?.marginNoteId).length,
      mine: allItems.filter((i) => i.category === "mine").length,
      margin: allItems.filter((i) => i.category === "margin").length,
      kept: allItems.filter((i) => i.category === "kept").length,
    }),
    [allItems],
  );

  const filteredItems = useMemo(
    () =>
      allItems.filter((item) =>
        noteFilter === "all"
          ? !item.rawKept?.marginNoteId
          : item.category === noteFilter,
      ),
    [allItems, noteFilter],
  );
  const onPageItems = useMemo(
    () => filteredItems.filter((i) => !i.unplaced),
    [filteredItems],
  );
  const offPageItems = useMemo(
    () => filteredItems.filter((i) => i.unplaced),
    [filteredItems],
  );
  const shownItems = onPageItems.slice(0, visibleLimit);
  const readUrl = reading.readUrl || session.readUrl;
  const settingsUrl = reading.answers.settingsUrl;
  const askTranscript = askTurns
    .filter((t) => t.role === "assistant")
    .map((t) => t.content.trim())
    .filter(Boolean)
    .join("\n\n");

  const triggerWork = (kind: "summary" | "margin") => {
    setWorkError(null);
    void ctrl
      .startWork(kind)
      .catch((err) =>
        setWorkError(
          err instanceof Error
            ? err.message
            : "Could not start that right now.",
        ),
      );
  };

  const renderNoteMeta = (item: UnifiedNoteItem, showPara: boolean) => (
    <span
      className="note-row-meta"
      style={
        item.labelColor
          ? ({ "--kind-color": item.labelColor } as React.CSSProperties)
          : undefined
      }
    >
      {item.labelColor ? (
        <i className="kind-dot" aria-hidden="true" />
      ) : item.isPen ? (
        <Ic as={PenLine} size={11} />
      ) : null}
      <span className="note-row-label">{item.label}</span>
      {item.isKeptBadge && <span className="note-row-sub">· kept</span>}
      {showPara && item.paragraphIndex !== null && (
        <span className="note-row-para">¶{item.paragraphIndex + 1}</span>
      )}
    </span>
  );

  const noServiceBlock = (description: string) => (
    <>
      <p className="empty-title">No reading service connected.</p>
      <p className="empty-desc">{description}</p>
      <ExtLink href={settingsUrl} className="primary-btn">
        Open Lyrid settings
      </ExtLink>
    </>
  );

  const handleRowActivate = (item: UnifiedNoteItem) => {
    if (item.rawNote && !item.rawNote.anchor) {
      setEditingNoteId((cur) =>
        cur === item.rawNote?.id ? null : item.rawNote!.id,
      );
      return;
    }
    if (item.rawKept && !item.rawKept.anchor) {
      setOpenKeptId((cur) =>
        cur === item.rawKept?.id ? null : item.rawKept!.id,
      );
      return;
    }
    if (item.prefixedId && !item.unplaced) {
      postToPage({ type: "reveal", id: item.prefixedId });
      ctrl.broadcast({ type: "open", id: item.prefixedId });
      return;
    }
    if (item.paragraphIndex !== null) {
      ctrl.jumpParagraph(item.paragraphIndex);
    }
  };

  return (
    <aside className="panel-shell" aria-label="Lyrid reading panel">
      <header className="panel-header">
        <div className="panel-brand-row">
          <span className="panel-wordmark">Lyrid</span>
          <h1
            className="panel-article-title"
            title={reading.title || session.title}
          >
            {reading.title || session.title}
          </h1>
        </div>
        <div className="panel-header-actions">
          <ExtLink
            href={readUrl}
            className="icon-btn"
            label="Open in Lyrid"
            title="Open in Lyrid"
          >
            <Ic as={ArrowUpRight} size={15} />
          </ExtLink>
          <CloseBtn
            size={16}
            label="Close panel"
            onClick={() => {
              postToPage({ type: "close" });
              postToPage({ type: "returnFocus" });
            }}
          />
        </div>
      </header>

      <div className="panel-tabs" role="tablist" aria-label="Reading views">
        {TABS.map((tab, index) => {
          const selected = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              ref={(el) => {
                tabRefs.current[tab.id] = el;
              }}
              id={`tab-${tab.id}`}
              type="button"
              role="tab"
              aria-selected={selected}
              tabIndex={selected ? 0 : -1}
              className="panel-tab"
              onClick={() => setActiveTab(tab.id)}
              onKeyDown={(e) => handleTabKeyDown(e, index)}
            >
              {tab.label}
              {tab.id === "notes" && counts.all > 0 && (
                <span className="tab-count">{counts.all}</span>
              )}
            </button>
          );
        })}
      </div>

      <div className="panel-content">
        <div
          role="tabpanel"
          aria-labelledby="tab-summary"
          hidden={activeTab !== "summary"}
          className="tab-panel"
        >
          <div className="tab-panel-inner">
            {reading.summary.status === "ready" && (
              <div className="summary-stack">
                {reading.summary.thesis && (
                  <section className="summary-block">
                    <h2 className="section-label">The one point</h2>
                    <p className="summary-thesis">{reading.summary.thesis}</p>
                  </section>
                )}
                {reading.summary.gist && (
                  <section className="summary-block">
                    <h2 className="section-label">In short</h2>
                    <p className="summary-gist">{reading.summary.gist}</p>
                  </section>
                )}
                {reading.summary.ideas.length > 0 && (
                  <section className="summary-block">
                    <h2 className="section-label">Ideas in order</h2>
                    <ol className="idea-list">
                      {reading.summary.ideas.map((idea) => {
                        const outgoing = reading.summary.links.filter(
                          (l) => l.from === idea.id,
                        );
                        const firstPara = idea.paragraphs[0];
                        return (
                          <li key={idea.id} className="idea-item">
                            <div className="idea-head">
                              <span className="idea-role" data-role={idea.role}>
                                {IDEA_ROLES[idea.role]}
                              </span>
                              <div className="idea-paras">
                                {idea.paragraphs.map((p) => (
                                  <button
                                    key={p}
                                    type="button"
                                    className="para-chip"
                                    onClick={() => ctrl.jumpParagraph(p - 1)}
                                    title={`Jump to paragraph ${p}`}
                                  >
                                    ¶{p}
                                  </button>
                                ))}
                              </div>
                            </div>
                            {firstPara !== undefined ? (
                              <button
                                type="button"
                                className="idea-title-btn"
                                onClick={() =>
                                  ctrl.jumpParagraph(firstPara - 1)
                                }
                              >
                                {idea.label}
                              </button>
                            ) : (
                              <p className="idea-title">{idea.label}</p>
                            )}
                            <p className="idea-detail">{idea.detail}</p>
                            {outgoing.length > 0 && (
                              <ul className="idea-links">
                                {outgoing.map((link, idx) => {
                                  const target = ideaMap.get(link.to);
                                  return target ? (
                                    <li key={idx} className="idea-link-row">
                                      <span className="idea-relation">
                                        {LINK_RELATIONS[link.relation]}
                                      </span>{" "}
                                      <span>{target.label}</span>
                                    </li>
                                  ) : null;
                                })}
                              </ul>
                            )}
                          </li>
                        );
                      })}
                    </ol>
                  </section>
                )}
                {reading.summary.ideas.length === 0 && (
                  <section className="summary-block summary-more">
                    <p className="empty-desc">
                      Get the ideas in order, each linked to its paragraphs.
                    </p>
                    {reading.answers.available ? (
                      <button
                        type="button"
                        className="primary-btn"
                        onClick={() => triggerWork("summary")}
                      >
                        List the ideas
                      </button>
                    ) : (
                      noServiceBlock("Connect a service in Lyrid to list them.")
                    )}
                    {workError && <InlineError message={workError} />}
                  </section>
                )}
                {reading.summary.flow && (
                  <section className="summary-block">
                    <h2 className="section-label">How it fits together</h2>
                    <p className="summary-flow">{reading.summary.flow}</p>
                  </section>
                )}
              </div>
            )}

            {reading.summary.status === "none" && (
              <div className="empty-state">
                {!reading.answers.available ? (
                  noServiceBlock(
                    "Connect a service in Lyrid to write summaries and ask questions on articles.",
                  )
                ) : (
                  <>
                    <p className="empty-title">No summary yet.</p>
                    <p className="empty-desc">
                      Get the one main point, a short summary, and an ordered
                      list of ideas that jump straight to each paragraph.
                    </p>
                    <button
                      type="button"
                      className="primary-btn"
                      onClick={() => triggerWork("summary")}
                    >
                      Write the summary
                    </button>
                    {workError && <InlineError message={workError} />}
                  </>
                )}
              </div>
            )}

            {reading.summary.status === "writing" && (
              <div className="writing-state" role="status">
                <PencilWave />
                <p className="writing-title">
                  {ctrl.pollTimedOut
                    ? "The summary is taking longer than expected."
                    : "Writing the summary…"}
                </p>
                {ctrl.pollTimedOut && (
                  <button
                    type="button"
                    className="quiet-btn"
                    onClick={ctrl.retryPolling}
                  >
                    Try again
                  </button>
                )}
              </div>
            )}

            {reading.summary.status === "failed" && (
              <div className="empty-state">
                <InlineError
                  message="Lyrid could not write a summary for this article."
                  action="Try again"
                  onAction={() => triggerWork("summary")}
                />
              </div>
            )}
          </div>
        </div>

        <div
          role="tabpanel"
          aria-labelledby="tab-ask"
          hidden={activeTab !== "ask"}
          className="tab-panel tab-panel-ask"
        >
          <div ref={askScrollRef} className="ask-scroll">
            {askTurns.length === 0 ? (
              <div className="empty-state">
                {!reading.answers.available ? (
                  noServiceBlock(
                    "Connect a service in Lyrid to ask questions about this article.",
                  )
                ) : (
                  <>
                    <p className="empty-title">Ask about this article.</p>
                    <p className="empty-desc">
                      Answers cite paragraphs you can jump to on the page.
                    </p>
                    {starters.length > 0 && (
                      <div className="starter-list">
                        <p className="section-label">Suggested questions</p>
                        {starters.map((prompt) => (
                          <button
                            key={prompt}
                            type="button"
                            className="starter-btn"
                            onClick={() => void runArticleAsk(prompt, false)}
                          >
                            {prompt}
                          </button>
                        ))}
                      </div>
                    )}
                  </>
                )}
              </div>
            ) : (
              <div className="ask-thread">
                {askTurns.map((turn, idx) => {
                  const isLast = idx === askTurns.length - 1;
                  if (turn.role === "user") {
                    return (
                      <p key={idx} className="ask-user-turn">
                        {turn.content}
                      </p>
                    );
                  }
                  if (!turn.content && askStreaming && isLast) {
                    return <Skeleton key={idx} />;
                  }
                  return (
                    <div key={idx} className="ask-assistant-turn">
                      <MarkdownText
                        text={turn.content}
                        lead={idx === 1}
                        streaming={askStreaming && isLast}
                        onJump={ctrl.jumpParagraph}
                      />
                    </div>
                  );
                })}

                {askError && (
                  <InlineError
                    message={
                      askError.code === "no_service"
                        ? "Connect a service in Lyrid to ask questions."
                        : askError.message
                    }
                    href={askError.code === "no_service" ? settingsUrl : null}
                    linkLabel="Open Lyrid settings"
                    action="Try again"
                    onAction={() => void runArticleAsk(undefined, true)}
                  />
                )}

                {!askStreaming && askKeeping.failure && (
                  <InlineError
                    message={askKeeping.failure.message}
                    action={
                      askKeeping.failure.changed ? undefined : "Try again"
                    }
                    onAction={() =>
                      keepArticleAsk(!askKeeping.failure?.removing)
                    }
                  />
                )}

                {askCopyError && (
                  <InlineError message="Could not copy answer." />
                )}

                <div className="ask-actions">
                  {askStreaming ? (
                    <button
                      type="button"
                      className="text-btn text-btn-flush"
                      onClick={() => askAbortRef.current?.abort()}
                    >
                      <Ic as={Square} size={12} />
                      Stop
                    </button>
                  ) : (
                    <>
                      <KeepBtn
                        kept={askKept}
                        disabled={askKeeping.busy || !askTranscript}
                        onClick={() => keepArticleAsk(!askKept)}
                        thing="answer"
                      />
                      <button
                        type="button"
                        className="icon-btn"
                        onClick={() => void runArticleAsk(undefined, true)}
                        aria-label="Try again"
                        title="Try again"
                      >
                        <Ic as={RotateCcw} size={14} />
                      </button>
                      <CopyBtn
                        text={askTranscript}
                        label="Copy answer"
                        onError={() => setAskCopyError(true)}
                      />
                      <button
                        type="button"
                        className="text-btn text-btn-muted"
                        disabled={askKeeping.busy}
                        onClick={() => {
                          setAskTurns([]);
                          setAskError(null);
                          setAskAnswerId(crypto.randomUUID());
                        }}
                      >
                        New question
                      </button>
                    </>
                  )}
                </div>
              </div>
            )}
          </div>

          <Composer
            className="panel-composer"
            value={askDraft}
            onChange={updateAskDraft}
            onSubmit={() => {
              const trimmed = askDraft.trim();
              if (!trimmed || askStreaming) return;
              clearAskDraft();
              void runArticleAsk(trimmed, false);
            }}
            disabled={
              !reading.answers.available ||
              askStreaming ||
              conversationFull(askTurns)
            }
            placeholder={
              conversationFull(askTurns)
                ? "This conversation is full. Start a new question."
                : askTurns.length > 0
                  ? "Ask a follow-up…"
                  : "Ask about this article…"
            }
            label="Ask about this article"
            sendLabel="Send question"
          />
        </div>

        <div
          role="tabpanel"
          aria-labelledby="tab-notes"
          hidden={activeTab !== "notes"}
          className="tab-panel"
        >
          <div className="tab-panel-inner">
            <div className="notes-top">
              {addingNote ? (
                <form
                  className="article-note-form"
                  onSubmit={(e) => {
                    e.preventDefault();
                    void submitNewArticleNote();
                  }}
                >
                  <textarea
                    ref={newNoteRef}
                    rows={3}
                    value={newNote.value}
                    readOnly={newNote.sending}
                    onChange={(e) => newNote.update(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.nativeEvent.isComposing || e.keyCode === 229)
                        return;
                      if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
                        e.preventDefault();
                        void submitNewArticleNote();
                      }
                    }}
                    placeholder="Write a note about this article…"
                    aria-label="Note about this article"
                    className="note-editor-area"
                  />
                  {newNote.error && <InlineError message={newNote.error} />}
                  <div className="article-note-form-actions">
                    <button
                      type="button"
                      className="text-btn"
                      onClick={() => setAddingNote(false)}
                    >
                      Cancel
                    </button>
                    <button
                      type="submit"
                      className="primary-btn primary-btn-sm"
                      disabled={!newNote.value.trim() || newNote.sending}
                    >
                      {newNote.sending ? "Saving…" : "Save note"}
                    </button>
                  </div>
                </form>
              ) : (
                <button
                  type="button"
                  className="add-note-btn"
                  onClick={() => setAddingNote(true)}
                >
                  <Ic as={Plus} size={14} />
                  <span>Add a note about this article</span>
                </button>
              )}

              <div
                className="filter-bar"
                role="group"
                aria-label="Filter notes"
              >
                {(
                  [
                    ["all", "All", counts.all],
                    ["mine", "Mine", counts.mine],
                    ["margin", "Margin", counts.margin],
                    ["kept", "Kept", counts.kept],
                  ] as const
                ).map(([id, label, count]) => (
                  <button
                    key={id}
                    type="button"
                    className="filter-pill"
                    aria-pressed={noteFilter === id}
                    onClick={() => {
                      setNoteFilter(id);
                      setVisibleLimit(PAGE_SIZE);
                    }}
                  >
                    <span>{label}</span>
                    <span className="filter-count">{count}</span>
                  </button>
                ))}
              </div>
            </div>

            {reading.margin.notes.length === 0 &&
              (noteFilter === "all" || noteFilter === "margin") && (
                <div className="margin-cta-box">
                  {reading.margin.status === "writing" ? (
                    <div className="writing-inline" role="status">
                      <PencilWave width={120} height={10} />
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
                  ) : reading.margin.status === "failed" ? (
                    <InlineError
                      message="Could not write margin notes for this article."
                      action="Try again"
                      onAction={() => triggerWork("margin")}
                    />
                  ) : !reading.answers.available ? (
                    <p className="margin-cta-text">
                      Connect a service in Lyrid to write margin notes.{" "}
                      <ExtLink href={settingsUrl}>Open Lyrid settings</ExtLink>
                    </p>
                  ) : (
                    <>
                      <p className="margin-cta-text">
                        Margin notes sit beside passages to flag tensions,
                        assumptions, strong points, and connections.
                      </p>
                      <button
                        type="button"
                        className="quiet-btn"
                        onClick={() => triggerWork("margin")}
                      >
                        Write margin notes
                      </button>
                      {workError && <InlineError message={workError} />}
                    </>
                  )}
                </div>
              )}

            {shownItems.length === 0 && offPageItems.length === 0 ? (
              <p className="notes-empty">
                {noteFilter === "mine"
                  ? "No notes from you yet. Highlight a line or add one above."
                  : noteFilter === "kept"
                    ? "No kept answers or margin notes yet."
                    : noteFilter === "margin"
                      ? "No margin notes on this article yet."
                      : "Nothing here yet."}
              </p>
            ) : (
              <>
                <ul className="notes-list">
                  {shownItems.map((item) => {
                    const isEditingNote =
                      Boolean(item.rawNote) &&
                      editingNoteId === item.rawNote?.id;
                    const isExpandedKept =
                      Boolean(item.rawKept) && openKeptId === item.rawKept?.id;
                    const keptStatus =
                      item.rawKept && keeper.status(answerKey(item.rawKept));
                    const keptTranscript = item.rawKept
                      ? item.rawKept.turns
                          .filter((t) => t.role === "assistant")
                          .map((t) => t.content.trim())
                          .filter(Boolean)
                          .join("\n\n")
                      : "";

                    return (
                      <li
                        key={item.id}
                        className={
                          item.isPen ? "note-row note-row-pen" : "note-row"
                        }
                      >
                        {isEditingNote && item.rawNote ? (
                          <div className="note-row-expanded">
                            {renderNoteMeta(item, true)}
                            <InlineNoteEditor
                              articleId={session.articleId}
                              readUrl={readUrl}
                              note={item.rawNote}
                              onSave={ctrl.saveEditedNote}
                              onFailedAfterClose={ctrl.reportUnsavedNote}
                              onClose={() => setEditingNoteId(null)}
                              onDirtyChange={setInlineEditDirty}
                            />
                          </div>
                        ) : (
                          <>
                            <button
                              type="button"
                              className="note-row-btn"
                              aria-expanded={
                                item.rawKept && !item.rawKept.anchor
                                  ? isExpandedKept
                                  : undefined
                              }
                              onClick={() => handleRowActivate(item)}
                            >
                              {renderNoteMeta(item, true)}
                              {item.quote && !isExpandedKept && (
                                <span className="note-row-quote">
                                  {item.quote}
                                </span>
                              )}
                              {!isExpandedKept && (
                                <span
                                  className={
                                    item.isPen
                                      ? "note-row-body note-row-body-pen"
                                      : "note-row-body"
                                  }
                                >
                                  {item.body}
                                </span>
                              )}
                            </button>

                            {isExpandedKept && item.rawKept && (
                              <div className="panel-kept-expanded">
                                {item.rawKept.question &&
                                  item.rawKept.turns[0]?.role !== "user" && (
                                    <p className="ask-user-turn">
                                      {item.rawKept.question}
                                    </p>
                                  )}
                                <div className="answer-turns">
                                  {item.rawKept.turns.map((turn, idx) =>
                                    turn.role === "user" ? (
                                      <p key={idx} className="answer-question">
                                        {turn.content}
                                      </p>
                                    ) : (
                                      <MarkdownText
                                        key={idx}
                                        text={turn.content}
                                        lead={idx === 0}
                                        onJump={ctrl.jumpParagraph}
                                      />
                                    ),
                                  )}
                                </div>
                                {keptStatus?.failure && (
                                  <InlineError
                                    message={keptStatus.failure.message}
                                  />
                                )}
                                {keptCopyErrorId === item.rawKept.id && (
                                  <InlineError message="Could not copy answer." />
                                )}
                                <div className="panel-kept-actions">
                                  <button
                                    type="button"
                                    className="text-btn text-btn-flush"
                                    disabled={keptStatus?.busy}
                                    onClick={() =>
                                      keeper.remove(answerKey(item.rawKept!))
                                    }
                                  >
                                    Remove
                                  </button>
                                  <CopyBtn
                                    text={keptTranscript}
                                    label="Copy kept answer"
                                    onError={() =>
                                      setKeptCopyErrorId(item.rawKept!.id)
                                    }
                                  />
                                </div>
                              </div>
                            )}
                          </>
                        )}

                        {item.rawNote && (
                          <div className="note-row-footer">
                            <span>{formatWhen(item.rawNote.createdAt)}</span>
                            <button
                              type="button"
                              className="icon-btn icon-btn-sm"
                              aria-label="Delete note"
                              title="Delete note"
                              onClick={() => {
                                if (editingNoteId === item.rawNote?.id) {
                                  setEditingNoteId(null);
                                }
                                if (item.rawNote) {
                                  ctrl.deleteNoteWithUndo(item.rawNote);
                                }
                              }}
                            >
                              <Ic as={Trash2} size={12} />
                            </button>
                          </div>
                        )}
                      </li>
                    );
                  })}
                </ul>

                {onPageItems.length > shownItems.length && (
                  <div className="load-more-row">
                    <span className="load-more-count">
                      Showing {shownItems.length} of {onPageItems.length}
                    </span>
                    <button
                      type="button"
                      className="quiet-btn"
                      onClick={() => setVisibleLimit((n) => n + PAGE_SIZE)}
                    >
                      Show 50 more
                    </button>
                  </div>
                )}

                {offPageItems.length > 0 && (
                  <section className="off-page-section">
                    <h2 className="section-label">Not on this page</h2>
                    <p className="off-page-desc">
                      These lines could not be matched on the current page.
                    </p>
                    <ul className="notes-list">
                      {offPageItems.map((item) => {
                        const expanded = openOffPageId === item.id;
                        const editingOffNote =
                          Boolean(item.rawNote) &&
                          editingNoteId === item.rawNote?.id;
                        return (
                          <li
                            key={item.id}
                            className="note-row note-row-offpage"
                          >
                            {editingOffNote && item.rawNote ? (
                              <div className="note-row-expanded">
                                {renderNoteMeta(item, false)}
                                {item.quote && (
                                  <blockquote className="card-quote">
                                    {item.quote}
                                  </blockquote>
                                )}
                                <InlineNoteEditor
                                  articleId={session.articleId}
                                  readUrl={readUrl}
                                  note={item.rawNote}
                                  onSave={ctrl.saveEditedNote}
                                  onFailedAfterClose={ctrl.reportUnsavedNote}
                                  onClose={() => setEditingNoteId(null)}
                                  onDirtyChange={setInlineEditDirty}
                                />
                              </div>
                            ) : (
                              <div className="note-row-static">
                                <button
                                  type="button"
                                  className="note-row-btn"
                                  aria-expanded={expanded}
                                  onClick={() => {
                                    if (item.rawNote) {
                                      setEditingNoteId(item.rawNote.id);
                                      return;
                                    }
                                    setOpenOffPageId((cur) =>
                                      cur === item.id ? null : item.id,
                                    );
                                  }}
                                >
                                  {renderNoteMeta(item, false)}
                                  {item.quote && (
                                    <span
                                      className={
                                        expanded
                                          ? "note-row-quote note-row-quote-full"
                                          : "note-row-quote"
                                      }
                                    >
                                      {item.quote}
                                    </span>
                                  )}
                                  {!expanded && (
                                    <span className="note-row-body">
                                      {item.body}
                                    </span>
                                  )}
                                </button>
                                {expanded && (
                                  <div className="panel-kept-expanded">
                                    {item.rawMargin && (
                                      <MarkdownText
                                        text={item.rawMargin.content}
                                        onJump={ctrl.jumpParagraph}
                                      />
                                    )}
                                    {item.rawKept && (
                                      <div className="answer-turns">
                                        {item.rawKept.turns.map((turn, idx) =>
                                          turn.role === "user" ? (
                                            <p
                                              key={idx}
                                              className="answer-question"
                                            >
                                              {turn.content}
                                            </p>
                                          ) : (
                                            <MarkdownText
                                              key={idx}
                                              text={turn.content}
                                              onJump={ctrl.jumpParagraph}
                                            />
                                          ),
                                        )}
                                      </div>
                                    )}
                                  </div>
                                )}
                                <ExtLink
                                  href={readUrl}
                                  className="quiet-link off-page-link"
                                >
                                  <span>Read in Lyrid</span>
                                  <Ic as={ArrowUpRight} size={12} />
                                </ExtLink>
                              </div>
                            )}
                          </li>
                        );
                      })}
                    </ul>
                  </section>
                )}
              </>
            )}
          </div>
        </div>
      </div>

      <UndoBar undo={ctrl.notice} className="undo-banner undo-banner-panel" />
      <UndoBar undo={ctrl.undo} className="undo-banner undo-banner-panel" />
    </aside>
  );
}
