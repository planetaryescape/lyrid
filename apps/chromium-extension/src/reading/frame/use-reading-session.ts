import type {
  KeptAnswer,
  MarginNote,
  Reading,
  ReadingNote,
} from "@lyrid/capture/reading";
import { useCallback, useEffect, useRef, useState } from "react";
import type {
  LivePassage,
  PanelTab,
  PassageAction,
  ReadingSession,
  RestoreAccessReply,
  SessionReply,
  Surface,
  ToFrame,
  ToPage,
  View,
} from "../bridge";
import {
  createPassageNote,
  createReadingNote,
  deleteReadingNote,
  fetchReading,
  keepItem,
  patchMarginNote,
  ReadingApiError,
  removeKept,
  requestWork,
  updateReadingNote,
} from "./api";
import { sendToPage, subscribeBridge } from "./bridge-client";
import { changeFor, type Draft, type StoredNote } from "./drafts";
import { buildAnchoredItems, channelName, type FrameSyncMessage } from "./sync";
import { answerKey, keptFor } from "./use-keeper";
import { onWriting, writingElsewhere } from "./writes";

export type FrameGate =
  | { kind: "waiting" }
  | { kind: "loading" }
  | { kind: "ready"; session: ReadingSession }
  | {
      kind: "needs_access";
      message: string;
      accountUrl?: string;
      restoring: boolean;
    }
  | { kind: "inactive"; message: string }
  | { kind: "error"; message: string; readUrl?: string };

export interface UndoItem {
  id: string;
  label: string;
  top?: number;
  isError?: boolean;
  onUndo?: () => void;
  onDismiss?: () => void;
}

const DEFAULT_SURFACE: Surface = {
  theme: "light",
  layout: "gutter",
  width: 320,
  contentBottom: 2000,
  blocked: [],
  plate: false,
  viewportHeight: 900,
};

export function useReadingSession(view: View, hashKey: string) {
  const [gate, setGate] = useState<FrameGate>({ kind: "waiting" });
  const [surface, setSurface] = useState<Surface>(DEFAULT_SURFACE);
  const [reading, setReading] = useState<Reading | null>(null);
  const [tops, setTops] = useState<Record<string, number | null>>({});
  const [activeTab, setActiveTab] = useState<PanelTab>("summary");
  const [visible, setVisible] = useState(true);
  const [pollTimedOut, setPollTimedOut] = useState(false);
  const [pollTick, setPollTick] = useState(0);
  const [statusTop, setStatusTop] = useState(0);
  const [announcement, setAnnouncement] = useState("");
  const [undo, setUndo] = useState<UndoItem | null>(null);
  const [openRequest, setOpenRequest] = useState<{
    seq: number;
    id: string;
  } | null>(null);
  const [startRequest, setStartRequest] = useState<{
    seq: number;
    action: PassageAction;
    live: LivePassage;
  } | null>(null);

  const channelRef = useRef<BroadcastChannel | null>(null);
  const readingRef = useRef<Reading | null>(null);
  readingRef.current = reading;
  const sessionRef = useRef<ReadingSession | null>(null);
  sessionRef.current = gate.kind === "ready" ? gate.session : null;
  const topsRef = useRef(tops);
  topsRef.current = tops;
  const undoTimer = useRef<number | null>(null);
  const pendingDelete = useRef<{
    session: ReadingSession;
    note: ReadingNote;
    top?: number;
    timer: number;
  } | null>(null);
  const pendingDeleteIds = useRef(new Set<string>());
  const pendingRequestRef = useRef<
    | { kind: "open"; id: string }
    | { kind: "start"; action: PassageAction; live: LivePassage }
    | null
  >(null);
  const deferredMarginSentRef = useRef<string | null>(null);
  const lastAnchors = useRef("");
  const pollStart = useRef<number | null>(null);
  const seq = useRef(0);

  const postToPage = useCallback((m: ToPage) => sendToPage(m), []);
  const announce = useCallback((text: string) => {
    setAnnouncement("");
    requestAnimationFrame(() => setAnnouncement(text));
  }, []);
  const broadcast = useCallback((m: FrameSyncMessage) => {
    const ch = channelRef.current;
    if (!ch) return;
    try {
      ch.postMessage(m);
    } catch {
      channelRef.current = null;
    }
  }, []);

  const stripPendingDeletes = useCallback((next: Reading): Reading => {
    if (pendingDeleteIds.current.size === 0) return next;
    return {
      ...next,
      notes: next.notes.filter((n) => !pendingDeleteIds.current.has(n.id)),
    };
  }, []);

  const markDeleting = useCallback(
    (noteId: string, on: boolean) => {
      if (on) pendingDeleteIds.current.add(noteId);
      else pendingDeleteIds.current.delete(noteId);
      broadcast({ type: "deleting", noteId, on });
    },
    [broadcast],
  );

  const commit = useCallback(
    (next: Reading, send = true) => {
      const cleaned = stripPendingDeletes(next);
      readingRef.current = cleaned;
      setReading(cleaned);
      if (send) broadcast({ type: "reading", reading: cleaned });
    },
    [broadcast, stripPendingDeletes],
  );

  const updateReading = useCallback(
    (fn: (r: Reading) => Reading) => {
      if (readingRef.current) commit(fn(readingRef.current));
    },
    [commit],
  );

  const clearUndo = useCallback(() => {
    if (undoTimer.current !== null) {
      window.clearTimeout(undoTimer.current);
      undoTimer.current = null;
    }
    setUndo(null);
  }, []);

  const showUndo = useCallback(
    (label: string, onUndo: () => void, top?: number) => {
      if (undoTimer.current !== null) window.clearTimeout(undoTimer.current);
      const id = `${Date.now()}-${Math.random()}`;
      setUndo({ id, label, top, onUndo });
      undoTimer.current = window.setTimeout(() => {
        undoTimer.current = null;
        setUndo((c) => (c?.id === id ? null : c));
      }, 6_000);
    },
    [],
  );

  const showNotice = useCallback((label: string, top?: number) => {
    const show = () => {
      if (pendingDelete.current) {
        window.setTimeout(show, 1_000);
        return;
      }
      if (undoTimer.current !== null) window.clearTimeout(undoTimer.current);
      const id = `${Date.now()}-${Math.random()}`;
      setUndo({
        id,
        label,
        top,
        isError: true,
        onDismiss: () => setUndo((c) => (c?.id === id ? null : c)),
      });
      undoTimer.current = window.setTimeout(() => {
        undoTimer.current = null;
        setUndo((c) => (c?.id === id ? null : c));
      }, 8_000);
    };
    show();
  }, []);

  const executePendingDelete = useCallback(
    (keepalive: boolean) => {
      const p = pendingDelete.current;
      if (!p) return;
      pendingDelete.current = null;
      window.clearTimeout(p.timer);
      const remove = () =>
        deleteReadingNote(p.session, p.note.id).catch((err) => {
          if (!(err instanceof ReadingApiError && err.code === "not_found"))
            throw err;
        });
      const removeAgain = () =>
        new Promise((next) => window.setTimeout(next, 3_000)).then(remove);
      void (keepalive ? remove() : remove().catch(removeAgain)).catch((err) => {
        markDeleting(p.note.id, false);
        if (keepalive) return;
        updateReading((r) =>
          r.notes.some((n) => n.id === p.note.id)
            ? r
            : { ...r, notes: [p.note, ...r.notes] },
        );
        showNotice(
          err instanceof Error ? err.message : "Could not delete that note.",
          p.top,
        );
      });
    },
    [markDeleting, showNotice, updateReading],
  );

  useEffect(() => {
    const onUnload = () => executePendingDelete(true);
    window.addEventListener("pagehide", onUnload);
    return () => {
      window.removeEventListener("pagehide", onUnload);
      executePendingDelete(true);
      if (undoTimer.current !== null) window.clearTimeout(undoTimer.current);
    };
  }, [executePendingDelete]);

  const handleApiError = useCallback((error: unknown, readUrl?: string) => {
    if (error instanceof ReadingApiError && error.status === 401) {
      readingRef.current = null;
      setReading(null);
      setGate({
        kind: "inactive",
        message:
          "This browser is no longer connected to Lyrid. Click Lyrid to connect it again.",
      });
      return true;
    }
    if (
      error instanceof ReadingApiError &&
      error.code === "reading_access_needed"
    ) {
      setGate({
        kind: "needs_access",
        message: "Lyrid needs your permission to show notes and answers here.",
        restoring: false,
      });
      return true;
    }
    if (error instanceof ReadingApiError && error.status === 422) {
      setGate({ kind: "error", message: error.message, readUrl });
      return true;
    }
    return false;
  }, []);

  const replayPending = useCallback(() => {
    const pending = pendingRequestRef.current;
    if (!pending) return;
    pendingRequestRef.current = null;
    if (pending.kind === "open") {
      setOpenRequest({ seq: ++seq.current, id: pending.id });
    } else {
      setStartRequest({
        seq: ++seq.current,
        action: pending.action,
        live: pending.live,
      });
    }
  }, []);

  const loadReading = useCallback(
    async (session: ReadingSession, silent = false) => {
      try {
        const prev = readingRef.current;
        const fresh = await fetchReading(session);
        commit(fresh);
        if (
          prev?.summary.status === "writing" &&
          fresh.summary.status === "ready"
        ) {
          announce("Summary ready");
        }
        if (
          prev?.margin.status === "writing" &&
          fresh.margin.status === "ready"
        ) {
          announce("Margin notes ready");
        }
        if (
          fresh.summary.status !== "writing" &&
          fresh.margin.status !== "writing" &&
          !fresh.margin.settling
        ) {
          pollStart.current = null;
          setPollTimedOut(false);
        }
        replayPending();
      } catch (error) {
        if (handleApiError(error, session.readUrl)) return;
        if (!silent && !readingRef.current) {
          setGate({
            kind: "error",
            message:
              error instanceof Error
                ? error.message
                : "Could not load reading tools for this page.",
            readUrl: session.readUrl,
          });
        }
      }
    },
    [announce, commit, handleApiError, replayPending],
  );

  const granted = useRef<ReadingSession | null>(null);
  const requestSession = useCallback(async () => {
    setGate({ kind: "loading" });
    try {
      const reply = (await chrome.runtime.sendMessage({
        type: "readingSession",
        key: hashKey,
      })) as SessionReply | undefined;
      if (!reply?.ok) {
        setGate({
          kind: "inactive",
          message: "Click Lyrid to work on this page again.",
        });
        return;
      }
      granted.current = reply.session;
      setGate({ kind: "ready", session: reply.session });
      await loadReading(reply.session);
    } catch {
      setGate({
        kind: "inactive",
        message: "Click Lyrid to work on this page again.",
      });
    }
  }, [hashKey, loadReading]);

  const restoreAccess = useCallback(async () => {
    setGate((p) => (p.kind === "needs_access" ? { ...p, restoring: true } : p));
    try {
      const reply = (await chrome.runtime.sendMessage({
        type: "restoreReadingAccess",
      })) as RestoreAccessReply | undefined;
      if (reply?.ok) {
        await requestSession();
        return;
      }
      setGate({
        kind: "needs_access",
        message:
          reply?.message ??
          "Sign in to Lyrid to allow notes and answers on this page.",
        accountUrl: reply?.accountUrl,
        restoring: false,
      });
    } catch {
      setGate({
        kind: "needs_access",
        message: "Could not restore access right now. Try again.",
        restoring: false,
      });
    }
  }, [requestSession]);

  const connected = useRef(false);
  useEffect(
    () =>
      subscribeBridge(
        () => {
          if (connected.current) return;
          connected.current = true;
          void requestSession();
        },
        (msg: ToFrame) => {
          if (msg.type === "surface") setSurface(msg.surface);
          else if (msg.type === "placed") {
            setTops(msg.tops);
            if (view === "margin") broadcast({ type: "tops", tops: msg.tops });
          } else if (msg.type === "open") {
            const top = topsRef.current[msg.id];
            if (typeof top === "number")
              setStatusTop(Math.max(0, Math.round(top)));
            if (!sessionRef.current || !readingRef.current) {
              pendingRequestRef.current = { kind: "open", id: msg.id };
            } else {
              setOpenRequest({ seq: ++seq.current, id: msg.id });
            }
          } else if (msg.type === "start") {
            setStatusTop(Math.max(0, Math.round(msg.live.top)));
            if (!sessionRef.current || !readingRef.current) {
              pendingRequestRef.current = {
                kind: "start",
                action: msg.action,
                live: msg.live,
              };
            } else {
              setStartRequest({
                seq: ++seq.current,
                action: msg.action,
                live: msg.live,
              });
            }
          } else if (msg.type === "showTab") {
            if (msg.tab) setActiveTab(msg.tab);
          } else if (msg.type === "escape")
            window.dispatchEvent(
              new KeyboardEvent("keydown", { key: "Escape" }),
            );
          else if (msg.type === "refresh" && sessionRef.current) {
            void loadReading(sessionRef.current, true);
          } else if (msg.type === "shown") setVisible(true);
          else if (msg.type === "hidden") setVisible(false);
        },
      ),
    [broadcast, loadReading, requestSession, view],
  );

  useEffect(() => {
    const fn = () => setVisible(document.visibilityState !== "hidden");
    document.addEventListener("visibilitychange", fn);
    return () => document.removeEventListener("visibilitychange", fn);
  }, []);

  const readySession = gate.kind === "ready" ? gate.session : null;
  const articleId = readySession?.articleId ?? null;
  const tabId = (readySession as (ReadingSession & { tabId?: number }) | null)
    ?.tabId;

  useEffect(() => {
    if (!articleId || typeof BroadcastChannel === "undefined") return;
    const ch = new BroadcastChannel(channelName(articleId, tabId));
    channelRef.current = ch;
    onWriting((busy) => broadcast({ type: "writing", busy }));
    ch.onmessage = (e: MessageEvent<FrameSyncMessage>) => {
      const m = e.data;
      if (!m || typeof m !== "object") return;
      if (m.type === "reading") commit(m.reading, false);
      else if (m.type === "saved") {
        const deleted = pendingDelete.current;
        if (deleted?.note.id === m.note.id) deleted.note = m.note;
      } else if (m.type === "deleting") {
        if (m.on) pendingDeleteIds.current.add(m.noteId);
        else pendingDeleteIds.current.delete(m.noteId);
        if (pendingDelete.current?.note.id === m.noteId) {
          window.clearTimeout(pendingDelete.current.timer);
          pendingDelete.current = null;
          clearUndo();
        }
        if (m.on && readingRef.current) commit(readingRef.current, false);
      } else if (m.type === "joined") {
        for (const noteId of pendingDeleteIds.current)
          broadcast({ type: "deleting", noteId, on: true });
      } else if (m.type === "writing") writingElsewhere(m.busy);
      else if (m.type === "tops" && view !== "margin") setTops(m.tops);
      else if (m.type === "open" && view === "margin") {
        setOpenRequest({ seq: ++seq.current, id: m.id });
      } else if (m.type === "refetch" && sessionRef.current) {
        void loadReading(sessionRef.current, true);
      }
    };
    broadcast({ type: "joined" });
    return () => {
      ch.close();
      if (channelRef.current === ch) channelRef.current = null;
    };
  }, [articleId, broadcast, clearUndo, commit, loadReading, tabId, view]);

  useEffect(() => {
    if (view !== "margin" || !reading) return;
    const items = buildAnchoredItems(reading);
    const json = JSON.stringify(items);
    if (json !== lastAnchors.current) {
      lastAnchors.current = json;
      postToPage({ type: "anchors", items });
    }
  }, [postToPage, reading, view]);

  useEffect(() => {
    if (
      view !== "margin" ||
      !readySession ||
      !reading ||
      !reading.answers.available ||
      reading.margin.status !== "none"
    ) {
      return;
    }
    if (deferredMarginSentRef.current === readySession.articleId) return;
    deferredMarginSentRef.current = readySession.articleId;
    void requestWork(readySession, "margin", { ifDeferred: true })
      .then((res) => {
        if (res.status === "writing") {
          pollStart.current = Date.now();
          setPollTimedOut(false);
          updateReading((r) =>
            r.margin.status === "none"
              ? { ...r, margin: { ...r.margin, status: "writing" } }
              : r,
          );
        } else if (res.status !== "none") {
          void loadReading(readySession, true);
        }
      })
      .catch((error) => {
        handleApiError(error, readySession.readUrl);
      });
  }, [handleApiError, loadReading, reading, readySession, updateReading, view]);

  const isWriting =
    reading?.summary.status === "writing" ||
    reading?.margin.status === "writing" ||
    (view === "margin" && reading?.margin.settling === true);
  useEffect(() => {
    void pollTick;
    if (!isWriting || !visible || pollTimedOut || !readySession) return;
    if (pollStart.current === null) pollStart.current = Date.now();
    const elapsed = Date.now() - pollStart.current;
    if (elapsed >= 300_000) {
      setPollTimedOut(true);
      return;
    }
    let cancelled = false;
    const timer = window.setTimeout(
      () => {
        void loadReading(readySession, true).finally(() => {
          if (!cancelled) setPollTick((t) => t + 1);
        });
      },
      elapsed >= 30_000 ? 6_000 : 3_000,
    );
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [isWriting, loadReading, pollTick, pollTimedOut, readySession, visible]);

  const retryPolling = useCallback(() => {
    if (!readySession) return;
    pollStart.current = Date.now();
    setPollTimedOut(false);
    void loadReading(readySession, true).finally(() =>
      setPollTick((t) => t + 1),
    );
  }, [loadReading, readySession]);

  const jumpParagraph = useCallback(
    (idx: number) => {
      const opening = readingRef.current?.paragraphs[idx];
      if (opening) postToPage({ type: "revealParagraph", opening });
    },
    [postToPage],
  );

  const markMarginViewed = useCallback(
    (noteId: string) => {
      const s = sessionRef.current;
      const cur = readingRef.current;
      if (!s || !cur) return;
      const hit = cur.margin.notes.find((n) => n.id === noteId);
      if (!hit || hit.viewed) return;
      updateReading((r) => ({
        ...r,
        margin: {
          ...r.margin,
          notes: r.margin.notes.map((n) =>
            n.id === noteId ? { ...n, viewed: true } : n,
          ),
        },
      }));
      void patchMarginNote(s, noteId, { viewed: true }).catch(() => {
        updateReading((r) => ({
          ...r,
          margin: {
            ...r.margin,
            notes: r.margin.notes.map((n) =>
              n.id === noteId ? { ...n, viewed: false } : n,
            ),
          },
        }));
      });
    },
    [updateReading],
  );

  const dismissMarginNote = useCallback(
    async (note: MarginNote, top?: number) => {
      const s = sessionRef.current;
      if (!s || !readingRef.current) return;
      const restoreOne = () =>
        updateReading((r) =>
          r.margin.notes.some((n) => n.id === note.id)
            ? r
            : {
                ...r,
                margin: { ...r.margin, notes: [...r.margin.notes, note] },
              },
        );
      updateReading((r) => ({
        ...r,
        margin: {
          ...r.margin,
          notes: r.margin.notes.filter((n) => n.id !== note.id),
        },
      }));
      const hiding = patchMarginNote(s, note.id, { dismissed: true });
      showUndo(
        "Margin note hidden",
        () => {
          clearUndo();
          restoreOne();
          void hiding
            .catch(() => {})
            .then(() => patchMarginNote(s, note.id, { dismissed: false }))
            .catch((err) => {
              updateReading((r) => ({
                ...r,
                margin: {
                  ...r.margin,
                  notes: r.margin.notes.filter((n) => n.id !== note.id),
                },
              }));
              if (!handleApiError(err, s.readUrl)) {
                showNotice(
                  err instanceof Error
                    ? err.message
                    : "Could not restore margin note.",
                  top,
                );
              }
            });
        },
        top,
      );
      try {
        await hiding;
      } catch (error) {
        clearUndo();
        restoreOne();
        if (!handleApiError(error, s.readUrl)) {
          showNotice(
            error instanceof Error
              ? error.message
              : "Could not hide that margin note.",
            top,
          );
        }
      }
    },
    [clearUndo, handleApiError, showNotice, showUndo, updateReading],
  );

  const toggleKeepMarginNote = useCallback(
    async (note: MarginNote) => {
      const s = sessionRef.current;
      const cur = readingRef.current;
      if (!s || !cur) return;
      const existing = cur.kept.find((k) => k.marginNoteId === note.id);
      if (existing) {
        updateReading((r) => ({
          ...r,
          kept: r.kept.filter((k) => k.id !== existing.id),
        }));
        try {
          await removeKept(s, existing.id);
        } catch (err) {
          updateReading((r) =>
            r.kept.some((k) => k.id === existing.id)
              ? r
              : { ...r, kept: [existing, ...r.kept] },
          );
          handleApiError(err, s.readUrl);
          throw err;
        }
        return;
      }
      const tempId = `temp-kept:${note.id}`;
      updateReading((r) => ({
        ...r,
        kept: [
          {
            id: tempId,
            answerId: null,
            mode: "explain",
            question: null,
            anchor: note.anchor,
            marginNoteId: note.id,
            turns: [{ role: "assistant", content: note.content }],
            keptAt: Date.now(),
          },
          ...r.kept,
        ],
      }));
      try {
        const saved = await keepItem(s, { marginNoteId: note.id });
        updateReading((r) => ({
          ...r,
          kept: r.kept.map((k) => (k.id === tempId ? saved : k)),
        }));
      } catch (err) {
        updateReading((r) => ({
          ...r,
          kept: r.kept.filter((k) => k.id !== tempId),
        }));
        handleApiError(err, s.readUrl);
        throw err;
      }
    },
    [handleApiError, updateReading],
  );

  const addReadingNote = useCallback(
    async (draft: Draft, marginNoteId?: string): Promise<StoredNote | null> => {
      const s = sessionRef.current;
      if (!s) throw new Error("Not connected to Lyrid.");
      try {
        let saved = await createReadingNote(s, {
          clientKey: draft.key,
          note: draft.text,
          ...(marginNoteId ? { marginNoteId } : {}),
        });
        const change = changeFor(draft, saved.body);
        if (change === "update")
          saved = await updateReadingNote(s, saved.id, draft.text);
        updateReading((r) => ({
          ...r,
          notes: [saved, ...r.notes.filter((n) => n.id !== saved.id)],
        }));
        if (change === "separate") return null;
        announce("Saved");
        return saved;
      } catch (error) {
        handleApiError(error, s.readUrl);
        throw error;
      }
    },
    [announce, handleApiError, updateReading],
  );

  const saveNewPassageNote = useCallback(
    async (draft: Draft, live: LivePassage): Promise<StoredNote | null> => {
      const s = sessionRef.current;
      if (!s) throw new Error("Not connected to Lyrid.");
      try {
        const { noteId } = await createPassageNote(s, {
          text: live.passage.text,
          prefix: live.passage.prefix,
          suffix: live.passage.suffix,
          note: draft.text,
          clientKey: draft.key,
          ...(live.markId ? { highlightId: live.markId } : {}),
        });
        await loadReading(s, true);
        announce("Saved");
        return { id: noteId, body: draft.text };
      } catch (error) {
        if (error instanceof ReadingApiError && error.noteId) {
          const latest = await fetchReading(s);
          commit(latest);
          const saved = latest.notes.find((n) => n.id === error.noteId);
          return saved ?? null;
        }
        if (!(error instanceof ReadingApiError && error.status === 422))
          handleApiError(error, s.readUrl);
        throw error;
      }
    },
    [announce, commit, handleApiError, loadReading],
  );

  const saveEditedNote = useCallback(
    async (noteId: string, text: string) => {
      const s = sessionRef.current;
      if (!s) throw new Error("Not connected to Lyrid.");
      const put = (change: (note: ReadingNote) => ReadingNote) => {
        const deleted = pendingDelete.current;
        if (deleted?.note.id === noteId) deleted.note = change(deleted.note);
        updateReading((r) => ({
          ...r,
          notes: r.notes.map((n) => (n.id === noteId ? change(n) : n)),
        }));
      };
      let before: ReadingNote | undefined;
      put((note) => {
        before = note;
        return { ...note, body: text, updatedAt: Date.now() };
      });
      try {
        const updated = await updateReadingNote(s, noteId, text);
        put(() => updated);
        broadcast({ type: "saved", note: updated });
        updateReading((r) =>
          r.notes.some((n) => n.id === noteId)
            ? r
            : { ...r, notes: [updated, ...r.notes] },
        );
        announce("Saved");
      } catch (error) {
        put((note) => before ?? note);
        handleApiError(error, s.readUrl);
        throw error;
      }
    },
    [announce, broadcast, handleApiError, updateReading],
  );

  const deleteNoteWithUndo = useCallback(
    (note: ReadingNote, top?: number) => {
      const s = sessionRef.current;
      if (!s || !readingRef.current) return;
      executePendingDelete(false);
      markDeleting(note.id, true);
      updateReading((r) => ({
        ...r,
        notes: r.notes.filter((n) => n.id !== note.id),
      }));
      const timer = window.setTimeout(() => {
        if (pendingDelete.current?.note.id === note.id) {
          executePendingDelete(false);
        }
      }, 6_000);
      pendingDelete.current = { session: s, note, top, timer };
      showUndo(
        "Note deleted",
        () => {
          const deleted = pendingDelete.current;
          const kept = deleted?.note.id === note.id ? deleted.note : note;
          if (deleted?.note.id === note.id) {
            window.clearTimeout(deleted.timer);
            pendingDelete.current = null;
          }
          markDeleting(note.id, false);
          clearUndo();
          updateReading((r) =>
            r.notes.some((n) => n.id === note.id)
              ? r
              : { ...r, notes: [kept, ...r.notes] },
          );
        },
        top,
      );
    },
    [clearUndo, executePendingDelete, markDeleting, showUndo, updateReading],
  );

  const isDeleted = useCallback(
    (noteId: string | null) =>
      noteId !== null && pendingDeleteIds.current.has(noteId),
    [],
  );

  const reportUnsavedNote = useCallback(
    (noteId: string | null, message: string) => {
      if (!isDeleted(noteId)) showNotice(message);
    },
    [isDeleted, showNotice],
  );

  const startWork = useCallback(
    async (kind: "summary" | "margin") => {
      const s = sessionRef.current;
      const prev = readingRef.current?.[kind].status;
      if (!s || !prev) return;
      updateReading((r) => ({
        ...r,
        [kind]: { ...r[kind], status: "writing" },
      }));
      pollStart.current = Date.now();
      setPollTimedOut(false);
      try {
        const res = await requestWork(s, kind);
        if (res.status === "none") {
          updateReading((r) => ({
            ...r,
            [kind]: { ...r[kind], status: "none" },
          }));
        } else if (res.status !== "writing") await loadReading(s, true);
      } catch (error) {
        updateReading((r) =>
          r[kind].status === "writing"
            ? { ...r, [kind]: { ...r[kind], status: prev } }
            : r,
        );
        if (!handleApiError(error, s.readUrl)) throw error;
      }
    },
    [handleApiError, loadReading, updateReading],
  );

  const keptRow = useCallback(
    (answerId: string) => keptFor(readingRef.current?.kept ?? [], answerId),
    [],
  );

  const addKeptToState = useCallback(
    (kept: KeptAnswer) =>
      updateReading((r) => ({
        ...r,
        kept: [kept, ...r.kept.filter((k) => answerKey(k) !== answerKey(kept))],
      })),
    [updateReading],
  );

  const removeKeptFromState = useCallback(
    (keptId: string) =>
      updateReading((r) => ({
        ...r,
        kept: r.kept.filter((k) => k.id !== keptId),
      })),
    [updateReading],
  );

  return {
    gate,
    surface,
    reading,
    tops,
    statusTop,
    activeTab,
    setActiveTab,
    pollTimedOut,
    retryPolling,
    announcement,
    announce,
    undo,
    showUndo,
    showNotice,
    clearUndo,
    openRequest,
    startRequest,
    postToPage,
    broadcast,
    restoreAccess,
    retryLoad: () => {
      const session = granted.current;
      if (!session) return void requestSession();
      setGate({ kind: "ready", session });
      void loadReading(session);
    },
    jumpParagraph,
    markMarginViewed,
    dismissMarginNote,
    toggleKeepMarginNote,
    addReadingNote,
    saveNewPassageNote,
    saveEditedNote,
    deleteNoteWithUndo,
    isDeleted,
    reportUnsavedNote,
    startWork,
    keptRow,
    addKeptToState,
    removeKeptFromState,
    handleApiError,
  };
}

export type ReadingController = ReturnType<typeof useReadingSession>;
