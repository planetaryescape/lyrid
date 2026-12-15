"use client";
import { useState } from "react";
import { type CopiedSource, copyMarginNote } from "./margin-copy";

export function useCopyMarginNote(
  note: { _id: string; anchorText: string; content: string } | null,
  source?: CopiedSource,
) {
  const [state, setState] = useState<{ id: string; failed: boolean } | null>(
    null,
  );
  const current = note && state?.id === note._id ? state : null;

  const copy = async () => {
    if (!note) return;
    const id = note._id;
    const done = (failed: boolean) => {
      setState({ id, failed });
      window.setTimeout(
        () => setState((now) => (now?.id === id ? null : now)),
        1500,
      );
    };
    try {
      await copyMarginNote(note, source);
      done(false);
    } catch {
      done(true);
    }
  };

  return {
    copied: Boolean(current && !current.failed),
    copyFailed: Boolean(current?.failed),
    copy,
  };
}
