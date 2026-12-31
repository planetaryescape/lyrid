import type { ReadingNote } from "@lyrid/capture/reading";
import { ArrowUpRight, PenLine, Trash2 } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import type { LivePassage } from "../bridge";
import { clearDraft, readDraft, writeDraft } from "./drafts";
import { autoSize, CloseBtn, CopyBtn, ExtLink, Ic, InlineError } from "./ui";

export function ReaderNoteCard({
  articleId,
  readUrl,
  note,
  liveNew,
  onCreatePassageNote,
  onUpdateNote,
  onDeleteNote,
  onClose,
  onDraftDirty,
}: {
  articleId: string;
  readUrl: string;
  note: ReadingNote | null;
  liveNew: { id: string; clientKey: string; live: LivePassage } | null;
  onCreatePassageNote: (
    text: string,
    clientKey: string,
    live: LivePassage,
  ) => Promise<string>;
  onUpdateNote: (noteId: string, text: string) => Promise<void>;
  onDeleteNote: (note: ReadingNote) => void;
  onClose: () => void;
  onDraftDirty?: (dirty: boolean) => void;
}) {
  const [createdId, setCreatedId] = useState<string | null>(note?.id ?? null);
  const effectiveId = note?.id ?? createdId;
  const place = effectiveId
    ? `note:edit:${effectiveId}`
    : `note:new:${liveNew?.id ?? "draft"}`;

  const [value, setValue] = useState(note?.body ?? "");
  const [savedBody, setSavedBody] = useState(note?.body ?? "");
  const [saveState, setSaveState] = useState<
    "idle" | "saving" | "saved" | "error"
  >("idle");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const valueRef = useRef(value);
  valueRef.current = value;
  const savedRef = useRef(savedBody);
  savedRef.current = savedBody;
  const createdIdRef = useRef<string | null>(effectiveId);
  createdIdRef.current = effectiveId;

  const timerRef = useRef<number | null>(null);
  const chainRef = useRef<Promise<void>>(Promise.resolve());
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const cardRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let active = true;
    void readDraft(articleId, place).then((draft) => {
      if (active && draft && draft !== (note?.body ?? "")) setValue(draft);
    });
    return () => {
      active = false;
    };
  }, [articleId, place, note?.body]);

  useEffect(() => {
    onDraftDirty?.(value.trim() !== savedBody.trim());
  }, [value, savedBody, onDraftDirty]);

  useEffect(() => {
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

  useEffect(
    () => () => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    },
    [],
  );

  const flushSave = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    const text = valueRef.current.trim();
    if (!text || text === savedRef.current.trim()) return;
    setSaveState("saving");
    setErrorMessage(null);
    chainRef.current = chainRef.current.then(async () => {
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
          setCreatedId(newId);
        }
        savedRef.current = latest;
        setSavedBody(latest);
        setSaveState("saved");
        setErrorMessage(null);
        void clearDraft(articleId, place);
      } catch (error) {
        setSaveState("error");
        setErrorMessage(
          error instanceof Error ? error.message : "Could not save your note.",
        );
      }
    });
  }, [articleId, liveNew, onCreatePassageNote, onUpdateNote, place]);

  const handleChange = (next: string) => {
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
        {quoteText && <blockquote className="card-quote">{quoteText}</blockquote>}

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
          {note && <CopyBtn text={value.trim()} label="Copy note" />}
          {note && (
            <button
              type="button"
              className="icon-btn"
              onClick={() => onDeleteNote(note)}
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
