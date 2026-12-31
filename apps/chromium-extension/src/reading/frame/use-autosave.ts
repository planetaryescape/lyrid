import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import {
  clearDraft,
  clearSavedDraft,
  newNoteKey,
  readDraft,
  writeDraft,
} from "./drafts";

export type SaveState = "idle" | "saving" | "saved" | "error";

export const saveLabel = (state: SaveState) =>
  state === "saving" ? "Saving…" : state === "saved" ? "Saved" : "";

interface NoteEditor {
  create?: (text: string, key: string, retried: boolean) => Promise<string>;
  update: (noteId: string, text: string) => Promise<void>;
  onCreated?: (noteId: string) => void;
  onFailedAfterClose?: (noteId: string | null, message: string) => void;
}

const editPlace = (noteId: string) => `note:edit:${noteId}`;

const savers = new Map<string, NoteSaver>();

export function saverFor(
  articleId: string,
  place: string,
  noteId: string | null,
  body: string,
) {
  const id = `${articleId}:${place}`;
  const saver = savers.get(id) ?? new NoteSaver(articleId, place, noteId, body);
  savers.set(id, saver);
  return saver;
}

class NoteSaver {
  private text: string;
  private saved: string | null;
  private state: SaveState = "idle";
  private error: string | null = null;
  private snapshot: {
    value: string;
    state: SaveState;
    error: string | null;
    dirty: boolean;
  };
  private key = newNoteKey();
  private typed = false;
  private sent = false;
  private dropped = false;
  private running = false;
  private again = false;
  private timer?: ReturnType<typeof setTimeout>;
  private editor?: { current: NoteEditor };
  private readonly editors = new Set<{ current: NoteEditor }>();
  private readonly listeners = new Set<() => void>();

  constructor(
    private readonly articleId: string,
    private place: string,
    private noteId: string | null,
    body: string,
  ) {
    this.text = body;
    this.saved = body.trim();
    this.snapshot = { value: body, state: "idle", error: null, dirty: false };
    void readDraft(articleId, place).then((draft) => {
      if (!draft || this.typed) return;
      this.key = draft.key;
      this.sent = draft.sent === true;
      this.text = draft.text;
      this.publish();
    });
  }

  readonly subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  };
  readonly read = () => this.snapshot;

  private publish(state = this.state, error = this.error) {
    this.state = state;
    this.error = error;
    this.snapshot = {
      value: this.text,
      state,
      error,
      dirty: this.text.trim() !== this.saved,
    };
    for (const listener of this.listeners) listener();
  }

  attach(editor: { current: NoteEditor }) {
    this.editors.add(editor);
    this.editor = editor;
    savers.set(`${this.articleId}:${this.place}`, this);
    return () => {
      this.editors.delete(editor);
      this.flush();
      this.release();
    };
  }

  private release() {
    const id = `${this.articleId}:${this.place}`;
    if (
      !this.editors.size &&
      !this.running &&
      this.state !== "error" &&
      savers.get(id) === this
    )
      savers.delete(id);
  }

  change(text: string) {
    this.typed = true;
    this.text = text;
    this.publish(this.running ? "saving" : "idle", null);
    this.keepDraft();
    clearTimeout(this.timer);
    this.timer = setTimeout(this.flush, 700);
  }

  readonly flush = () => {
    clearTimeout(this.timer);
    if (this.running) {
      this.again = true;
      return;
    }
    const next = this.text.trim();
    if (this.dropped || !next) return;
    if (next === this.saved) {
      if (this.typed) void clearDraft(this.articleId, this.place);
      return;
    }
    void this.run();
  };

  private async run() {
    this.running = true;
    do {
      this.again = false;
      const next = this.text.trim();
      if (this.dropped || !next || next === this.saved) break;
      this.publish("saving", null);
      if (!this.typed) {
        const draft = await readDraft(this.articleId, this.place);
        if (draft?.key !== this.key || draft.text.trim() !== next) break;
      }
      try {
        await this.store(next);
        this.saved = next;
        this.error = null;
        if (this.text.trim() === next)
          void clearSavedDraft(this.articleId, this.place, {
            text: next,
            key: this.key,
          });
      } catch (reason) {
        this.saved = null;
        this.sent = true;
        if (this.again) continue;
        this.fail(
          reason instanceof Error
            ? reason.message
            : "Could not save your note.",
        );
      }
    } while (this.again);
    this.running = false;
    if (this.state !== "error") {
      const text = this.text.trim();
      const waiting = text && text !== this.saved && this.typed;
      this.publish(waiting ? "saving" : text && this.typed ? "saved" : "idle");
    }
    this.release();
  }

  private async store(text: string) {
    const editor = this.editor?.current;
    if (!editor) return;
    if (this.noteId) return editor.update(this.noteId, text);
    if (!editor.create) return;
    const noteId = await editor.create(text, this.key, this.sent);
    const { articleId, place, key } = this;
    if (savers.get(`${articleId}:${place}`) === this)
      savers.delete(`${articleId}:${place}`);
    this.noteId = noteId;
    this.place = editPlace(noteId);
    savers.set(`${articleId}:${this.place}`, this);
    if (this.text.trim() !== text) this.keepDraft();
    void readDraft(articleId, place).then((draft) => {
      if (draft?.key === key) void clearDraft(articleId, place);
    });
    for (const open of this.editors) open.current.onCreated?.(noteId);
  }

  private keepDraft() {
    const { articleId, place, text, key, sent } = this;
    void writeDraft(articleId, place, { text, key, sent });
  }

  private fail(message: string) {
    this.keepDraft();
    this.publish("error", message);
    if (!this.editors.size)
      this.editor?.current.onFailedAfterClose?.(this.noteId, message);
  }

  readonly drop = () => {
    this.dropped = true;
    clearTimeout(this.timer);
    savers.delete(`${this.articleId}:${this.place}`);
    void clearDraft(this.articleId, this.place);
  };
}

export function useAutosave({
  articleId,
  noteId,
  place = noteId ? editPlace(noteId) : "note:new",
  body = "",
  onDirty,
  ...editor
}: NoteEditor & {
  articleId: string;
  noteId: string | null;
  place?: string;
  body?: string;
  onDirty?: (dirty: boolean) => void;
}) {
  const [saver] = useState(() => saverFor(articleId, place, noteId, body));
  const { value, state, error, dirty } = useSyncExternalStore(
    saver.subscribe,
    saver.read,
  );
  const latest = useRef<NoteEditor>(editor);
  latest.current = editor;

  useEffect(() => {
    onDirty?.(dirty);
  }, [dirty, onDirty]);

  useEffect(() => {
    const detach = saver.attach(latest);
    window.addEventListener("pagehide", saver.flush);
    return () => {
      window.removeEventListener("pagehide", saver.flush);
      detach();
    };
  }, [saver]);

  const change = useCallback((text: string) => saver.change(text), [saver]);
  return { value, state, error, change, flush: saver.flush, drop: saver.drop };
}
