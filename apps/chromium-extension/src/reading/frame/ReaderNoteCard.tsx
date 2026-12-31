import type { ReadingNote } from "@lyrid/capture/reading";
import { ArrowUpRight, PenLine, Trash2 } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import type { LivePassage } from "../bridge";
import {
  clearDraft,
  passageDraftPlace,
  readDraft,
  resetClientKey,
  writeDraft,
} from "./drafts";
import { autoSize, CloseBtn, CopyBtn, ExtLink, Ic, InlineError } from "./ui";

export interface LiveNewNote {
  id: string;
  place: string;
  clientKey: string;
  live: LivePassage;
  savedNoteId: string | null;
  initialDraft?: string;
  initialError?: string | null;
}

export function ReaderNoteCard({
  articleId,
  readUrl,
  note,
  liveNew,
  initialError,
  initialDraft,
  onCreatePassageNote,
  onCreatedNoteId,
  onUpdateNote,
  onSaveFailedAfterClose,
  onDeleteNote,
  onClose,
  onDraftDirty,
}: {
  articleId: string;
  readUrl: string;
  note: ReadingNote | null;
  liveNew: LiveNewNote | null;
  initialError?: string | null;
  initialDraft?: string;
  onCreatePassageNote: (
    text: string,
    clientKey: string,
    live: LivePassage,
  ) => Promise<string>;
  onCreatedNoteId?: (noteId: string) => void;
  onUpdateNote: (noteId: string, text: string) => Promise<void>;
  onSaveFailedAfterClose?: (info: {
    noteId: string | null;
    liveNew: LiveNewNote | null;
    draft: string;
    error: string;
  }) => void;
  onDeleteNote: (note: ReadingNote) => void;
  onClose: () => void;
  onDraftDirty?: (dirty: boolean) => void;
}) {
  const [createdId, setCreatedId] = useState<string | null>(
    note?.id ?? liveNew?.savedNoteId ?? null,
  );
  const effectiveId = note?.id ?? createdId;
  const place = effectiveId
    ? `note:edit:${effectiveId}`
    : (liveNew?.place ??
      (liveNew ? passageDraftPlace(liveNew.live.passage) : "note:new:draft"));

  const [value, setValue] = useState(
    initialDraft ?? liveNew?.initialDraft ?? note?.body ?? "",
  );
  const [savedBody, setSavedBody] = useState(note?.body ?? "");
  const [saveState, setSaveState] = useState<
    "idle" | "saving" | "saved" | "error"
  >(initialError || liveNew?.initialError ? "error" : "idle");
  const [errorMessage, setErrorMessage] = useState<string | null>(
    initialError ?? liveNew?.initialError ?? null,
  );
  const [copyError, setCopyError] = useState(false);

  const valueRef = useRef(value);
  valueRef.current = value;
  const savedRef = useRef(savedBody);
  savedRef.current = savedBody;
  const createdIdRef = useRef<string | null>(effectiveId);
  createdIdRef.current = effectiveId;
  const mountedRef = useRef(true);
  const deletedRef = useRef(false);

  const timerRef = useRef<number | null>(null);
  const chainRef = useRef<Promise<void>>(Promise.resolve());
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const cardRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (initialDraft !== undefined || liveNew?.initialDraft !== undefined)
      return;
    let active = true;
    void readDraft(articleId, place).then((draft) => {
      if (active && draft && draft !== (note?.body ?? "")) {
        setValue(draft);
        requestAnimationFrame(() => {
          if (textareaRef.current) autoSize(textareaRef.current, 220);
        });
      }
    });
    return () => {
      active = false;
    };
  }, [articleId, initialDraft, liveNew?.initialDraft, note?.body, place]);

  useEffect(() => {
    onDraftDirty?.(value.trim() !== savedBody.trim());
  }, [value, savedBody, onDraftDirty]);

  useEffect(() => {
    void note?.id;
    void liveNew?.id;
    const frame = requestAnimationFrame(() => {
      if (note?.formatted) {
        cardRef.current?.focus({ preventScroll: true });
      } else {
        const el = textareaRef.current;
        if (el) {
          el.focus({ preventScroll: true });
          el.setSelectionRange(el.value.length, el.value.length);
          autoSize(el, 220);
        }
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [note?.id, note?.formatted, liveNew?.id]);

  const flushSave = useCallback(() => {
    if (deletedRef.current) return;
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    const text = valueRef.current.trim();
    if (!text || text === savedRef.current.trim()) return;
    if (mountedRef.current) {
      setSaveState("saving");
      setErrorMessage(null);
    }
    chainRef.current = chainRef.current.then(async () => {
      if (deletedRef.current) return;
      const latest = valueRef.current.trim();
      if (!latest || latest === savedRef.current.trim()) return;
      try {
        const currentId = createdIdRef.current;
        if (currentId) {
          await onUpdateNote(currentId, latest);
        } else if (liveNew) {
          const newId = await onCreatePassageNote(
            latest,
            liveNew.clientKey,
            liveNew.live,
          );
          createdIdRef.current = newId;
          onCreatedNoteId?.(newId);
          void resetClientKey(articleId, liveNew.place);
          if (mountedRef.current) setCreatedId(newId);
        }
        savedRef.current = latest;
        const settled = valueRef.current.trim() === latest;
        if (settled) void clearDraft(articleId, place);
        if (settled && liveNew) void clearDraft(articleId, liveNew.place);
        if (mountedRef.current) {
          setSavedBody(latest);
          setSaveState(settled ? "saved" : "saving");
          setErrorMessage(null);
        }
      } catch (error) {
        const msg =
          error instanceof Error ? error.message : "Could not save your note.";
        void writeDraft(articleId, place, latest);
        if (mountedRef.current) {
          setSaveState("error");
          setErrorMessage(msg);
        } else {
          onSaveFailedAfterClose?.({
            noteId: createdIdRef.current,
            liveNew: createdIdRef.current ? null : liveNew,
            draft: latest,
            error: msg,
          });
        }
      }
    });
  }, [
    articleId,
    liveNew,
    onCreatePassageNote,
    onCreatedNoteId,
    onSaveFailedAfterClose,
    onUpdateNote,
    place,
  ]);

  const flushSaveRef = useRef(flushSave);
  flushSaveRef.current = flushSave;

  useEffect(() => {
    const leave = () => flushSaveRef.current();
    window.addEventListener("pagehide", leave);
    return () => {
      window.removeEventListener("pagehide", leave);
      leave();
    };
  }, []);

  const handleChange = (next: string) => {
    valueRef.current = next;
    setValue(next);
    setErrorMessage(null);
    if (saveState === "saved" || saveState === "error") setSaveState("idle");
    void writeDraft(articleId, place, next);
    if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    timerRef.current = window.setTimeout(() => {
      timerRef.current = null;
      flushSave();
    }, 700);
  };

  const quoteText = note?.anchor?.text ?? liveNew?.live.passage.text ?? "";

  return (
    <div
      ref={cardRef}
      tabIndex={-1}
      className="card card-pen"
      role="region"
      aria-label="Your note"
      data-hit-rect="true"
    >
      <div className="card-header">
        <span className="card-title card-title-pen">
          <Ic as={PenLine} size={13} />
          <span>Your note</span>
        </span>
        <CloseBtn
          onClick={() => {
            flushSave();
            onClose();
          }}
          label="Close note"
        />
      </div>

      <div className="card-body">
        {quoteText && (
          <blockquote className="card-quote">{quoteText}</blockquote>
        )}

        {note?.formatted ? (
          <div className="formatted-note">
            <p className="reader-hand-text">{note.body}</p>
            <ExtLink
              href={`${readUrl}?note=${encodeURIComponent(note.id)}`}
              className="quiet-link edit-in-lyrid"
            >
              <span>Edit in Lyrid</span>
              <Ic as={ArrowUpRight} size={12} />
            </ExtLink>
          </div>
        ) : (
          <textarea
            ref={textareaRef}
            rows={3}
            value={value}
            onChange={(e) => {
              handleChange(e.target.value);
              autoSize(e.target, 220);
            }}
            onBlur={flushSave}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing || e.keyCode === 229) return;
              if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
                e.preventDefault();
                flushSave();
              }
            }}
            placeholder="Write a note…"
            aria-label="Your note"
            className="note-editor-area"
          />
        )}

        {saveState === "error" && (
          <InlineError
            message={errorMessage ?? "Could not save your note."}
            action="Try again"
            onAction={flushSave}
          />
        )}
        {copyError && <InlineError message="Could not copy note." />}
      </div>

      <div className="card-actions">
        <span className="save-status" aria-live="polite">
          {saveState === "saving"
            ? "Saving…"
            : saveState === "saved"
              ? "Saved"
              : ""}
        </span>
        <div className="card-actions-end">
          {note && (
            <CopyBtn
              text={value.trim()}
              label="Copy note"
              onError={() => setCopyError(true)}
            />
          )}
          {note && (
            <button
              type="button"
              className="icon-btn"
              onClick={() => {
                deletedRef.current = true;
                void clearDraft(articleId, place);
                onDeleteNote(note);
              }}
              aria-label="Delete note"
              title="Delete"
            >
              <Ic as={Trash2} size={14} />
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
