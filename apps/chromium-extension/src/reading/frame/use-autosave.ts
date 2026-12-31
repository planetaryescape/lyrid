import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import {
  changeFor,
  clearDraft,
  clearSavedDraft,
  type Draft,
  newDraft,
  readDraft,
  type StoredNote,
  writeDraft,
} from "./drafts";

export type SaveState = "idle" | "saving" | "saved" | "error";

export const saveLabel = (state: SaveState) =>
  state === "saving" ? "Saving…" : state === "saved" ? "Saved" : "";

interface NoteEditor {
  create?: (draft: Draft) => Promise<StoredNote | null>;
  update: (noteId: string, text: string) => Promise<void>;
  onCreated?: (noteId: string) => void;
  onFailedAfterClose?: (noteId: string | null, message: string) => void;
}

export const editPlace = (noteId: string) => `note:edit:${noteId}`;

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

export const saveFailed = (articleId: string, place: string) =>
  savers.get(`${articleId}:${place}`)?.read().state === "error";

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
  private key = newDraft().key;
  private typed = false;
  private sent: Draft["sent"] = [];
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
      this.sent = draft.sent;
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
      this.settle();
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
    if (!next) return;
    if (next === this.saved) {
      if (this.typed) void clearDraft(this.articleId, this.place);
      return;
    }
    void this.run();
  };

  readonly settle = () => {
    if (this.state !== "error") this.flush();
  };

  private async run() {
    this.running = true;
    do {
      this.again = false;
      const next = this.text.trim();
      if (!next || next === this.saved) break;
      this.publish("saving", null);
      if (!this.typed) {
        const draft = await readDraft(this.articleId, this.place);
        if (draft?.key !== this.key || draft.text.trim() !== next) break;
      }
      try {
        this.saved = await this.store(next);
        this.error = null;
        if (this.text.trim() === next)
          void clearSavedDraft(this.articleId, this.place, {
            text: next,
            key: this.key,
          });
      } catch (reason) {
        this.saved = null;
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
    if (!this.noteId) {
      const create = this.editor?.current.create;
      if (!create) return text;
      const stored = await this.create(text, create);
      if (stored !== null) return stored;
    }
    if (this.noteId) await this.editor?.current.update(this.noteId, text);
    return text;
  }

  private async create(
    text: string,
    create: NonNullable<NoteEditor["create"]>,
  ): Promise<string | null> {
    for (;;) {
      const draft = { text, key: this.key, sent: this.sent };
      this.sent = [...draft.sent, text];
      this.keepDraft();
      const note = await create(draft);
      if (note) {
        const openElsewhere = savers.has(
          `${this.articleId}:${editPlace(note.id)}`,
        );
        if (openElsewhere && note.body === text) return text;
        const change = changeFor(draft, note.body);
        const typedOn = this.text.trim() !== text;
        if (
          !openElsewhere &&
          (change === "update" ||
            note.body === text ||
            (change === "none" && !typedOn))
        ) {
          if (change === "none" && !typedOn) this.text = note.body;
          this.own(note);
          return change === "update" ? null : note.body;
        }
      }
      this.key = newDraft().key;
      this.sent = [];
    }
  }

  private own({ id: noteId, body }: StoredNote) {
    const { articleId, place, key, text } = this;
    if (savers.get(`${articleId}:${place}`) === this)
      savers.delete(`${articleId}:${place}`);
    this.noteId = noteId;
    this.place = editPlace(noteId);
    savers.set(`${articleId}:${this.place}`, this);
    if (text.trim() !== body) this.keepDraft();
    void clearSavedDraft(articleId, place, { key });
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
  const { flush, settle } = saver;
  return { value, state, error, change, flush, settle };
}
