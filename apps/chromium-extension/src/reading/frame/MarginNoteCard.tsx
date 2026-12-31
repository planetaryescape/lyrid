import type { MarginNote, ReadingNote } from "@lyrid/capture/reading";
import { ArrowUpRight, EyeOff, Trash2 } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { clearDraft, readDraft, writeDraft } from "./drafts";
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
  useDraft,
  useDraftClientKey,
} from "./ui";

function EditableReply({
  articleId,
  readUrl,
  reply,
  onUpdate,
  onDelete,
  onDirtyChange,
}: {
  articleId: string;
  readUrl: string;
  reply: ReadingNote;
  onUpdate: (noteId: string, text: string) => Promise<void>;
  onDelete: (reply: ReadingNote) => void;
  onDirtyChange: (dirty: boolean) => void;
}) {
  const place = `note:edit:${reply.id}`;
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(reply.body);
  const [savedBody, setSavedBody] = useState(reply.body);
  const [saveState, setSaveState] = useState<
    "idle" | "saving" | "saved" | "error"
  >("idle");
  const [error, setError] = useState<string | null>(null);
  const valueRef = useRef(value);
  valueRef.current = value;
  const savedRef = useRef(savedBody);
  savedRef.current = savedBody;
  const timerRef = useRef<number | null>(null);
  const chainRef = useRef<Promise<void>>(Promise.resolve());
  const mountedRef = useRef(true);
  const areaRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const lastPropBodyRef = useRef(reply.body);
  useEffect(() => {
    if (reply.body !== lastPropBodyRef.current) {
      lastPropBodyRef.current = reply.body;
      if (!editing) {
        setValue(reply.body);
        setSavedBody(reply.body);
      }
    }
  }, [editing, reply.body]);

  useEffect(() => {
    if (!editing) return;
    let active = true;
    void readDraft(articleId, place).then((draft) => {
      if (active && draft && draft !== reply.body) setValue(draft);
    });
    const frame = requestAnimationFrame(() => {
      const el = areaRef.current;
      if (el) {
        el.focus({ preventScroll: true });
        el.setSelectionRange(el.value.length, el.value.length);
        autoSize(el, 160);
      }
    });
    return () => {
      active = false;
      cancelAnimationFrame(frame);
    };
  }, [articleId, editing, place, reply.body]);

  useEffect(() => {
    onDirtyChange(editing && value.trim() !== savedBody.trim());
  }, [editing, onDirtyChange, savedBody, value]);

  const flush = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    const pending = valueRef.current.trim();
    if (!pending || pending === savedRef.current.trim()) return;
    if (mountedRef.current) {
      setSaveState("saving");
      setError(null);
    }
    chainRef.current = chainRef.current.then(async () => {
      const current = valueRef.current.trim();
      const latest =
        current && current !== savedRef.current.trim() ? current : pending;
      if (!latest || latest === savedRef.current.trim()) return;
      try {
        await onUpdate(reply.id, latest);
        savedRef.current = latest;
        const settled = valueRef.current.trim() === latest;
        if (settled) void clearDraft(articleId, place);
        if (mountedRef.current) {
          setSavedBody(latest);
          setSaveState(settled ? "saved" : "saving");
          setError(null);
        }
      } catch (err) {
        if (mountedRef.current) {
          setSaveState("error");
          setError(
            err instanceof Error ? err.message : "Could not save reply.",
          );
        }
      }
    });
  }, [articleId, onUpdate, place, reply.id]);

  const flushRef = useRef(flush);
  flushRef.current = flush;

  useEffect(() => {
    const leave = () => flushRef.current();
    window.addEventListener("pagehide", leave);
    return () => {
      window.removeEventListener("pagehide", leave);
      leave();
    };
  }, []);

  return (
    <div className="reply-item">
      {editing ? (
        reply.formatted ? (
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
        ) : (
          <textarea
            ref={areaRef}
            rows={2}
            value={value}
            onChange={(e) => {
              const next = e.target.value;
              valueRef.current = next;
              setValue(next);
              setError(null);
              if (saveState === "saved" || saveState === "error")
                setSaveState("idle");
              void writeDraft(articleId, place, next);
              autoSize(e.target, 160);
              if (timerRef.current !== null)
                window.clearTimeout(timerRef.current);
              timerRef.current = window.setTimeout(() => {
                timerRef.current = null;
                flush();
              }, 700);
            }}
            onBlur={() => {
              flush();
              if (valueRef.current.trim() === savedRef.current.trim()) {
                setEditing(false);
              }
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
                setEditing(false);
              }
            }}
            aria-label="Edit your reply"
            className="note-editor-area note-editor-inline"
          />
        )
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
      {error && (
        <InlineError message={error} action="Try again" onAction={flush} />
      )}
      <div className="reply-meta">
        <span>
          {saveState === "saving"
            ? "Saving…"
            : saveState === "saved"
              ? "Saved"
              : formatWhen(reply.createdAt)}
        </span>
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
  onReply: (text: string, clientKey: string) => Promise<void>;
  onUpdateReply: (noteId: string, text: string) => Promise<void>;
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

  const [draft, updateDraft, clear] = useDraft(articleId, replyPlace);
  const { getKey, rotateKey } = useDraftClientKey(articleId, replyPlace);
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
      const clientKey = await getKey();
      await onReply(trimmed, clientKey);
      clear();
      await rotateKey();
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
