import type { ReadingNote } from "@lyrid/capture/reading";
import { ArrowUpRight, PenLine, Trash2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { LivePassage } from "../bridge";
import { passageDraftPlace } from "./drafts";
import { autoSize, CloseBtn, CopyBtn, ExtLink, Ic, InlineError } from "./ui";
import { saveLabel, useAutosave } from "./use-autosave";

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

  const [copyError, setCopyError] = useState(false);
  const createdIdRef = useRef(effectiveId);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const cardRef = useRef<HTMLDivElement>(null);
  const { value, state, error, change, flush, drop } = useAutosave({
    articleId,
    place,
    body: note?.body ?? "",
    reopened: initialDraft ?? liveNew?.initialDraft,
    failure: initialError ?? liveNew?.initialError,
    save: async (text) => {
      if (createdIdRef.current) {
        await onUpdateNote(createdIdRef.current, text);
      } else if (liveNew) {
        const newId = await onCreatePassageNote(
          text,
          liveNew.clientKey,
          liveNew.live,
        );
        createdIdRef.current = newId;
        onCreatedNoteId?.(newId);
        setCreatedId(newId);
      }
    },
    onDirty: onDraftDirty,
    onFailedAfterClose: (draft, message) =>
      onSaveFailedAfterClose?.({
        noteId: createdIdRef.current,
        liveNew: createdIdRef.current ? null : liveNew,
        draft,
        error: message,
      }),
  });

  useEffect(() => {
    void value;
    if (textareaRef.current) autoSize(textareaRef.current, 220);
  }, [value]);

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
            flush();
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
            onChange={(e) => change(e.target.value)}
            onBlur={flush}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing || e.keyCode === 229) return;
              if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
                e.preventDefault();
                flush();
              }
            }}
            placeholder="Write a note…"
            aria-label="Your note"
            className="note-editor-area"
          />
        )}

        {error && (
          <InlineError message={error} action="Try again" onAction={flush} />
        )}
        {copyError && <InlineError message="Could not copy note." />}
      </div>

      <div className="card-actions">
        <span className="save-status" aria-live="polite">
          {saveLabel(state)}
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
                drop();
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
