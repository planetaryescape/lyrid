"use client";
import { useEffect, useRef, useState } from "react";
import { type CopiedSource, copyMarginNote } from "./margin-copy";

export function useCopyMarginNote(
  note: { _id: string; anchorText: string; content: string } | null,
  source?: CopiedSource,
) {
  const [state, setState] = useState<{ id: string; failed: boolean } | null>(
    null,
  );
  const timerRef = useRef<number | null>(null);
  const clearTimer = () => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  };
  useEffect(
    () => () => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
        timerRef.current = null;
      }
    },
    [],
  );
  const current = note && state?.id === note._id ? state : null;

  const copy = async () => {
    if (!note) return;
    const id = note._id;
    clearTimer();
    const done = (failed: boolean) => {
      clearTimer();
      setState({ id, failed });
      if (!failed) {
        timerRef.current = window.setTimeout(() => {
          timerRef.current = null;
          setState((now) => (now?.id === id && !now.failed ? null : now));
        }, 1500);
      }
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
