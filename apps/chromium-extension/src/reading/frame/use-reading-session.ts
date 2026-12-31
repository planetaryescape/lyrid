import type { KeptAnswer, MarginNote, Reading, ReadingNote } from "@lyrid/capture/reading";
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
import { buildAnchoredItems, channelName, type FrameSyncMessage } from "./sync";

export type FrameGate =
  | { kind: "waiting" }
  | { kind: "loading" }
  | { kind: "ready"; session: ReadingSession }
  | { kind: "needs_access"; message: string; accountUrl?: string; restoring: boolean }
  | { kind: "inactive"; message: string }
  | { kind: "error"; message: string; readUrl?: string };

export interface UndoItem {
  id: string;
  label: string;
  onUndo: () => void;
}

const DEFAULT_SURFACE: Surface = {
  theme: "light",
  layout: "gutter",
  width: 320,
  contentBottom: 2000,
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
  const [announcement, setAnnouncement] = useState("");
  const [undo, setUndo] = useState<UndoItem | null>(null);
  const [openRequest, setOpenRequest] = useState<{ seq: number; id: string } | null>(null);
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
  const undoTimer = useRef<number | null>(null);
  const pendingDelete = useRef<{ session: ReadingSession; noteId: string; timer: number } | null>(
    null,
  );
  const lastAnchors = useRef("");
  const pollStart = useRef<number | null>(null);
  const seq = useRef(0);

  const postToPage = useCallback((m: ToPage) => sendToPage(m), []);
  const announce = useCallback((text: string) => {
    setAnnouncement("");
    requestAnimationFrame(() => setAnnouncement(text));
  }, []);
  const broadcast = useCallback((m: FrameSyncMessage) => {
    try {
      channelRef.current?.postMessage(m);
    } catch {
    }
  }, []);

  const commit = useCallback(
    (next: Reading, send = true) => {
      readingRef.current = next;
      setReading(next);
      if (send) broadcast({ type: "reading", reading: next });
    },
    [broadcast],
  );

  const updateReading = useCallback(
    (fn: (r: Reading) => Reading) => {
      if (readingRef.current) commit(fn(readingRef.current));
    },
    [commit],
  );

  const flushDelete = useCallback((keepalive = false) => {
    const p = pendingDelete.current;
    if (!p) return;
    pendingDelete.current = null;
    window.clearTimeout(p.timer);
    void deleteReadingNote(p.session, p.noteId, keepalive).catch(() => {});
  }, []);

  const clearUndo = useCallback(() => {
    if (undoTimer.current !== null) {
      window.clearTimeout(undoTimer.current);
      undoTimer.current = null;
    }
    setUndo(null);
  }, []);

  const showUndo = useCallback((label: string, onUndo: () => void) => {
    if (undoTimer.current !== null) window.clearTimeout(undoTimer.current);
    const id = `${Date.now()}-${Math.random()}`;
    setUndo({ id, label, onUndo });
    undoTimer.current = window.setTimeout(() => {
      undoTimer.current = null;
      setUndo((c) => (c?.id === id ? null : c));
    }, 6_000);
  }, []);

  useEffect(() => {
    const onUnload = () => flushDelete(true);
    window.addEventListener("pagehide", onUnload);
    return () => {
      window.removeEventListener("pagehide", onUnload);
      flushDelete(true);
      if (undoTimer.current !== null) window.clearTimeout(undoTimer.current);
    };
  }, [flushDelete]);

  const handleApiError = useCallback((error: unknown, readUrl?: string) => {
    if (error instanceof ReadingApiError && error.code === "reading_access_needed") {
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

  const loadReading = useCallback(
    async (session: ReadingSession, silent = false) => {
      try {
        const prev = readingRef.current;
        const fresh = await fetchReading(session);
        commit(fresh);
        if (prev?.summary.status === "writing" && fresh.summary.status === "ready") {
          announce("Summary ready");
        }
        if (prev?.margin.status === "writing" && fresh.margin.status === "ready") {
          announce("Margin notes ready");
        }
        if (fresh.summary.status !== "writing" && fresh.margin.status !== "writing") {
          pollStart.current = null;
          setPollTimedOut(false);
        }
      } catch (error) {
        if (handleApiError(error, session.readUrl)) return;
        if (!silent && !readingRef.current) {
          setGate({
            kind: "error",
            message:
              error instanceof Error ? error.message : "Could not load reading tools for this page.",
            readUrl: session.readUrl,
          });
        }
      }
    },
    [announce, commit, handleApiError],
  );

  const requestSession = useCallback(async () => {
    setGate({ kind: "loading" });
    try {
      const reply = (await chrome.runtime.sendMessage({
        type: "readingSession",
        key: hashKey,
      })) as SessionReply | undefined;
      if (!reply || !reply.ok) {
        setGate(
          reply && !reply.ok && reply.reason === "needs_access"
            ? {
                kind: "needs_access",
                message: "Lyrid needs your permission to show notes and answers here.",
                restoring: false,
              }
            : { kind: "inactive", message: "Click Lyrid to work on this page again." },
        );
        return;
      }
      setGate({ kind: "ready", session: reply.session });
      await loadReading(reply.session);
    } catch {
      setGate({ kind: "inactive", message: "Click Lyrid to work on this page again." });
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
        message: reply?.message ?? "Sign in to Lyrid to allow notes and answers on this page.",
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
          } else if (msg.type === "open") setOpenRequest({ seq: ++seq.current, id: msg.id });
          else if (msg.type === "start") {
            setStartRequest({ seq: ++seq.current, action: msg.action, live: msg.live });
          } else if (msg.type === "showTab") setActiveTab(msg.tab);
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

  const articleId = gate.kind === "ready" ? gate.session.articleId : null;
  useEffect(() => {
    if (!articleId || typeof BroadcastChannel === "undefined") return;
    const ch = new BroadcastChannel(channelName(articleId));
    channelRef.current = ch;
    ch.onmessage = (e: MessageEvent<FrameSyncMessage>) => {
      const m = e.data;
      if (!m || typeof m !== "object") return;
      if (m.type === "reading") commit(m.reading, false);
      else if (m.type === "tops") setTops(m.tops);
      else if (m.type === "open" && view === "margin") {
        setOpenRequest({ seq: ++seq.current, id: m.id });
      } else if (m.type === "refetch" && sessionRef.current) {
        void loadReading(sessionRef.current, true);
      }
    };
    return () => {
      ch.close();
      if (channelRef.current === ch) channelRef.current = null;
    };
  }, [articleId, commit, loadReading, view]);

  useEffect(() => {
    if (view !== "margin" || !reading) return;
    const items = buildAnchoredItems(reading);
    const json = JSON.stringify(items);
    if (json !== lastAnchors.current) {
      lastAnchors.current = json;
      postToPage({ type: "anchors", items });
    }
  }, [postToPage, reading, view]);

  const isWriting =
    reading?.summary.status === "writing" || reading?.margin.status === "writing";
  useEffect(() => {
    if (!isWriting || !visible || pollTimedOut || gate.kind !== "ready") return;
    if (pollStart.current === null) pollStart.current = Date.now();
    const elapsed = Date.now() - pollStart.current;
    if (elapsed >= 300_000) {
      setPollTimedOut(true);
      return;
    }
    const timer = window.setTimeout(
      () => void loadReading(gate.session, true),
      elapsed >= 30_000 ? 6_000 : 3_000,
    );
    return () => window.clearTimeout(timer);
  }, [gate, isWriting, loadReading, pollTimedOut, reading, visible]);

  const retryPolling = useCallback(() => {
    if (gate.kind !== "ready") return;
    pollStart.current = Date.now();
    setPollTimedOut(false);
    void loadReading(gate.session, true);
  }, [gate, loadReading]);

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
          notes: r.margin.notes.map((n) => (n.id === noteId ? { ...n, viewed: true } : n)),
        },
      }));
      void patchMarginNote(s, noteId, { viewed: true }).catch(() => {});
    },
    [updateReading],
  );

  const dismissMarginNote = useCallback(
    async (note: MarginNote) => {
      const s = sessionRef.current;
      const prev = readingRef.current?.margin.notes;
      if (!s || !prev) return;
      updateReading((r) => ({
        ...r,
        margin: { ...r.margin, notes: prev.filter((n) => n.id !== note.id) },
      }));
      showUndo("Margin note hidden", () => {
        clearUndo();
        updateReading((r) =>
          r.margin.notes.some((n) => n.id === note.id)
            ? r
            : { ...r, margin: { ...r.margin, notes: [...r.margin.notes, note] } },
        );
        void patchMarginNote(s, note.id, { dismissed: false }).catch(() => {});
      });
      try {
        await patchMarginNote(s, note.id, { dismissed: true });
      } catch (error) {
        clearUndo();
        updateReading((r) => ({ ...r, margin: { ...r.margin, notes: prev } }));
        handleApiError(error, s.readUrl);
      }
    },
    [clearUndo, handleApiError, showUndo, updateReading],
  );

  const toggleKeepMarginNote = useCallback(
    async (note: MarginNote) => {
      const s = sessionRef.current;
      const cur = readingRef.current;
      if (!s || !cur) return;
      const prev = cur.kept;
      const existing = prev.find((k) => k.marginNoteId === note.id);
      const rollback = (err: unknown) => {
        updateReading((r) => ({ ...r, kept: prev }));
        handleApiError(err, s.readUrl);
        throw err;
      };
      if (existing) {
        updateReading((r) => ({ ...r, kept: prev.filter((k) => k.id !== existing.id) }));
        try {
          await removeKept(s, existing.id);
        } catch (err) {
          rollback(err);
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
          ...prev,
        ],
      }));
      try {
        const saved = await keepItem(s, { marginNoteId: note.id });
        updateReading((r) => ({
          ...r,
          kept: r.kept.map((k) => (k.id === tempId ? saved : k)),
        }));
      } catch (err) {
        rollback(err);
      }
    },
    [handleApiError, updateReading],
  );

  const addReadingNote = useCallback(
    async (note: string, marginNoteId?: string) => {
      const s = sessionRef.current;
      if (!s) return;
      const saved = await createReadingNote(s, {
        clientKey: `lyrid:ext:${crypto.randomUUID()}`,
        note,
        ...(marginNoteId ? { marginNoteId } : {}),
      });
      updateReading((r) => ({
        ...r,
        notes: [saved, ...r.notes.filter((n) => n.id !== saved.id)],
      }));
      announce("Saved");
    },
    [announce, updateReading],
  );

  const saveNewPassageNote = useCallback(
    async (note: string, clientKey: string, live: LivePassage) => {
      const s = sessionRef.current;
      if (!s) throw new Error("Not connected to Lyrid.");
      const res = await createPassageNote(s, {
        text: live.passage.text,
        prefix: live.passage.prefix,
        suffix: live.passage.suffix,
        note,
        clientKey,
        ...(live.markId ? { highlightId: live.markId } : {}),
      });
      await loadReading(s, true);
      announce("Saved");
      return res.noteId;
    },
    [announce, loadReading],
  );

  const saveEditedNote = useCallback(
    async (noteId: string, text: string) => {
      const s = sessionRef.current;
      const prev = readingRef.current?.notes;
      if (!s || !prev) return;
      updateReading((r) => ({
        ...r,
        notes: prev.map((n) => (n.id === noteId ? { ...n, body: text, updatedAt: Date.now() } : n)),
      }));
      try {
        const updated = await updateReadingNote(s, noteId, text);
        updateReading((r) => ({
          ...r,
          notes: r.notes.map((n) => (n.id === noteId ? updated : n)),
        }));
        announce("Saved");
      } catch (error) {
        updateReading((r) => ({ ...r, notes: prev }));
        handleApiError(error, s.readUrl);
        throw error;
      }
    },
    [announce, handleApiError, updateReading],
  );

  const deleteNoteWithUndo = useCallback(
    (note: ReadingNote) => {
      const s = sessionRef.current;
      if (!s || !readingRef.current) return;
      flushDelete(false);
      updateReading((r) => ({ ...r, notes: r.notes.filter((n) => n.id !== note.id) }));
      const timer = window.setTimeout(() => {
        if (pendingDelete.current?.noteId === note.id) {
          pendingDelete.current = null;
          void deleteReadingNote(s, note.id).catch(() => void loadReading(s, true));
        }
      }, 6_000);
      pendingDelete.current = { session: s, noteId: note.id, timer };
      showUndo("Note deleted", () => {
        if (pendingDelete.current?.noteId === note.id) {
          window.clearTimeout(pendingDelete.current.timer);
          pendingDelete.current = null;
        }
        clearUndo();
        updateReading((r) =>
          r.notes.some((n) => n.id === note.id) ? r : { ...r, notes: [note, ...r.notes] },
        );
      });
    },
    [clearUndo, flushDelete, loadReading, showUndo, updateReading],
  );

  const startWork = useCallback(
    async (kind: "summary" | "margin") => {
      const s = sessionRef.current;
      const prev = readingRef.current?.[kind].status;
      if (!s || !prev) return;
      updateReading((r) => ({ ...r, [kind]: { ...r[kind], status: "writing" } }));
      pollStart.current = Date.now();
      setPollTimedOut(false);
      try {
        const res = await requestWork(s, kind);
        if (res.status === "ready") await loadReading(s, true);
      } catch (error) {
        updateReading((r) => ({ ...r, [kind]: { ...r[kind], status: prev } }));
        if (!handleApiError(error, s.readUrl)) throw error;
      }
    },
    [handleApiError, loadReading, updateReading],
  );

  const addKeptToState = useCallback(
    (kept: KeptAnswer) =>
      updateReading((r) => ({ ...r, kept: [kept, ...r.kept.filter((k) => k.id !== kept.id)] })),
    [updateReading],
  );

  const removeKeptFromState = useCallback(
    (keptId: string) =>
      updateReading((r) => ({ ...r, kept: r.kept.filter((k) => k.id !== keptId) })),
    [updateReading],
  );

  return {
    gate,
    surface,
    reading,
    tops,
    activeTab,
    setActiveTab,
    pollTimedOut,
    retryPolling,
    announcement,
    announce,
    undo,
    showUndo,
    clearUndo,
    openRequest,
    startRequest,
    postToPage,
    broadcast,
    restoreAccess,
    retryLoad: () => {
      if (gate.kind === "ready") void loadReading(gate.session);
      else void requestSession();
    },
    jumpParagraph,
    markMarginViewed,
    dismissMarginNote,
    toggleKeepMarginNote,
    addReadingNote,
    saveNewPassageNote,
    saveEditedNote,
    deleteNoteWithUndo,
    startWork,
    addKeptToState,
    removeKeptFromState,
    handleApiError,
  };
}

export type ReadingController = ReturnType<typeof useReadingSession>;
