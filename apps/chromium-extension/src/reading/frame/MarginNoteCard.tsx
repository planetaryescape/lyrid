import type { MarginNote, ReadingNote } from "@lyrid/capture/reading";
import { ArrowUpRight, EyeOff, Trash2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { capitalize, formatWhen, kindLabel, kindOf } from "./kinds";
import { MarkdownText } from "./markdown";
import {
  autoSize,
  CloseBtn,
  Composer,
  CopyBtn,
  ExtLink,
  Ic,
  InlineError,
  KeepBtn,
  type SendNote,
  useDraft,
} from "./ui";
import { saveLabel, useAutosave } from "./use-autosave";

function ReplyEditor({
  articleId,
  reply,
  onUpdate,
  onFailedAfterClose,
  onDirtyChange,
  onDone,
}: {
  articleId: string;
  reply: ReadingNote;
  onUpdate: (noteId: string, text: string) => Promise<void>;
  onFailedAfterClose: (noteId: string | null, message: string) => void;
  onDirtyChange: (dirty: boolean) => void;
  onDone: () => void;
}) {
  const areaRef = useRef<HTMLTextAreaElement>(null);
  const { value, state, error, change, flush } = useAutosave({
    articleId,
    noteId: reply.id,
    body: reply.body,
    update: onUpdate,
    onFailedAfterClose,
    onDirty: onDirtyChange,
  });

  useEffect(() => {
    void value;
    if (areaRef.current) autoSize(areaRef.current, 160);
  }, [value]);

  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      const el = areaRef.current;
      el?.focus({ preventScroll: true });
      el?.setSelectionRange(el.value.length, el.value.length);
    });
    return () => {
      cancelAnimationFrame(frame);
      onDirtyChange(false);
    };
  }, [onDirtyChange]);

  return (
    <>
      <textarea
        ref={areaRef}
        rows={2}
        value={value}
        onChange={(e) => change(e.target.value)}
        onBlur={() => {
          flush();
          if (state !== "saving" && value.trim() === reply.body.trim())
            onDone();
        }}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing || e.keyCode === 229) return;
          if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
            e.preventDefault();
            flush();
          } else if (e.key === "Escape") {
            e.preventDefault();
            e.stopPropagation();
            e.nativeEvent.stopImmediatePropagation();
            flush();
            onDone();
          }
        }}
        aria-label="Edit your reply"
        className="note-editor-area note-editor-inline"
      />
      {error && (
        <InlineError message={error} action="Try again" onAction={flush} />
      )}
      <span className="save-status" aria-live="polite">
        {saveLabel(state)}
      </span>
    </>
  );
}

function EditableReply({
  articleId,
  readUrl,
  reply,
  onUpdate,
  onFailedAfterClose,
  onDelete,
  onDirtyChange,
}: {
  articleId: string;
  readUrl: string;
  reply: ReadingNote;
  onUpdate: (noteId: string, text: string) => Promise<void>;
  onFailedAfterClose: (noteId: string | null, message: string) => void;
  onDelete: (reply: ReadingNote) => void;
  onDirtyChange: (dirty: boolean) => void;
}) {
  const [editing, setEditing] = useState(false);
  return (
    <div className="reply-item">
      {editing && reply.formatted ? (
        <div className="formatted-note">
          <p className="reply-body">{reply.body}</p>
          <ExtLink
            href={`${readUrl}?note=${encodeURIComponent(reply.id)}`}
            className="quiet-link edit-in-lyrid"
          >
            <span>Edit in Lyrid</span>
            <Ic as={ArrowUpRight} size={12} />
          </ExtLink>
        </div>
      ) : editing ? (
        <ReplyEditor
          articleId={articleId}
          reply={reply}
          onUpdate={onUpdate}
          onFailedAfterClose={onFailedAfterClose}
          onDirtyChange={onDirtyChange}
          onDone={() => setEditing(false)}
        />
      ) : (
        <button
          type="button"
          className="reply-body-btn"
          onClick={() => setEditing(true)}
          title={reply.formatted ? "View reply" : "Click to edit reply"}
        >
          {reply.body}
        </button>
      )}
      <div className="reply-meta">
        <span>{formatWhen(reply.createdAt)}</span>
        <button
          type="button"
          className="icon-btn icon-btn-sm"
          onClick={() => onDelete(reply)}
          aria-label="Delete reply"
          title="Delete"
        >
          <Ic as={Trash2} size={12} />
        </button>
      </div>
    </div>
  );
}

export function MarginNoteCard({
  articleId,
  readUrl,
  note,
  replies,
  kept,
  keeping,
  onReply,
  onUpdateReply,
  onReplyFailedAfterClose,
  onDeleteReply,
  onToggleKeep,
  onDismiss,
  onClose,
  onJumpParagraph,
  onDraftDirty,
}: {
  articleId: string;
  readUrl: string;
  note: MarginNote;
  replies: ReadingNote[];
  kept: boolean;
  keeping: boolean;
  onReply: SendNote;
  onUpdateReply: (noteId: string, text: string) => Promise<void>;
  onReplyFailedAfterClose: (noteId: string | null, message: string) => void;
  onDeleteReply: (reply: ReadingNote) => void;
  onToggleKeep: () => Promise<void>;
  onDismiss: () => void;
  onClose: () => void;
  onJumpParagraph: (paragraphIndex: number) => void;
  onDraftDirty?: (dirty: boolean) => void;
}) {
  const kind = kindOf(note.kind);
  const label = kindLabel(note.kind, {
    fallacyName: note.fallacyName,
    hasReadUrl: Boolean(note.source?.readUrl),
  });
  const heading = capitalize(label.name);
  const prompt = kind?.prompt ?? "Add your thoughts…";
  const replyPlace = `margin-reply:${note.id}`;

  const [draft, updateDraft, , sendDraft] = useDraft(articleId, replyPlace);
  const [saving, setSaving] = useState(false);
  const [replyError, setReplyError] = useState<string | null>(null);
  const [keepError, setKeepError] = useState<string | null>(null);
  const [copyError, setCopyError] = useState(false);
  const [replyEditDirty, setReplyEditDirty] = useState(false);
  const cardRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    onDraftDirty?.(draft.trim().length > 0 || replyEditDirty);
  }, [draft, onDraftDirty, replyEditDirty]);

  useEffect(() => {
    if (!note.id) return;
    const frame = requestAnimationFrame(() => {
      cardRef.current?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [note.id]);

  const submitReply = async () => {
    const trimmed = draft.trim();
    if (!trimmed || saving) return;
    setSaving(true);
    setReplyError(null);
    try {
      await sendDraft(onReply);
    } catch (error) {
      setReplyError(
        error instanceof Error ? error.message : "Could not save your reply.",
      );
    } finally {
      setSaving(false);
    }
  };

  const handleToggleKeep = async () => {
    setKeepError(null);
    try {
      await onToggleKeep();
    } catch (error) {
      setKeepError(
        error instanceof Error
          ? error.message
          : "Could not update kept status.",
      );
    }
  };

  const copyPayload = [
    note.anchor.text ? `“${note.anchor.text}”` : "",
    note.content,
  ]
    .filter(Boolean)
    .join("\n\n");

  const accent = kind?.color ?? "var(--pencil)";

  return (
    <div
      ref={cardRef}
      tabIndex={-1}
      className="card card-margin"
      role="region"
      aria-label={`${heading} margin note`}
      style={
        {
          "--card-accent": accent,
          "--kind-color": accent,
        } as React.CSSProperties
      }
      data-hit-rect="true"
    >
      <div className="card-header">
        <span className="card-title card-title-kind">
          <span className="kind-dot" aria-hidden="true" />
          <span className="card-title-run">
            {heading}
            {label.family && (
              <span className="card-title-muted"> · {label.family}</span>
            )}
          </span>
        </span>
        <CloseBtn onClick={onClose} label="Close margin note" />
      </div>

      <div className="card-body">
        {note.anchor.text && (
          <blockquote className="card-quote">{note.anchor.text}</blockquote>
        )}

        <MarkdownText text={note.content} onJump={onJumpParagraph} />

        {note.source && (
          <figure className="note-source">
            {note.source.excerpt && (
              <blockquote className="note-source-excerpt">
                {note.source.excerpt}
              </blockquote>
            )}
            <figcaption className="note-source-caption">
              {note.source.readUrl ? (
                <ExtLink
                  href={note.source.readUrl}
                  className="note-source-link"
                >
                  <span>{note.source.title}</span>
                  <Ic as={ArrowUpRight} size={12} />
                </ExtLink>
              ) : (
                <span className="note-source-title">{note.source.title}</span>
              )}
            </figcaption>
          </figure>
        )}

        {replies.length > 0 && (
          <div className="replies">
            <p className="section-label">
              {note.kind === "question" ? "Your reflection" : "Your reply"}
            </p>
            {replies.map((reply) => (
              <EditableReply
                key={reply.id}
                articleId={articleId}
                readUrl={readUrl}
                reply={reply}
                onUpdate={onUpdateReply}
                onFailedAfterClose={onReplyFailedAfterClose}
                onDelete={onDeleteReply}
                onDirtyChange={setReplyEditDirty}
              />
            ))}
          </div>
        )}

        {keepError && (
          <InlineError
            message={keepError}
            action="Try again"
            onAction={() => void handleToggleKeep()}
          />
        )}
        {copyError && <InlineError message="Could not copy note." />}
        {replyError && (
          <InlineError
            message={replyError}
            action="Try again"
            onAction={() => void submitReply()}
          />
        )}
      </div>

      <div className="card-actions">
        <KeepBtn
          kept={kept}
          disabled={keeping}
          onClick={() => void handleToggleKeep()}
          thing="margin note"
        />
        <div className="card-actions-end">
          <CopyBtn
            text={copyPayload}
            label="Copy note"
            onError={() => setCopyError(true)}
          />
          <button
            type="button"
            className="icon-btn"
            onClick={onDismiss}
            aria-label="Dismiss margin note"
            title="Dismiss"
          >
            <Ic as={EyeOff} size={14} />
          </button>
        </div>
      </div>

      <Composer
        className="composer composer-note"
        inputClass="composer-input composer-input-serif"
        btnClass="send-btn send-btn-accent"
        mode="note"
        maxH={140}
        value={draft}
        onChange={(next) => {
          updateDraft(next);
          setReplyError(null);
        }}
        onSubmit={() => void submitReply()}
        disabled={saving}
        placeholder={prompt}
        label={prompt.replace("…", "")}
        sendLabel="Save reply"
      />
    </div>
  );
}
