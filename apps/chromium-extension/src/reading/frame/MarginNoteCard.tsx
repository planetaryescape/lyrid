import type { MarginNote, ReadingNote } from "@lyrid/capture/reading";
import { ArrowUpRight, EyeOff, Trash2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { capitalize, formatWhen, kindLabel, kindOf } from "./kinds";
import { MarkdownText } from "./markdown";
import {
  CloseBtn,
  Composer,
  CopyBtn,
  ExtLink,
  Ic,
  InlineError,
  KeepBtn,
  useDraft,
} from "./ui";

export function MarginNoteCard({
  articleId,
  note,
  replies,
  kept,
  keeping,
  onReply,
  onDeleteReply,
  onToggleKeep,
  onDismiss,
  onClose,
  onJumpParagraph,
  onDraftDirty,
}: {
  articleId: string;
  note: MarginNote;
  replies: ReadingNote[];
  kept: boolean;
  keeping: boolean;
  onReply: (text: string) => Promise<void>;
  onDeleteReply: (reply: ReadingNote) => void;
  onToggleKeep: () => void;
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

  const [draft, updateDraft, clear] = useDraft(
    articleId,
    `margin-reply:${note.id}`,
  );
  const [saving, setSaving] = useState(false);
  const [replyError, setReplyError] = useState<string | null>(null);
  const [copyError, setCopyError] = useState(false);
  const cardRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    onDraftDirty?.(draft.trim().length > 0);
  }, [draft, onDraftDirty]);

  useEffect(() => {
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
      await onReply(trimmed);
      clear();
    } catch (error) {
      setReplyError(
        error instanceof Error ? error.message : "Could not save your reply.",
      );
    } finally {
      setSaving(false);
    }
  };

  const copyPayload = [
    note.anchor.text ? `“${note.anchor.text}”` : "",
    note.content,
  ]
    .filter(Boolean)
    .join("\n\n");

  return (
    <div
      ref={cardRef}
      tabIndex={-1}
      className="card card-margin"
      role="region"
      aria-label={`${heading} margin note`}
      style={
        { "--card-accent": kind?.color ?? "var(--pencil)" } as React.CSSProperties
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
                <ExtLink href={note.source.readUrl} className="note-source-link">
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
              <div key={reply.id} className="reply-item">
                <p className="reply-body">{reply.body}</p>
                <div className="reply-meta">
                  <span>{formatWhen(reply.createdAt)}</span>
                  <button
                    type="button"
                    className="icon-btn icon-btn-sm"
                    onClick={() => onDeleteReply(reply)}
                    aria-label="Delete reply"
                    title="Delete"
                  >
                    <Ic as={Trash2} size={12} />
                  </button>
                </div>
              </div>
            ))}
          </div>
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
          onClick={onToggleKeep}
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
