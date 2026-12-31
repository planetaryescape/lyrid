import { ArrowUp, Check, Copy, X } from "lucide-react";
import type { ComponentType, ReactNode, RefObject } from "react";
import { useEffect, useRef, useState } from "react";
import {
  clearSavedDraft,
  type Draft,
  newNoteKey,
  readDraft,
  writeDraft,
} from "./drafts";

export function safeHref(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:" || parsed.protocol === "http:"
      ? parsed.toString()
      : null;
  } catch {
    return null;
  }
}

export function Ic({
  as: Icon,
  size = 14,
  stroke = 1.75,
}: {
  as: ComponentType<{
    size?: number;
    strokeWidth?: number;
    "aria-hidden"?: "true";
  }>;
  size?: number;
  stroke?: number;
}) {
  return <Icon size={size} strokeWidth={stroke} aria-hidden="true" />;
}

export function ExtLink({
  href,
  className = "quiet-link",
  label,
  title,
  children,
}: {
  href: string | null | undefined;
  className?: string;
  label?: string;
  title?: string;
  children: ReactNode;
}) {
  const safe = safeHref(href);
  if (!safe) return null;
  return (
    <a
      href={safe}
      target="_blank"
      rel="noopener noreferrer"
      className={className}
      aria-label={label}
      title={title}
    >
      {children}
    </a>
  );
}

export function CloseBtn({
  onClick,
  label,
  size = 15,
}: {
  onClick: () => void;
  label: string;
  size?: number;
}) {
  return (
    <button
      type="button"
      className="icon-btn"
      onClick={onClick}
      aria-label={label}
      title="Close (Esc)"
    >
      <Ic as={X} size={size} />
    </button>
  );
}

export function KeepBtn({
  kept,
  disabled,
  onClick,
  thing,
}: {
  kept: boolean;
  disabled?: boolean;
  onClick: () => void;
  thing: string;
}) {
  return (
    <button
      type="button"
      className="text-btn text-btn-flush"
      onClick={onClick}
      disabled={disabled}
      aria-pressed={kept}
      title={kept ? `Remove kept ${thing}` : `Keep this ${thing}`}
    >
      {kept && <Ic as={Check} size={13} />}
      {kept ? "Kept" : "Keep"}
    </button>
  );
}

export function CopyBtn({
  text,
  label,
  onError,
}: {
  text: string;
  label: string;
  onError?: () => void;
}) {
  const [copied, setCopied] = useState(false);
  const timer = useRef<number | null>(null);
  useEffect(
    () => () => {
      if (timer.current !== null) window.clearTimeout(timer.current);
    },
    [],
  );
  return (
    <button
      type="button"
      className="icon-btn"
      disabled={!text}
      aria-label={copied ? "Copied" : label}
      title={copied ? "Copied" : label}
      onClick={async () => {
        if (!text) return;
        try {
          await navigator.clipboard.writeText(text);
          setCopied(true);
          if (timer.current !== null) window.clearTimeout(timer.current);
          timer.current = window.setTimeout(() => setCopied(false), 1600);
        } catch {
          onError?.();
        }
      }}
    >
      <Ic as={copied ? Check : Copy} size={14} />
    </button>
  );
}

export function InlineError({
  message,
  action,
  onAction,
  href,
  linkLabel,
}: {
  message: string;
  action?: string;
  onAction?: () => void;
  href?: string | null;
  linkLabel?: string;
}) {
  return (
    <div className="inline-error" role="alert">
      <span className="inline-error-dot" aria-hidden="true" />
      <span className="inline-error-text">{message}</span>
      {href && linkLabel ? (
        <ExtLink href={href}>{linkLabel}</ExtLink>
      ) : action && onAction ? (
        <button
          type="button"
          className="inline-error-action"
          onClick={onAction}
        >
          {action}
        </button>
      ) : null}
    </div>
  );
}

export function PencilWave({
  width = 196,
  height = 12,
}: {
  width?: number;
  height?: number;
}) {
  return (
    <svg
      width={width}
      height={height}
      viewBox="0 0 196 12"
      aria-hidden="true"
      className="pencil-wave"
    >
      <path d="M2 7 C 28 1, 46 11, 74 5 S 118 1, 146 7 S 176 10, 194 4" />
    </svg>
  );
}

export function Skeleton({ label = "Writing answer" }: { label?: string }) {
  return (
    <div className="answer-skeleton" role="status" aria-label={label}>
      <span className="skeleton-line w-92" />
      <span className="skeleton-line w-76" />
      <span className="skeleton-line w-58" />
    </div>
  );
}

export function UndoBar({
  undo,
  className = "undo-banner",
  style,
  hitRect = false,
}: {
  undo: {
    label: string;
    onUndo?: () => void;
    onDismiss?: () => void;
    isError?: boolean;
  } | null;
  className?: string;
  style?: React.CSSProperties;
  hitRect?: boolean;
}) {
  if (!undo) return null;
  return (
    <div
      className={undo.isError ? `${className} undo-banner-error` : className}
      style={style}
      role={undo.isError ? "alert" : "status"}
      data-hit-rect={hitRect ? "true" : undefined}
    >
      <span className="undo-text">
        {undo.isError && (
          <span className="inline-error-dot" aria-hidden="true" />
        )}
        {undo.label}
      </span>
      {undo.onUndo ? (
        <button type="button" className="undo-btn" onClick={undo.onUndo}>
          Undo
        </button>
      ) : undo.onDismiss ? (
        <button type="button" className="undo-btn" onClick={undo.onDismiss}>
          Dismiss
        </button>
      ) : null}
    </div>
  );
}

const saveKeys = navigator.userAgent.includes("Mac") ? "⌘↵" : "Ctrl+Enter";

export function Composer({
  value,
  onChange,
  onSubmit,
  placeholder,
  label,
  sendLabel,
  disabled = false,
  rows = 1,
  maxH = 120,
  mode = "question",
  className = "composer",
  inputClass = "composer-input",
  btnClass = "send-btn",
  inputRef,
}: {
  value: string;
  onChange: (next: string) => void;
  onSubmit: () => void;
  placeholder: string;
  label: string;
  sendLabel: string;
  disabled?: boolean;
  rows?: number;
  maxH?: number;
  mode?: "question" | "note";
  className?: string;
  inputClass?: string;
  btnClass?: string;
  inputRef?: RefObject<HTMLTextAreaElement | null>;
}) {
  return (
    <form
      className={className}
      onSubmit={(e) => {
        e.preventDefault();
        onSubmit();
      }}
    >
      <textarea
        ref={inputRef}
        rows={rows}
        value={value}
        disabled={disabled}
        onChange={(e) => {
          onChange(e.target.value);
          autoSize(e.target, maxH);
        }}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing || e.keyCode === 229) return;
          if (mode === "question" && e.key === "Enter" && !e.shiftKey) {
            e.preventDefault();
            onSubmit();
          } else if (
            mode === "note" &&
            e.key === "Enter" &&
            (e.metaKey || e.ctrlKey)
          ) {
            e.preventDefault();
            onSubmit();
          }
        }}
        placeholder={placeholder}
        aria-label={label}
        className={inputClass}
      />
      <button
        type="submit"
        className={btnClass}
        disabled={disabled || !value.trim()}
        aria-label={sendLabel}
        title={`${sendLabel} (${mode === "note" ? saveKeys : "Enter"})`}
      >
        <Ic as={ArrowUp} size={14} stroke={2.25} />
      </button>
    </form>
  );
}

export type SendNote = (
  text: string,
  clientKey: string,
  retried: boolean,
) => Promise<void>;

export function useDraft(articleId: string, place: string) {
  const [value, setValue] = useState("");
  const draft = useRef<Draft>({ text: "", key: newNoteKey() });
  const typed = useRef(false);
  useEffect(() => {
    let active = true;
    void readDraft(articleId, place).then((saved) => {
      if (!active || !saved || typed.current) return;
      draft.current = saved;
      setValue(saved.text);
    });
    return () => {
      active = false;
    };
  }, [articleId, place]);
  const update = (text: string) => {
    typed.current = true;
    draft.current = { ...draft.current, text };
    setValue(text);
    void writeDraft(articleId, place, draft.current);
  };
  const clear = () => {
    void clearSavedDraft(articleId, place, draft.current);
    draft.current = { text: "", key: newNoteKey() };
    setValue("");
  };
  const send = async (store: SendNote) => {
    const { text, key, sent = false } = draft.current;
    try {
      await store(text.trim(), key, sent);
    } catch (error) {
      draft.current = { ...draft.current, sent: true };
      void writeDraft(articleId, place, draft.current);
      throw error;
    }
    clear();
  };
  return [value, update, clear, send] as const;
}

export function autoSize(el: HTMLTextAreaElement, max: number) {
  el.style.height = "auto";
  el.style.height = `${Math.min(el.scrollHeight, max)}px`;
}
