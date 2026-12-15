"use client";
import { api } from "@marginalia/backend/convex/_generated/api";
import type { Id } from "@marginalia/backend/convex/_generated/dataModel";
import {
  type NarrationKind,
  VOICE_SAMPLE,
} from "@marginalia/backend/narration";
import { useMutation, useQuery } from "convex/react";
import { Download, Play, Square } from "lucide-react";
import Link from "next/link";
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { InlineError } from "@/components/in-place";
import { failureSentence } from "@/lib/failure-copy";
import {
  formatSpeed,
  MAX_SPEED,
  MIN_SPEED,
  SPEED_STEP,
} from "@/lib/listen-speed";
import {
  downloadEnglishVoices,
  isLocalVoice,
  LOCAL_VOICES,
  type LocalVoice,
  localSpeech,
  localVoiceNames,
  onVoiceProgress,
  voiceProgress,
} from "@/lib/local-voices";
import { createTextPreparer } from "@/lib/narration-preparation";
import { SILENT_CLIP, trackSpeechRequest } from "@/lib/use-natural-voice";
import { requestSpeechClip } from "@/lib/use-speech-clip";
import { cn } from "@/lib/utils";

/** What a sample needs from the reader: the article, and what to read. */
export interface VoiceSampleSource {
  articleId: Id<"articles">;
  /** The opening of the paragraph the reader is on. */
  text: () => string;
  kind?: () => NarrationKind;
  /** Listen's state, so a sample doesn't talk over it. */
  listenPlaying: boolean;
  listenPaused: boolean;
  toggleListenPause: () => void;
  output?: {
    mode: "natural" | "device";
    deviceSupported: boolean;
    local?: {
      selected: LocalVoice | null;
      ready?: boolean;
      prepared?: () => void;
      choose: (voice: LocalVoice) => void;
    };
    preparation?: { enabled: boolean; change: (enabled: boolean) => void };
    select: (mode: "natural" | "device") => void;
  };
}

type Sampling = { voice: string; token: number };
type SampleRequest = Sampling & { text: string | null; kind: NarrationKind };

// One sample request at a time, across closing and reopening settings: a
// request already sent can't be called back, so it keeps the turn until it
// answers. A press meanwhile waits in `nextSample`, and a later press replaces
// it, so trying voices quickly sends one request for the first and the last.
let sampleInFlight = false;
let nextSample: (() => void) | null = null;

function EnglishVoices({
  ready,
  progress,
}: {
  ready: boolean;
  progress: number | null;
}) {
  const [pending, setPending] = useState(false);
  const [problem, setProblem] = useState("");
  const loading = pending || progress !== null;
  const save = async () => {
    if (loading) return;
    setProblem("");
    setPending(true);
    try {
      if (!(await downloadEnglishVoices())) {
        setProblem(
          "This browser couldn’t keep the voice files. Check site storage, then try again.",
        );
      }
    } catch {
      setProblem("The download stopped. Check your connection and try again.");
    } finally {
      setPending(false);
    }
  };
  return (
    <div className="text-[12px] leading-relaxed text-[var(--reader-fg-soft)]">
      <p role="status">
        {ready
          ? "English voices are ready offline. Your text stays on this device."
          : "English voices run on this device. Download them now or the first time you listen."}
      </p>
      {!ready && (
        <button
          type="button"
          className="inline-flex min-h-11 items-center gap-2 text-[13px] font-medium text-[var(--reader-fg)] disabled:text-[var(--reader-fg-soft)]"
          disabled={loading}
          onClick={save}
        >
          <Download size={15} aria-hidden="true" />
          {loading
            ? progress === null || progress === 100
              ? "Checking voices…"
              : `Downloading · ${progress}%`
            : "Download all four voices · 71 MB"}
        </button>
      )}
      {!ready && !loading && problem && <p role="alert">{problem}</p>}
    </div>
  );
}

export function ListeningSettings({
  sample,
  speed,
  onAddKey,
}: {
  sample: VoiceSampleSource | undefined;
  /** The reader's listening speed, mirrored by the pill's speed button. */
  speed?: { value: number; onChange: (value: number) => void };
  onAddKey: () => void;
}) {
  const choice = useQuery(api.userSettings.getSpeechVoice, {});
  const noKey = choice && !choice.voices.some((v) => v.available);
  const deviceChosen = sample?.output?.mode === "device";
  const local = sample?.output?.local;
  const [usePassage, setUsePassage] = useState(false);
  const progress = useSyncExternalStore(
    onVoiceProgress,
    voiceProgress,
    () => null,
  );
  const sampleArticleId = sample?.articleId;
  const prepare = useMemo(
    () => (sampleArticleId ? createTextPreparer(sampleArticleId) : undefined),
    [sampleArticleId],
  );
  // The radio moves at once and the next clip Listen asks for is in the new voice
  const setVoice = useMutation(
    api.userSettings.setSpeechVoice,
  ).withOptimisticUpdate((store, { voice }) => {
    const current = store.getQuery(api.userSettings.getSpeechVoice, {});
    if (current)
      store.setQuery(
        api.userSettings.getSpeechVoice,
        {},
        { ...current, selected: voice },
      );
  });
  const [chooseFailed, setChooseFailed] = useState<string | null>(null);
  const choose = (voice: string) => {
    setChooseFailed(null);
    if (local && isLocalVoice(voice)) {
      local.choose(voice);
      return;
    }
    setVoice({ voice })
      .then(() => sample?.output?.select("natural"))
      .catch(() => setChooseFailed(voice));
  };

  const [sampling, setSampling] = useState<Sampling | null>(null);
  const [sampleError, setSampleError] = useState<{
    voice: string;
    message: string;
  } | null>(null);
  const audio = useRef<HTMLAudioElement | null>(null);
  const rate = useRef(speed?.value ?? 1);
  useEffect(() => {
    rate.current = speed?.value ?? 1;
    if (audio.current) audio.current.playbackRate = rate.current;
  }, [speed?.value]);
  const url = useRef<string | null>(null);
  const tokens = useRef(0);
  const listen = useRef(sample);
  listen.current = sample;
  /** Set when a sample paused Listen, so leaving the voices resumes it. */
  const pausedListen = useRef(false);
  /** Drops a sample still waiting for a slot; one already sent can't be called back. */
  const waiting = useRef<AbortController | null>(null);

  const silence = () => {
    tokens.current += 1;
    nextSample = null;
    waiting.current?.abort();
    audio.current?.pause();
    if (url.current) URL.revokeObjectURL(url.current);
    url.current = null;
    setSampling(null);
  };

  // Listen resumed from elsewhere (headphones, the lock screen): the sample
  // gives way, and closing settings no longer has a pause of its own to undo
  const listenPlaying = sample?.listenPlaying ?? false;
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs when Listen starts playing
  useEffect(() => {
    if (!listenPlaying) return;
    pausedListen.current = false;
    if (sampling) silence();
  }, [listenPlaying]);

  // Closing settings or changing tab ends the sample and gives Listen back
  useEffect(
    () => () => {
      tokens.current += 1;
      nextSample = null;
      waiting.current?.abort();
      audio.current?.pause();
      if (url.current) URL.revokeObjectURL(url.current);
      const reader = listen.current;
      if (pausedListen.current && reader?.listenPaused)
        reader.toggleListenPause();
    },
    [],
  );

  const toggleSample = (voice: string) => {
    if (!sample) return;
    if (sampling?.voice === voice) {
      silence();
      return;
    }
    silence();
    setSampleError(null);
    if (sample.listenPlaying) {
      sample.toggleListenPause();
      pausedListen.current = true;
    }
    const token = tokens.current;
    setSampling({ voice, token });
    // Started inside the press, so mobile browsers let it play after the await
    audio.current ??= new Audio();
    audio.current.src = SILENT_CLIP;
    audio.current.play().catch(() => undefined);
    const next = {
      voice,
      token,
      text: usePassage ? sample.text() : null,
      kind: usePassage ? (sample.kind?.() ?? "prose") : "prose",
    };
    if (sampleInFlight)
      nextSample = () => {
        if (tokens.current === token) send(next);
      };
    else send(next);
  };

  const send = ({ voice, token, text, kind }: SampleRequest) => {
    const reader = listen.current;
    const element = audio.current;
    if (!reader || !element) return;
    sampleInFlight = true;
    const controller = new AbortController();
    waiting.current = controller;
    const accountSample = async () => {
      if (!text) {
        const bytes = await requestSpeechClip({ voice });
        return new Blob([bytes], { type: "audio/mpeg" });
      }
      const spoken = prepare
        ? await prepare(text, controller.signal, kind)
        : text;
      controller.signal.throwIfAborted();
      const bytes = await requestSpeechClip({
        articleId: reader.articleId,
        text: spoken,
        voice,
      });
      return new Blob([bytes], { type: "audio/mpeg" });
    };
    const recording = isLocalVoice(voice)
      ? localSpeech(text ?? VOICE_SAMPLE, voice, controller.signal)
      : trackSpeechRequest(accountSample, controller.signal);
    recording
      .then((bytes) => {
        if (tokens.current !== token) return;
        if (isLocalVoice(voice)) local?.prepared?.();
        const clip = URL.createObjectURL(bytes);
        url.current = clip;
        // The priming clip's own end must not count as the sample's
        element.onended = () => {
          if (tokens.current === token && url.current === clip) silence();
        };
        element.defaultPlaybackRate = rate.current;
        element.src = clip;
        element.playbackRate = rate.current;
        return element.play();
      })
      .catch((error: unknown) => {
        if (tokens.current !== token) return;
        silence();
        setSampleError({
          voice,
          message: failureSentence(error, "The sample couldn't play."),
        });
      })
      .finally(() => {
        sampleInFlight = false;
        const waiting = nextSample;
        nextSample = null;
        waiting?.();
      });
  };

  const voices = [
    ...(local
      ? localVoiceNames.map((name) => ({
          name,
          id: name,
          character: LOCAL_VOICES[name],
          provider: "On device",
          available: true,
          centsPerHour: 0,
        }))
      : []),
    ...(choice?.voices ?? []),
  ];

  return (
    <div className="mt-4 space-y-3.5">
      {sample && (
        <label className="flex min-h-11 items-center justify-between gap-3 text-[13px]">
          Preview with
          <select
            className="max-w-[65%] rounded-lg border border-[var(--reader-border-strong)] bg-[var(--reader-surface)] px-2 py-1.5 text-[var(--reader-fg)]"
            value={usePassage ? "passage" : "sample"}
            onChange={(event) => {
              silence();
              setUsePassage(event.target.value === "passage");
            }}
          >
            <option value="sample">Sample text</option>
            <option value="passage">This passage</option>
          </select>
        </label>
      )}
      {local && (
        <EnglishVoices ready={local.ready === true} progress={progress} />
      )}
      {sample?.output?.deviceSupported && (
        <label className="flex min-h-11 cursor-pointer items-center gap-2.5 px-2.5 text-[13px]">
          <input
            type="radio"
            name="listening-voice"
            value="device"
            checked={deviceChosen}
            onChange={() => {
              silence();
              sample.output?.select("device");
            }}
            className="accent-[var(--reader-fg)]"
          />
          <span>Device voice</span>
          <span className="ml-auto text-xs text-[var(--reader-muted)]">
            This browser
          </span>
        </label>
      )}
      {deviceChosen && sample?.output?.preparation && (
        <label className="flex items-start gap-2.5 px-2.5 py-1 text-[13px]">
          <input
            type="checkbox"
            className="mt-1 accent-[var(--reader-fg)]"
            checked={sample.output.preparation.enabled}
            onChange={(event) =>
              sample.output?.preparation?.change(event.target.checked)
            }
          />
          <span>
            Prepare this text with AI
            <span className="block text-xs text-[var(--reader-muted)]">
              Send passages to a connected text model for punctuation and code
              explanations. Charges can apply. Leave off for offline speech.
            </span>
          </span>
        </label>
      )}
      {choice && !noKey && (
        <p
          id="listening-sample-hint"
          className="text-[12px] leading-relaxed text-[var(--reader-fg-soft)]"
        >
          {usePassage
            ? "Account previews send this passage to your providers. Text preparation may cost extra."
            : "Account previews use your key and may cost extra. They only read the sample."}
        </p>
      )}
      {local?.ready &&
        progress !== null &&
        isLocalVoice(sampling?.voice ?? null) && (
          <p role="status" className="text-[12px] text-[var(--reader-fg-soft)]">
            {progress === 100
              ? "Preparing voice…"
              : `Loading voice · ${progress}%`}
          </p>
        )}
      <div
        role="radiogroup"
        aria-label="Voice"
        aria-describedby={noKey ? undefined : "listening-sample-hint"}
        aria-disabled={(!local && noKey) || undefined}
        className="max-h-[min(38dvh,26rem)] space-y-0.5 overflow-y-auto overscroll-contain"
      >
        {voices.map((voice) => {
          const checked =
            !deviceChosen && (local?.selected ?? choice?.selected) === voice.id;
          const disabled = !voice.available;
          const playing = sampling?.voice === voice.id;
          return (
            <div
              key={voice.id}
              className={cn(
                "flex items-center gap-1 rounded-md pr-1 transition-colors",
                checked
                  ? "bg-[var(--reader-chip)]"
                  : "hover:bg-[var(--reader-chip)]",
              )}
            >
              <label className="flex min-h-11 flex-1 min-w-0 cursor-pointer items-center gap-2.5 pl-2.5 sm:min-h-9">
                <input
                  type="radio"
                  name="listening-voice"
                  value={voice.id}
                  checked={checked}
                  disabled={disabled}
                  onChange={() => {
                    silence();
                    choose(voice.id);
                  }}
                  onKeyDown={(event) => {
                    // Arrows choose; Space, which would only re-check it, plays it
                    if (event.key !== " ") return;
                    event.preventDefault();
                    toggleSample(voice.id);
                  }}
                  className="accent-[var(--reader-fg)]"
                />
                <span className="min-w-0 flex-1 py-1.5">
                  <span
                    className={cn(
                      "flex flex-wrap items-baseline justify-between gap-x-1 text-[13px]",
                      checked
                        ? "font-semibold text-[var(--reader-fg)]"
                        : "text-[var(--reader-fg-soft)]",
                    )}
                  >
                    <span className="break-words [overflow-wrap:anywhere]">
                      {voice.name}
                    </span>
                    <span className="text-[11.5px] font-normal tabular-nums">
                      {disabled
                        ? "Disconnected"
                        : isLocalVoice(voice.id)
                          ? "Free"
                          : voice.centsPerHour == null
                            ? "Custom rate"
                            : `~$${(voice.centsPerHour / 100).toFixed(2)}/h`}
                    </span>
                  </span>
                  <span className="block text-[11.5px] leading-snug text-[var(--reader-muted)] [overflow-wrap:anywhere]">
                    {voice.character} · {voice.provider}
                  </span>
                </span>
              </label>
              <button
                type="button"
                disabled={disabled || !sample}
                onClick={() => toggleSample(voice.id)}
                aria-label={
                  playing
                    ? `Stop the ${voice.name} sample`
                    : `Play a sample of ${voice.name}`
                }
                aria-pressed={playing}
                className="flex h-11 w-11 shrink-0 items-center justify-center rounded-md text-[var(--reader-muted)] hover:text-[var(--reader-fg)] sm:h-8 sm:w-8"
              >
                {playing ? <Square size={12} /> : <Play size={13} />}
              </button>
            </div>
          );
        })}
      </div>
      {speed && (
        <div className="flex items-center gap-2.5 pt-1">
          <label
            htmlFor="listening-speed"
            className="text-[13px] text-[var(--reader-fg-soft)]"
          >
            Speed
          </label>
          <input
            id="listening-speed"
            type="range"
            min={MIN_SPEED}
            max={MAX_SPEED}
            step={SPEED_STEP}
            value={speed.value}
            onChange={(event) => speed.onChange(Number(event.target.value))}
            aria-valuetext={formatSpeed(speed.value)}
            className="reader-range min-w-0 flex-1"
          />
          <output
            htmlFor="listening-speed"
            className="w-11 shrink-0 text-right font-mono text-[12px] tabular-nums text-[var(--reader-fg)]"
          >
            {formatSpeed(speed.value)}
          </output>
        </div>
      )}
      {chooseFailed && (
        <InlineError
          message="Couldn't change the voice."
          onRetry={() => choose(chooseFailed)}
        />
      )}
      {sampleError && (
        <InlineError
          message={sampleError.message}
          onRetry={() => toggleSample(sampleError.voice)}
        />
      )}
      <p className="text-[12.5px] leading-relaxed text-[var(--reader-fg-soft)]">
        <Link
          href="/account#voice-providers"
          onClick={onAddKey}
          className="inline-flex min-h-11 items-center underline underline-offset-2 sm:min-h-0"
        >
          {noKey ? "Connect a voice in Your account" : "Manage voice providers"}
        </Link>
        {noKey && !local && " or use the device voice."}
      </p>
    </div>
  );
}
