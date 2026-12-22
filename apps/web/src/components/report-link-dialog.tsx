"use client";
import { api } from "@lyrid/backend/convex/_generated/api";
import { useMutation } from "convex/react";
import type { FunctionArgs } from "convex/server";
import { type RefObject, useId, useRef, useState } from "react";
import { failureSentence } from "@/lib/failure-copy";
import { reportReasons } from "@/lib/report-reasons";
import { useModalDialog } from "@/lib/use-modal-dialog";
import {
  fieldControl,
  primaryControl,
  quietControl,
} from "./settings-controls";

type Reason = FunctionArgs<typeof api.shares.report>["reason"];

export function ReportLinkDialog({
  token,
  returnFocus,
  onClose,
}: {
  token: string;
  returnFocus?: RefObject<HTMLElement | null>;
  onClose: () => void;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const report = useMutation(api.shares.report);
  const [reason, setReason] = useState<Reason>("copyright");
  const [detail, setDetail] = useState("");
  const [state, setState] = useState<"writing" | "sending" | "sent">("writing");
  const [error, setError] = useState("");
  useModalDialog(dialogRef, true, returnFocus);

  const send = async () => {
    setState("sending");
    setError("");
    try {
      await report({ token, reason, detail });
      setState("sent");
    } catch (failure) {
      setError(
        failureSentence(failure, "Couldn’t send the report. Try again."),
      );
      setState("writing");
    }
  };

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby={titleId}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      className="m-auto w-[calc(100%-2rem)] max-w-md rounded-lg bg-[var(--reader-surface)] p-6 font-sans text-sm text-[var(--reader-fg)] ring-1 ring-[var(--reader-border)] backdrop:bg-black/40"
    >
      <h2 id={titleId} className="font-serif text-[22px] leading-snug">
        Report this page
      </h2>
      {state === "sent" ? (
        <p role="status" className="mt-3 text-[var(--reader-fg-soft)]">
          Your report was sent. The person who runs this site can take the page
          down.
        </p>
      ) : (
        <form
          id={`${titleId}-form`}
          onSubmit={(event) => {
            event.preventDefault();
            void send();
          }}
        >
          <fieldset className="mt-4" disabled={state === "sending"}>
            <legend className="mb-1 font-medium">What is wrong?</legend>
            {reportReasons.map(({ id, label }) => (
              <label
                key={id}
                className="flex min-h-11 cursor-pointer items-center gap-3"
              >
                <input
                  type="radio"
                  name="report-reason"
                  value={id}
                  checked={id === reason}
                  onChange={() => setReason(id)}
                  className="accent-[var(--reader-fg)]"
                />
                {label}
              </label>
            ))}
            <label className="mt-3 block">
              <span className="font-medium">Details</span>
              <span className="block text-[var(--reader-muted)]">
                Add an email address if you want an answer.
              </span>
              <textarea
                value={detail}
                maxLength={1000}
                rows={3}
                onChange={(event) => setDetail(event.target.value)}
                className={`${fieldControl} mt-2 py-2`}
              />
            </label>
          </fieldset>
        </form>
      )}
      <div className="mt-5 flex flex-wrap gap-2">
        {state !== "sent" && (
          <button
            type="submit"
            form={`${titleId}-form`}
            className={primaryControl}
            disabled={state === "sending"}
          >
            {state === "sending" ? "Sending…" : "Send report"}
          </button>
        )}
        <button type="button" className={quietControl} onClick={onClose}>
          Close
        </button>
      </div>
      {error && (
        <p role="alert" className="mt-3 text-[var(--danger)]">
          {error}
        </p>
      )}
    </dialog>
  );
}
