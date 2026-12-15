"use client";
import { api } from "@marginalia/backend/convex/_generated/api";
import type { Id } from "@marginalia/backend/convex/_generated/dataModel";
import { useQuery } from "convex/react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useDeviceVoice } from "./device-voice";
import type { QueueItem } from "./listen-queue";
import { clampSpeed, readSpeed, writeSpeed } from "./listen-speed";
import {
  DEFAULT_ENGLISH_VOICE,
  hasEnglishVoiceFiles,
  type LocalVoice,
  localSpeech,
  onVoiceProgress,
  readLocalVoice,
  saveLocalVoice,
  voiceProgress,
} from "./local-voices";
import { createTextPreparer } from "./narration-preparation";
import {
  observeParagraphGeometry,
  paragraphGeometry,
} from "./paragraph-geometry";
import { getArticleBody, getParagraphs } from "./paragraphs";
import { type SpokenPassage, spokenTitle } from "./spoken-text";
import {
  type ClipSource,
  type ListenStatus,
  rememberClipSpeech,
  useNaturalVoice,
} from "./use-natural-voice";

export interface ReadingPosition {
  current: number | null;
  firstVisible: number | null;
  lastVisible: number | null;
}

/** Tracks which paragraph sits at the reading line (40% down the viewport) and marks it `data-current`. */
export function useReadingPosition(
  containerRef: React.RefObject<HTMLElement | null>,
  version: number,
): ReadingPosition {
  const [position, setPosition] = useState<ReadingPosition>({
    current: null,
    firstVisible: null,
    lastVisible: null,
  });

  // biome-ignore lint/correctness/useExhaustiveDependencies: `version` bumps whenever the article is re-tagged
  useEffect(() => {
    const body = getArticleBody(containerRef.current);
    if (!body) return;
    let marked: HTMLElement | null = null;

    const measure = () => {
      const geometry = paragraphGeometry(containerRef.current);
      if (!geometry) return;
      const paragraphs = geometry.elements;
      const line = window.innerHeight * 0.4;
      let current: number | null = null;
      let nearest = Number.POSITIVE_INFINITY;
      let firstVisible: number | null = null;
      let lastVisible: number | null = null;
      paragraphs.forEach((_el, i) => {
        const rect = geometry.rects[i];
        if (rect.bottom > 56 && rect.top < window.innerHeight) {
          firstVisible ??= i;
          lastVisible = i;
        }
        const distance =
          rect.top <= line && rect.bottom >= line
            ? 0
            : Math.min(Math.abs(rect.top - line), Math.abs(rect.bottom - line));
        if (distance < nearest) {
          nearest = distance;
          current = i;
        }
      });
      const next = current === null ? null : paragraphs[current];
      if (marked !== next) {
        marked?.removeAttribute("data-current");
        next?.setAttribute("data-current", "");
        marked = next;
      }
      setPosition((p) =>
        p.current === current &&
        p.firstVisible === firstVisible &&
        p.lastVisible === lastVisible
          ? p
          : { current, firstVisible, lastVisible },
      );
    };

    const stop = observeParagraphGeometry(containerRef.current, measure);
    return () => {
      stop();
      marked?.removeAttribute("data-current");
    };
  }, [containerRef, version]);

  return position;
}

// "Use the device voice" holds for the browser session, not for good (D-TTS-013)
const DEVICE_CHOICE_KEY = "marginalia.listenVoice";

function readDeviceChoice(): boolean {
  try {
    return window.sessionStorage.getItem(DEVICE_CHOICE_KEY) === "device";
  } catch {
    return false;
  }
}

function writeDeviceChoice(device = true) {
  try {
    if (device) window.sessionStorage.setItem(DEVICE_CHOICE_KEY, "device");
    else window.sessionStorage.removeItem(DEVICE_CHOICE_KEY);
  } catch {
    // Without storage the choice just lasts until the page closes
  }
}

export function useListen(
  containerRef: React.RefObject<HTMLElement | null>,
  articleId: string | undefined,
  unitKey: string | null | undefined,
  content: string | undefined,
  contentHtml: string | undefined,
  clipSource: ClipSource,
  heading?: { title: string; author?: string | null; passage?: SpokenPassage },
  availability?: "loading" | "missing" | "ready" | "offline",
  accountVoiceName?: string,
  synthesize = localSpeech,
) {
  const [chosenVoice, setLocalVoice] = useState(readLocalVoice);
  const [cached, setCached] = useState(false);
  const [previewed, setPreviewed] = useState(false);
  useEffect(() => {
    let revision = 0;
    const check = () => {
      const current = ++revision;
      if (voiceProgress() !== null) return;
      void hasEnglishVoiceFiles().then((ready) => {
        if (current === revision) setCached(ready);
      });
    };
    check();
    const unsubscribe = onVoiceProgress(check);
    window.addEventListener("focus", check);
    return () => {
      revision++;
      unsubscribe();
      window.removeEventListener("focus", check);
    };
  }, []);
  const canDefault = availability === "missing" || availability === "offline";
  const localVoice =
    chosenVoice ??
    (canDefault && (cached || previewed) ? DEFAULT_ENGLISH_VOICE : null);
  const [waitExpired, setWaitExpired] = useState(false);
  const available = localVoice
    ? "ready"
    : availability === "offline" || (availability === "loading" && waitExpired)
      ? "missing"
      : availability;
  const localSource = useMemo<ClipSource | undefined>(() => {
    if (!localVoice) return;
    return async (text, signal, item) => {
      const spoken =
        item?.kind === "code" ? "A code sample appears here." : text;
      const audio = await synthesize(spoken, localVoice, signal);
      return rememberClipSpeech(audio, spoken);
    };
  }, [localVoice, synthesize]);
  const source = localSource ?? clipSource;
  const capabilities = useQuery(api.providerCredentials.capabilities, {});
  const [deviceChosen, setDeviceChosen] = useState(readDeviceChoice);
  const [choosing, setChoosing] = useState(false);
  const [waitingAccount, setWaitingAccount] = useState<{
    index: number;
    paused: boolean;
  } | null>(null);
  const [prepareLocallySpokenText, setPrepareLocallySpokenText] =
    useState(false);
  const canPrepare =
    availability !== "offline" &&
    capabilities?.providers.some((provider) => provider !== "chatgpt") === true;
  const pendingStart = useRef<{
    index: number;
    remaining?: QueueItem[];
  } | null>(null);
  // One speed for both voices, kept per browser (D-TTS-010)
  const [speed, setSpeedState] = useState(readSpeed);
  const setSpeed = useCallback((value: number) => {
    const next = clampSpeed(value);
    setSpeedState(next);
    writeSpeed(next);
  }, []);
  const prepareDevice = useMemo(
    () =>
      articleId ? createTextPreparer(articleId as Id<"articles">) : undefined,
    [articleId],
  );
  const device = useDeviceVoice(
    containerRef,
    articleId,
    unitKey,
    content,
    contentHtml,
    speed,
    canPrepare && prepareLocallySpokenText ? prepareDevice : undefined,
    heading?.passage,
  );
  const natural = useNaturalVoice(
    containerRef,
    articleId,
    unitKey,
    content,
    contentHtml,
    source,
    heading ? spokenTitle(heading.title, heading.author) : undefined,
    speed,
    localVoice ? `${localVoice} · On device` : accountVoiceName,
    localVoice !== null,
    heading?.passage,
  );

  const mode: "natural" | "device" = deviceChosen ? "device" : "natural";
  const missingKey =
    mode === "natural" &&
    (available === undefined
      ? capabilities?.providers.includes("openrouter") === false
      : available === "missing");
  const voice = mode === "device" ? device : natural;

  const { stop: stopVoice, speakFrom: speakVoice } = voice;
  const speakFrom = useCallback(
    (start: number) => {
      setChoosing(false);
      pendingStart.current = { index: start };
      if (mode === "natural" && available === "loading") {
        natural.prime();
        setWaitingAccount({ index: start, paused: false });
        return;
      }
      if (missingKey) {
        setChoosing(true);
        return;
      }
      if (mode === "natural" && localVoice && !chosenVoice) {
        setLocalVoice(localVoice);
        saveLocalVoice(localVoice);
      }
      speakVoice(start);
    },
    [
      mode,
      available,
      missingKey,
      speakVoice,
      natural.prime,
      chosenVoice,
      localVoice,
    ],
  );
  const stop = useCallback(() => {
    setChoosing(false);
    setWaitingAccount(null);
    pendingStart.current = null;
    stopVoice();
  }, [stopVoice]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: identity changes clear the pending choice
  useEffect(() => {
    pendingStart.current = null;
    setWaitingAccount(null);
    setChoosing(false);
    setPrepareLocallySpokenText(false);
  }, [articleId, unitKey, content, contentHtml]);

  useEffect(() => {
    if (available !== "loading" || !waitingAccount || waitingAccount.paused)
      return;
    const deadline = window.setTimeout(() => setWaitExpired(true), 6500);
    return () => window.clearTimeout(deadline);
  }, [available, waitingAccount]);

  useEffect(() => {
    if (availability !== "loading") setWaitExpired(false);
  }, [availability]);

  useEffect(() => {
    if (
      !waitingAccount ||
      waitingAccount.paused ||
      available === "loading" ||
      pendingStart.current?.index !== waitingAccount.index
    )
      return;
    setWaitingAccount(null);
    speakFrom(waitingAccount.index);
  }, [available, waitingAccount, speakFrom]);

  const setOutput = useCallback(
    (output: "device" | "natural", name: LocalVoice | null = null) => {
      if (output === mode && (output === "device" || chosenVoice === name))
        return;
      const index =
        waitingAccount?.index ?? voice.index ?? pendingStart.current?.index;
      const paused = waitingAccount?.paused ?? voice.paused;
      const resume =
        (voice.active || choosing || waitingAccount !== null) && index != null;
      writeDeviceChoice(output === "device");
      setDeviceChosen(output === "device");
      if (output === "natural") {
        setLocalVoice(name);
        saveLocalVoice(name);
        if (mode === output && natural.active && natural.status !== "failed")
          return;
      }
      const remaining = pendingStart.current?.remaining ?? natural.remaining();
      stop();
      if (!resume) return;
      pendingStart.current = { index };
      if (output === "device") {
        device.speakFrom(index, undefined, remaining, paused);
      } else {
        natural.prime();
        setWaitingAccount({ index, paused });
      }
    },
    [
      mode,
      chosenVoice,
      waitingAccount,
      choosing,
      stop,
      voice.index,
      voice.paused,
      voice.active,
      natural.active,
      natural.status,
      natural.remaining,
      natural.prime,
      device.speakFrom,
    ],
  );

  const local = {
    selected: deviceChosen
      ? null
      : (localVoice ??
        (availability === "missing" ? DEFAULT_ENGLISH_VOICE : null)),
    ready: cached,
    prepared: () => {
      setPreviewed(true);
    },
    choose: (name: LocalVoice) => setOutput("natural", name),
  };

  const {
    status: naturalStatus,
    stop: stopNatural,
    remaining,
    index: naturalIndex,
  } = natural;
  useEffect(() => {
    // No start to offer the choice for means the listen it would belong to is
    // gone: a change of article or prose cleared it in this same commit
    if (!missingKey || pendingStart.current === null) return;
    if (naturalStatus === "preparing" || naturalStatus === "failed") {
      pendingStart.current = {
        index: naturalIndex ?? pendingStart.current.index,
        remaining: remaining(),
      };
      stopNatural();
      setChoosing(true);
    }
  }, [missingKey, naturalStatus, naturalIndex, remaining, stopNatural]);

  const movePending = (step: number) => {
    if (!waitingAccount) return;
    const total = getParagraphs(getArticleBody(containerRef.current)).length;
    const index = Math.max(0, waitingAccount.index + step);
    if (index >= total) {
      if (!waitingAccount.paused) stop();
      return;
    }
    pendingStart.current = { index };
    setWaitingAccount({ ...waitingAccount, index });
  };

  const chooseDeviceVoice = useCallback(() => {
    const pending = pendingStart.current;
    if (!pending || !device.supported) return;
    const index = naturalIndex ?? pending.index;
    const clips = pending.remaining ?? remaining();
    stopNatural();
    setWaitingAccount(null);
    writeDeviceChoice();
    setDeviceChosen(true);
    setChoosing(false);
    device.speakFrom(index, undefined, clips);
  }, [
    device.speakFrom,
    device.supported,
    naturalIndex,
    remaining,
    stopNatural,
  ]);

  const devicePreparation = canPrepare
    ? {
        enabled: prepareLocallySpokenText,
        change(enabled: boolean) {
          if (mode === "device" && device.active) stop();
          setPrepareLocallySpokenText(enabled);
        },
      }
    : undefined;

  if (mode === "natural") {
    return {
      mode,
      local,
      voiceName:
        natural.voiceName ??
        (localVoice ? `${localVoice} · On device` : accountVoiceName),
      devicePreparation,
      supported: natural.supported,
      index: waitingAccount?.index ?? natural.index,
      paused: waitingAccount?.paused ?? natural.paused,
      active: waitingAccount !== null || natural.active,
      status: waitingAccount?.paused
        ? ("paused" as const)
        : waitingAccount
          ? ("preparing" as const)
          : natural.status,
      setOutput,
      error:
        localVoice && natural.error
          ? "This voice couldn’t play. Check the download or choose another voice."
          : natural.error,
      speed,
      setSpeed,
      following: natural.following,
      follow: natural.follow,
      needsKey: choosing,
      deviceSupported: device.supported,
      speakFrom,
      togglePause: waitingAccount
        ? () =>
            setWaitingAccount(
              (value) => value && { ...value, paused: !value.paused },
            )
        : natural.togglePause,
      stop,
      previous: waitingAccount ? () => movePending(-1) : natural.previous,
      next: waitingAccount ? () => movePending(1) : natural.next,
      retry: natural.retry,
      chooseDeviceVoice,
    };
  }
  const status: ListenStatus = !device.active
    ? "idle"
    : device.error
      ? "failed"
      : device.paused
        ? "paused"
        : device.preparing
          ? "preparing"
          : "playing";
  return {
    mode,
    local,
    voiceName: device.voiceName,
    supported: device.supported,
    devicePreparation,
    index: device.index,
    paused: device.paused,
    active: device.active,
    status,
    error: device.error,
    speed,
    setSpeed,
    following: device.following,
    follow: device.follow,
    needsKey: false,
    deviceSupported: device.supported,
    setOutput,
    speakFrom,
    togglePause: device.togglePause,
    stop,
    previous: device.previous,
    next: device.next,
    retry: device.retry,
    chooseDeviceVoice,
  };
}
