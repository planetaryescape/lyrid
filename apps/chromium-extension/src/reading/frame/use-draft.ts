import { useState, useSyncExternalStore } from "react";
import {
  clearSavedDraft,
  type Draft,
  newDraft,
  readDraft,
  type StoredNote,
  writeDraft,
} from "./drafts";

export type SendNote = (draft: Draft) => Promise<StoredNote | null>;

const boxes = new Map<string, DraftBox>();

function boxFor(articleId: string, place: string) {
  const id = `${articleId}:${place}`;
  const box = boxes.get(id) ?? new DraftBox(articleId, place);
  boxes.set(id, box);
  return box;
}

class DraftBox {
  private draft = newDraft();
  private typed = false;
  private snapshot = { value: "", sending: false, error: "" };
  private readonly listeners = new Set<() => void>();

  constructor(
    private readonly articleId: string,
    private readonly place: string,
  ) {
    void readDraft(articleId, place).then((saved) => {
      if (!saved || this.typed) return;
      this.draft = saved;
      this.publish();
    });
  }

  readonly subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  };
  readonly read = () => this.snapshot;

  private publish(sending = false, error = "") {
    this.snapshot = { value: this.draft.text, sending, error };
    for (const listener of this.listeners) listener();
  }

  private keep() {
    void writeDraft(this.articleId, this.place, this.draft);
  }

  readonly update = (text: string) => {
    this.typed = true;
    this.draft = text ? { ...this.draft, text } : newDraft();
    this.publish(this.snapshot.sending);
    this.keep();
  };

  readonly clear = () => {
    void clearSavedDraft(this.articleId, this.place, this.draft);
    this.draft = newDraft();
    this.publish();
  };

  readonly send = async (
    store: SendNote,
    onFailedAfterClose: (message: string) => void,
  ) => {
    if (this.snapshot.sending || !this.draft.text.trim()) return false;
    this.publish(true);
    try {
      let stored: StoredNote | null = null;
      while (!stored) {
        const tried = { ...this.draft, text: this.draft.text.trim() };
        this.draft = { ...this.draft, sent: [...tried.sent, tried.text] };
        this.keep();
        stored = await store(tried);
        if (!stored) this.draft = { ...newDraft(), text: this.draft.text };
      }
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "Could not save your note.";
      this.publish(false, message);
      if (!this.listeners.size) onFailedAfterClose(message);
      return false;
    }
    this.clear();
    return true;
  };
}

export function useDraft(articleId: string, place: string) {
  const [box] = useState(() => boxFor(articleId, place));
  const { value, sending, error } = useSyncExternalStore(
    box.subscribe,
    box.read,
  );
  const { update, clear, send } = box;
  return { value, sending, error, update, clear, send };
}
