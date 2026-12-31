import type { ReadingNote } from "@lyrid/capture/reading";
import { ArrowUpRight, PenLine, Trash2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { LivePassage } from "../bridge";
import { autoSize, CloseBtn, CopyBtn, ExtLink, Ic, InlineError } from "./ui";
import { saveLabel, useAutosave } from "./use-autosave";

export interface LiveNewNote {
  id: string;
  place: string;
  live: LivePassage;
  savedNoteId: string | null;
}

export function ReaderNoteCard({
  articleId,
  readUrl,
  note,
  liveNew,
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
  liveNew?: LiveNewNote;
  onCreatePassageNote: (
    text: string,
    clientKey: string,
    retried: boolean,
    live: LivePassage,
  ) => Promise<string>;
  onCreatedNoteId?: (noteId: string) => void;
  onUpdateNote: (noteId: string, text: string) => Promise<void>;
  onSaveFailedAfterClose: (
    noteId: string | null,
    liveNew: LiveNewNote | undefined,
    message: string,
  ) => void;
  onDeleteNote: (note: ReadingNote) => void;
  onClose: () => void;
  onDraftDirty?: (dirty: boolean) => void;
}) {
  const [copyError, setCopyError] = useState(false);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const cardRef = useRef<HTMLDivElement>(null);
  const { value, state, error, change, flush } = useAutosave({
    articleId,
    noteId: note?.id ?? null,
    place: liveNew?.place,
    body: note?.body,
    create:
      liveNew &&
      ((text, key, retried) =>
        onCreatePassageNote(text, key, retried, liveNew.live)),
    update: onUpdateNote,
    onCreated: onCreatedNoteId,
    onDirty: onDraftDirty,
    onFailedAfterClose: (noteId, message) =>
      onSaveFailedAfterClose(noteId, liveNew, message),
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
              onClick={() =>
                onDeleteNote({ ...note, body: value.trim() || note.body })
              }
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
