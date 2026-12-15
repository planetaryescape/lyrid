"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { failureSentence } from "./failure-copy";
import { createFollower } from "./listen-follow";
import { buildQueue, type QueueItem } from "./listen-queue";
import type { TextPreparer } from "./narration-preparation";
import { getArticleBody, getParagraphs } from "./paragraphs";
import { narrationEntries, type SpokenPassage } from "./spoken-text";
import { trackSpeechRequest } from "./use-natural-voice";

function languageFor(element: HTMLElement) {
  const language =
    (element.closest(".licensed-bible-text") && "en") ||
    element.closest("[lang]")?.getAttribute("lang") ||
    document.documentElement.lang ||
    navigator.language ||
    "en";
  const normalized = language.replaceAll("_", "-");
  if (normalized.includes("-")) return normalized;
  return (
    navigator.languages?.find((item) =>
      item.toLowerCase().startsWith(`${normalized.toLowerCase()}-`),
    ) ?? normalized
  );
}

export function pickVoice(voices: SpeechSynthesisVoice[], language: string) {
  const wanted = language.toLowerCase();
  const base = wanted.split("-")[0];
  const score = (voice: SpeechSynthesisVoice) => {
    const exact = voice.lang.toLowerCase().replaceAll("_", "-") === wanted;
    const quality = /premium|neural|natural/iu.test(voice.name)
      ? 3
      : /enhanced/iu.test(voice.name)
        ? 2
        : 0;
    return quality * 6 + (exact ? 4 : 0) + (voice.default ? 1 : 0);
  };
  return (
    voices
      .filter(
        (voice) =>
          voice.localService === true &&
          voice.lang.toLowerCase().split(/[-_]/u)[0] === base &&
          !/novelty|whisper|trinoids|zarvox/iu.test(voice.name),
      )
      .sort((a, b) => score(b) - score(a))[0] ?? null
  );
}

function waitForVoices(language: string, signal: AbortSignal) {
  const service = window.speechSynthesis;
  return new Promise<void>((resolve) => {
    const done = () => {
      window.clearTimeout(timer);
      service.removeEventListener("voiceschanged", check);
      signal.removeEventListener("abort", done);
      resolve();
    };
    const check = () => {
      if (pickVoice(service.getVoices(), language)) done();
    };
    const timer = window.setTimeout(done, 2500);
    service.addEventListener("voiceschanged", check);
    signal.addEventListener("abort", done, { once: true });
    if (signal.aborted) done();
    else check();
  });
}

/** Reads the article aloud paragraph by paragraph with the Web Speech API: the device voice (D-TTS-013). */
export function useDeviceVoice(
  containerRef: React.RefObject<HTMLElement | null>,
  articleId?: string,
  unitKey?: string | null,
  content?: string,
  contentHtml?: string,
  speed = 1,
  prepare?: TextPreparer,
  passage?: SpokenPassage,
) {
  const [state, setState] = useState<{
    index: number | null;
    paused: boolean;
    following: boolean;
    voiceName?: string;
    preparing?: boolean;
    error?: string | null;
  }>({ index: null, paused: false, following: true });
  const session = useRef(0);
  const controller = useRef<AbortController | null>(null);
  const preparer = useRef(prepare);
  useEffect(() => {
    preparer.current = prepare;
  }, [prepare]);
  const paused = useRef(false);
  const pendingSpeech = useRef<(() => void) | null>(null);
  const retryPassage = useRef<(() => void) | null>(null);
  const navigation = useRef({ index: 0, count: 0 });
  // An utterance's rate can't change once it is speaking, so a new speed
  // reaches the voice from the next paragraph
  const rate = useRef(speed);
  rate.current = speed;
  const shown = useRef<HTMLElement | undefined>(undefined);
  const follower = useRef<ReturnType<typeof createFollower>>(null);
  follower.current ??= createFollower(() =>
    setState((s) => ({ ...s, following: follower.current?.following ?? true })),
  );
  const supported =
    typeof window !== "undefined" && "speechSynthesis" in window;

  const clearMark = useCallback(() => {
    for (const el of document.querySelectorAll("[data-speaking]"))
      el.removeAttribute("data-speaking");
  }, []);

  const stop = useCallback(() => {
    session.current += 1;
    controller.current?.abort();
    paused.current = false;
    pendingSpeech.current = null;
    retryPassage.current = null;
    navigation.current = { index: 0, count: 0 };
    if (supported) window.speechSynthesis.cancel();
    clearMark();
    follower.current?.stop();
    shown.current = undefined;
    setState({ index: null, paused: false, following: true });
  }, [supported, clearMark]);

  const speakFrom = useCallback(
    (
      start: number,
      entryOverride?: number,
      remaining?: readonly QueueItem[],
      initiallyPaused = false,
    ) => {
      if (!supported) return;
      const body = getArticleBody(containerRef.current);
      const entries = narrationEntries(body, getParagraphs(body), passage);
      const from =
        remaining?.[0]?.block ??
        entryOverride ??
        (start <= 0
          ? 0
          : entries.findIndex(
              (entry) => (entry.sourceEndIndex ?? entry.sourceIndex) >= start,
            ));
      if (!entries[from]) {
        stop();
        return;
      }
      const queue = remaining?.length
        ? remaining
        : buildQueue(
            entries.map((entry) => entry.spoken),
            from,
            languageFor(entries[from].element),
            undefined,
            1000,
          );
      const token = ++session.current;
      controller.current?.abort();
      const abort = new AbortController();
      controller.current = abort;
      paused.current = initiallyPaused;
      pendingSpeech.current = null;
      retryPassage.current = null;
      window.speechSynthesis.cancel();
      if (window.speechSynthesis.paused) window.speechSynthesis.resume();
      let pending: { index: number; text: Promise<string> } | undefined;
      const preparePassage = (index: number, prepareText: TextPreparer) => {
        const item = queue[index];
        return trackSpeechRequest(
          () => prepareText(item.text, abort.signal, item.kind),
          abort.signal,
        );
      };
      // A skip within a listen keeps the reader's choice to follow or not
      if (!follower.current?.active) follower.current?.start();

      const speak = async (i: number): Promise<void> => {
        if (token !== session.current) return;
        const item = queue[i];
        const entry = item ? entries[item.block] : undefined;
        if (!entry) {
          stop();
          return;
        }
        const el = entry.element;
        const language = languageFor(el);
        const service = window.speechSynthesis;
        let voice = pickVoice(service.getVoices(), language);
        navigation.current = { index: item.block, count: entries.length };
        clearMark();
        el.setAttribute("data-speaking", "");
        shown.current = el;
        follower.current?.reveal(el);
        setState({
          index: entry.sourceIndex,
          paused: paused.current,
          following: follower.current?.following ?? true,
          preparing: !voice || Boolean(preparer.current),
        });
        if (paused.current) {
          pendingSpeech.current = () => void speak(i);
          return;
        }
        if (!voice) {
          await waitForVoices(language, abort.signal);
          if (abort.signal.aborted || token !== session.current) return;
          if (paused.current) {
            pendingSpeech.current = () => void speak(i);
            return;
          }
          voice = pickVoice(service.getVoices(), language);
        }
        if (!voice) {
          retryPassage.current = () => {
            void speak(i);
          };
          setState((state) => ({
            ...state,
            preparing: false,
            error: `No device voice for ${language}. Install one in system settings and retry.`,
          }));
          return;
        }
        let text: string;
        try {
          const prepareText =
            navigator.onLine === false ? undefined : preparer.current;
          const ready = pending?.index === i ? pending.text : undefined;
          pending = undefined;
          text = prepareText
            ? await (ready ?? preparePassage(i, prepareText))
            : item.kind === "code"
              ? "A code sample appears here. For a spoken explanation, turn on text preparation with a connected provider."
              : item.text;
        } catch (error) {
          if (token !== session.current || abort.signal.aborted) return;
          retryPassage.current = () => {
            void speak(i);
          };
          setState((state) => ({
            ...state,
            preparing: false,
            error: failureSentence(
              error,
              "This passage couldn't be prepared for listening.",
            ),
          }));
          return;
        }
        if (token !== session.current || abort.signal.aborted) return;
        const utterance = new SpeechSynthesisUtterance(text);
        utterance.lang = language;
        utterance.voice = voice;
        const voiceName = `${voice.name} · System`;
        utterance.onstart = () => {
          if (
            token !== session.current ||
            abort.signal.aborted ||
            paused.current ||
            pending ||
            !queue[i + 1] ||
            !preparer.current
          )
            return;
          if (
            navigator.onLine === false ||
            !pickVoice(
              service.getVoices(),
              languageFor(entries[queue[i + 1].block].element),
            )
          )
            return;
          const text = preparePassage(i + 1, preparer.current);
          pending = { index: i + 1, text };
          void text.catch(() => {});
        };
        utterance.rate = rate.current;
        utterance.onboundary = (event) => {
          if (token !== session.current) return;
          follower.current?.reveal(
            el,
            item.sourceStart +
              (item.sourceEnd - item.sourceStart) *
                Math.min(
                  1,
                  Math.max(0, event.charIndex / Math.max(1, text.length)),
                ),
          );
        };
        utterance.onend = () => {
          void speak(i + 1);
        };
        utterance.onerror = (e) => {
          if (
            token !== session.current ||
            e.error === "interrupted" ||
            e.error === "canceled"
          )
            return;
          retryPassage.current = () => {
            void speak(i);
          };
          setState((state) => ({
            ...state,
            preparing: false,
            error: "The device voice couldn't read this passage. Retry.",
          }));
        };
        const play = () => {
          if (token !== session.current || abort.signal.aborted) return;
          setState((state) => ({
            ...state,
            voiceName,
            preparing: false,
            paused: false,
          }));
          follower.current?.reveal(el, item.sourceStart);
          window.speechSynthesis.speak(utterance);
        };
        if (paused.current) pendingSpeech.current = play;
        else play();
      };
      const first = queue.findIndex((item) => item.block >= from);
      if (first < 0) stop();
      else void speak(first);
    },
    [supported, containerRef, stop, clearMark, passage],
  );

  const togglePause = useCallback(() => {
    if (!supported) return;
    paused.current = !paused.current;
    if (!paused.current && pendingSpeech.current) {
      const play = pendingSpeech.current;
      pendingSpeech.current = null;
      window.speechSynthesis.resume();
      play();
    } else if (!paused.current) window.speechSynthesis.resume();
    else window.speechSynthesis.pause();
    setState((s) => ({ ...s, paused: paused.current }));
  }, [supported]);

  const follow = useCallback(() => follower.current?.follow(shown.current), []);
  const next = useCallback(() => {
    const target = navigation.current.index + 1;
    if (target < navigation.current.count)
      speakFrom(0, target, undefined, paused.current);
    else if (!paused.current) stop();
  }, [speakFrom, stop]);
  const previous = useCallback(
    () =>
      speakFrom(
        0,
        Math.max(0, navigation.current.index - 1),
        undefined,
        paused.current,
      ),
    [speakFrom],
  );

  // Prose identity, not paragraph geometry or arriving annotations, ends speech.
  // biome-ignore lint/correctness/useExhaustiveDependencies: identity changes invalidate the captured paragraph array
  useEffect(() => {
    stop();
    return stop;
  }, [stop, articleId, unitKey, content, contentHtml]);

  return {
    supported,
    index: state.index,
    voiceName: state.voiceName ?? "Device voice",
    paused: state.paused,
    preparing: state.preparing ?? false,
    error: state.error ?? null,
    active: state.index !== null,
    following: state.following,
    follow,
    speakFrom,
    togglePause,
    stop,
    next,
    previous,
    retry: () => {
      const retry = retryPassage.current;
      if (!retry) return;
      retryPassage.current = null;
      paused.current = false;
      pendingSpeech.current = null;
      if (window.speechSynthesis.paused) window.speechSynthesis.resume();
      retry();
    },
  };
}
