"use client";
import { readerAddress } from "@marginalia/capture/origin";
import { useId, useRef, useState, useSyncExternalStore } from "react";
import { useNativeReader } from "@/lib/ios-reader";

const page = () => () => {};

function openPicker(dialog: HTMLDialogElement | null) {
  dialog?.showModal();
  dialog?.querySelector("input")?.focus();
}

export function ReaderServer({ disabled = false }: { disabled?: boolean }) {
  const native = useNativeReader();
  const current = useSyncExternalStore(
    page,
    () => window.location.origin,
    () => "",
  );
  const field = useRef<HTMLInputElement>(null);
  const destination = useRef<HTMLAnchorElement>(null);
  const title = useId();
  const hint = useId();
  const [text, setText] = useState<string | null>(null);
  const [checked, setChecked] = useState(false);
  const origin = text === null ? null : readerAddress(text);
  const issue =
    origin === current
      ? "You’re already using this server."
      : !origin && checked
        ? "Enter the web address of your reader, without a page path or sign-in details."
        : null;

  if (native) return null;
  return (
    <div className="mt-5 flex flex-wrap items-center justify-between gap-x-4 border-t border-[var(--reader-border)] pt-3 text-sm">
      <span
        className="min-w-0 [overflow-wrap:anywhere] text-[var(--reader-muted)]"
        dir="ltr"
      >
        {current && new URL(current).host}
      </span>
      <button
        className="min-h-11 underline underline-offset-4"
        type="button"
        aria-haspopup="dialog"
        disabled={disabled}
        onClick={() => {
          setText("");
          setChecked(false);
        }}
      >
        Use another server
      </button>
      {text !== null && (
        <dialog
          aria-labelledby={title}
          ref={openPicker}
          onClose={() => setText(null)}
          className="m-auto w-[calc(100%-2rem)] max-w-sm rounded-2xl bg-[var(--reader-bg)] p-6 text-[var(--reader-fg)] shadow-xl backdrop:bg-black/35"
        >
          <h2 id={title} className="font-serif text-3xl">
            Choose a server
          </h2>
          <p className="mt-3 mb-6 text-sm text-[var(--reader-muted)]">
            Enter the address of a Marginalia server you trust. You’ll sign in
            there. Each server keeps its own library.
          </p>
          <form
            onSubmit={(event) => {
              event.preventDefault();
              if (disabled) return;
              if (destination.current) destination.current.click();
              else {
                setChecked(true);
                field.current?.focus();
              }
            }}
          >
            <label className="block text-sm">
              Reader address
              <input
                ref={field}
                value={text}
                className="app-input mt-2"
                inputMode="url"
                autoComplete="off"
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                dir="ltr"
                placeholder="https://read.example.org"
                aria-invalid={issue ? true : undefined}
                aria-describedby={hint}
                onChange={(event) => {
                  setText(event.target.value);
                  setChecked(false);
                }}
              />
            </label>
            <p
              id={hint}
              className="mt-2 text-sm text-[var(--reader-muted)] [overflow-wrap:anywhere]"
              role="status"
            >
              {issue ?? origin ?? "Use the address you open in your browser."}
            </p>
            <div className="mt-6 flex flex-wrap justify-end gap-3">
              <button
                type="button"
                className="app-button secondary"
                onClick={(event) =>
                  event.currentTarget.closest("dialog")?.close()
                }
              >
                Cancel
              </button>
              {origin && !issue && !disabled ? (
                <a
                  className="app-button"
                  ref={destination}
                  href={`${origin}/`}
                  rel="noreferrer"
                >
                  Open reader
                </a>
              ) : (
                <button
                  className="app-button"
                  type="submit"
                  disabled={!text.trim() || disabled}
                >
                  Open reader
                </button>
              )}
            </div>
          </form>
        </dialog>
      )}
    </div>
  );
}
