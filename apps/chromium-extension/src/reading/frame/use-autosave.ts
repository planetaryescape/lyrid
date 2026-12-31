import { useCallback, useEffect, useRef, useState } from "react";
import {
  clearDraft,
  clearSavedDraft,
  type Draft,
  newNoteKey,
  readDraft,
  writeDraft,
} from "./drafts";

export type SaveState = "idle" | "saving" | "saved" | "error";

export const saveLabel = (state: SaveState) =>
  state === "saving" ? "Saving…" : state === "saved" ? "Saved" : "";

export function useAutosave({
  articleId,
  place,
  body,
  noteKey,
  reopened,
  failure,
  save,
  onDirty,
  onFailedAfterClose,
}: {
  articleId: string;
  place: string;
  body: string;
  noteKey?: string;
  reopened?: string;
  failure?: string | null;
  save: (text: string, key: string) => Promise<void>;
  onDirty?: (dirty: boolean) => void;
  onFailedAfterClose?: (draft: Draft, message: string) => void;
}) {
  const [value, setValue] = useState(reopened ?? body);
  const [savedBody, setSavedBody] = useState(body);
  const [state, setState] = useState<SaveState>(failure ? "error" : "idle");
  const [error, setError] = useState<string | null>(failure ?? null);

  const text = useRef(value);
  const saved = useRef(body);
  const key = useRef("");
  key.current ||= noteKey ?? newNoteKey();
  const pending = useRef(0);
  const typed = useRef(reopened !== undefined);
  const dropped = useRef(false);
  const mounted = useRef(true);
  const timer = useRef(0);
  const chain = useRef<Promise<void>>(Promise.resolve());
  const firstPlace = useRef(place).current;
  const latest = useRef({ articleId, place, save, onFailedAfterClose });
  latest.current = { articleId, place, save, onFailedAfterClose };

  useEffect(() => {
    let active = true;
    void readDraft(articleId, firstPlace).then((draft) => {
      if (!active || !draft || typed.current) return;
      key.current = draft.key;
      text.current = draft.text;
      setValue(draft.text);
    });
    return () => {
      active = false;
    };
  }, [articleId, firstPlace]);

  useEffect(() => {
    onDirty?.(value.trim() !== savedBody.trim());
  }, [onDirty, savedBody, value]);

  const flush = useCallback(() => {
    window.clearTimeout(timer.current);
    const wanted = text.current.trim();
    if (
      dropped.current ||
      !wanted ||
      (!pending.current && wanted === saved.current.trim())
    )
      return;
    if (mounted.current) {
      setState("saving");
      setError(null);
    }
    pending.current++;
    const store = async () => {
      const next = text.current.trim() || wanted;
      if (dropped.current) return;
      const draft = { text: next, key: key.current };
      if (!typed.current) {
        const { articleId } = latest.current;
        const kept = await readDraft(articleId, firstPlace);
        if (kept?.key !== draft.key || kept.text.trim() !== next) {
          if (mounted.current) setState("idle");
          return;
        }
      }
      try {
        if (next !== saved.current.trim())
          await latest.current.save(next, draft.key);
        saved.current = next;
        const settled = text.current.trim() === next;
        if (settled) {
          const { articleId, place } = latest.current;
          void clearSavedDraft(articleId, firstPlace, draft);
          if (place !== firstPlace)
            void clearSavedDraft(articleId, place, draft);
        }
        if (!mounted.current) return;
        setSavedBody(next);
        setState(settled ? "saved" : "saving");
        setError(null);
      } catch (reason) {
        const message =
          reason instanceof Error
            ? reason.message
            : "Could not save your note.";
        draft.text = text.current || next;
        void writeDraft(latest.current.articleId, latest.current.place, draft);
        if (mounted.current) {
          setState("error");
          setError(message);
        } else latest.current.onFailedAfterClose?.(draft, message);
      }
    };
    chain.current = chain.current.then(store).finally(() => {
      pending.current--;
    });
  }, [firstPlace]);

  useEffect(() => {
    mounted.current = true;
    window.addEventListener("pagehide", flush);
    return () => {
      mounted.current = false;
      window.removeEventListener("pagehide", flush);
      flush();
    };
  }, [flush]);

  const change = (next: string) => {
    typed.current = true;
    text.current = next;
    setValue(next);
    setError(null);
    setState((current) => (current === "saving" ? current : "idle"));
    void writeDraft(articleId, place, { text: next, key: key.current });
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(flush, 700);
  };

  const drop = () => {
    dropped.current = true;
    window.clearTimeout(timer.current);
    void clearDraft(articleId, place);
  };

  return { value, state, error, change, flush, drop };
}
