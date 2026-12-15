"use client";
import { type ReactNode, useEffect, useRef } from "react";
import {
  confirmControl,
  destructiveControl,
  quietControl,
} from "./settings-controls";

/**
 * A destructive action that confirms in place: "Remove", then
 * "question  Remove · Keep". Open state is controlled so the page can close
 * it when another row is touched.
 */
export function ConfirmAction({
  label,
  ariaLabel,
  question,
  confirmLabel,
  open,
  busy = false,
  onOpenChange,
  onConfirm,
  children,
}: {
  label: string;
  ariaLabel?: string;
  question: string;
  confirmLabel: string;
  open: boolean;
  busy?: boolean;
  onOpenChange: (open: boolean) => void;
  onConfirm: () => void;
  children?: ReactNode;
}) {
  const triggerRef = useRef<HTMLButtonElement>(null);
  const keepRef = useRef<HTMLButtonElement>(null);
  const wasOpen = useRef(open);
  const restoreFocus = useRef(false);

  useEffect(() => {
    if (open && !wasOpen.current) {
      keepRef.current?.focus();
    } else if (!open && wasOpen.current && restoreFocus.current) {
      restoreFocus.current = false;
      triggerRef.current?.focus();
    }
    wasOpen.current = open;
  }, [open]);

  const cancel = () => {
    restoreFocus.current = true;
    onOpenChange(false);
  };

  if (!open) {
    return (
      <button
        ref={triggerRef}
        type="button"
        aria-label={ariaLabel}
        disabled={busy}
        onClick={() => onOpenChange(true)}
        className={destructiveControl}
      >
        {label}
      </button>
    );
  }
  return (
    <span
      role="group"
      aria-label={question}
      className="flex flex-wrap items-center gap-2 text-sm text-[var(--reader-fg-soft)]"
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.stopPropagation();
          cancel();
        }
      }}
    >
      {question}
      <button
        type="button"
        disabled={busy}
        onClick={() => {
          restoreFocus.current = false;
          onOpenChange(false);
          onConfirm();
        }}
        className={confirmControl}
      >
        {confirmLabel}
      </button>
      <button
        ref={keepRef}
        type="button"
        disabled={busy}
        onClick={cancel}
        className={quietControl}
      >
        Keep
      </button>
      {children}
    </span>
  );
}
