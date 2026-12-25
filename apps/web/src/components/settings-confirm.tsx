"use client";
import { type ReactNode, useEffect, useRef } from "react";
import {
  confirmControl,
  destructiveControl,
  quietControl,
} from "./settings-controls";

const settingsControls = {
  trigger: destructiveControl,
  confirm: confirmControl,
  keep: quietControl,
};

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
  controls = settingsControls,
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
  controls?: typeof settingsControls;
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
        className={controls.trigger}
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
        className={controls.confirm}
      >
        {confirmLabel}
      </button>
      <button
        ref={keepRef}
        type="button"
        disabled={busy}
        onClick={cancel}
        className={controls.keep}
      >
        Keep
      </button>
      {children}
    </span>
  );
}
