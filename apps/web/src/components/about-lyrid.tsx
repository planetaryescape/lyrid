"use client";
import { X } from "lucide-react";
import Link from "next/link";
import { useEffect, useId, useRef, useState } from "react";
import { SOURCE_URL } from "@/components/source-link";
import { lyridShowerStatus, triggerLyridShower } from "@/lib/lyrid-shower";

const LYRA_STARS = [
  { x: 58, y: 34, r: 3.1, name: "Vega" },
  { x: 86, y: 46, r: 1.7, name: "Epsilon" },
  { x: 108, y: 58, r: 1.6, name: "Zeta" },
  { x: 146, y: 44, r: 1.8, name: "Delta" },
  { x: 132, y: 78, r: 2.0, name: "Sheliak" },
  { x: 168, y: 66, r: 2.0, name: "Sulafat" },
] as const;

export function AboutLyrid({
  open,
  onClose,
}: {
  open: boolean;
  onClose: () => void;
}) {
  const titleId = useId();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [pulse, setPulse] = useState(0);

  useEffect(() => {
    if (!open) return;
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (!dialog.open) dialog.showModal();
    return () => {
      if (dialog.open) dialog.close();
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const dialog = dialogRef.current;
    if (!dialog) return;
    if ("closedBy" in HTMLDialogElement.prototype) return;
    const onBackdropClick = (event: MouseEvent) => {
      if (event.target !== dialog) return;
      const rect = dialog.getBoundingClientRect();
      const inside =
        rect.top <= event.clientY &&
        event.clientY <= rect.top + rect.height &&
        rect.left <= event.clientX &&
        event.clientX <= rect.left + rect.width;
      if (!inside) dialog.close();
    };
    dialog.addEventListener("click", onBackdropClick);
    return () => dialog.removeEventListener("click", onBackdropClick);
  }, [open]);

  if (!open) return null;

  const status = lyridShowerStatus();

  const launchMeteor = () => {
    setPulse((count) => count + 1);
    triggerLyridShower();
  };

  return (
    <dialog
      ref={dialogRef}
      {...({ closedby: "any" } as Record<string, string>)}
      aria-labelledby={titleId}
      onClose={onClose}
      className="m-auto w-[calc(100%-2rem)] max-w-md rounded-2xl border border-[var(--reader-border)] bg-[var(--reader-surface)] p-6 text-[var(--reader-fg)] shadow-xl backdrop:bg-black/40"
    >
      <div className="flex items-start justify-between gap-4">
        <div className="flex items-center gap-3">
          <img
            src="/icons/mark.svg"
            alt=""
            width={40}
            height={40}
            className="rounded-xl shrink-0"
          />
          <div>
            <p className="text-[11px] uppercase tracking-[0.14em] text-[var(--reader-muted)]">
              Planetary Escape
            </p>
            <h2 id={titleId} className="font-serif text-2xl leading-tight">
              Lyrid
            </h2>
          </div>
        </div>
        <button
          type="button"
          onClick={() => dialogRef.current?.close()}
          aria-label="Close"
          className="inline-flex h-10 w-10 items-center justify-center rounded-lg text-[var(--reader-muted)] hover:bg-[var(--reader-chip)] hover:text-[var(--reader-fg)]"
        >
          <X className="h-4 w-4" aria-hidden="true" />
        </button>
      </div>

      <button
        type="button"
        onClick={launchMeteor}
        aria-label="Send a Lyrid meteor across the sky"
        className="mt-5 relative block w-full overflow-hidden rounded-xl border border-[var(--reader-border)] bg-[#141824] px-4 py-3 text-left transition-opacity hover:opacity-95"
      >
        <svg viewBox="0 0 260 96" className="h-20 w-full" aria-hidden="true">
          <path
            d="M 58 34 L 86 46 L 108 58 L 132 78 L 168 66 L 146 44 L 108 58"
            fill="none"
            stroke="#7d9cf5"
            strokeOpacity="0.28"
            strokeWidth="1"
          />
          {LYRA_STARS.map((star) => (
            <circle
              key={star.name}
              cx={star.x}
              cy={star.y}
              r={star.r}
              fill={star.name === "Vega" ? "#f4f1ea" : "#b8cdff"}
            />
          ))}
          {pulse > 0 && (
            <g key={pulse}>
              <line
                x1="156"
                y1="14"
                x2="236"
                y2="78"
                stroke="#f4f1ea"
                strokeWidth="1.6"
                strokeLinecap="round"
                className="lyrid-chart-streak"
              />
            </g>
          )}
        </svg>
        <span className="mt-1 flex items-center justify-between text-[11px] text-[#a9b4cf]">
          <span>Lyra radiant · 18h 04m +34°</span>
          <span>{pulse > 0 ? "Meteor sent" : "Tap to watch"}</span>
        </span>
      </button>

      <div className="mt-5 space-y-3 text-sm leading-relaxed text-[var(--reader-fg-soft)]">
        <p>
          Every April, Earth crosses the dust trail left by comet C/1861 G1
          Thatcher. Around 21 and 22 April, meteors seem to radiate from the
          constellation Lyra. Observers have recorded the Lyrids since 687 BC,
          making them one of the oldest known meteor showers.
        </p>
        <p>
          Lyrid is a quiet reading desk. Open it with five minutes or an hour,
          read without a feed, and keep your notes beside the text.
        </p>
        <p>You can use Lyrid here, or host it yourself from the source code.</p>
        <p className="text-[13px] text-[var(--reader-muted)]">
          {status.sentence}
        </p>
      </div>

      <div className="mt-5 flex flex-wrap items-center gap-4 border-t border-[var(--reader-border)] pt-4 text-[13px] text-[var(--reader-muted)]">
        <a
          href={SOURCE_URL}
          target="_blank"
          rel="noreferrer"
          className="underline underline-offset-4 hover:text-[var(--reader-fg)]"
        >
          Source code
        </a>
        <Link
          href="/support"
          onClick={() => dialogRef.current?.close()}
          className="underline underline-offset-4 hover:text-[var(--reader-fg)]"
        >
          Support
        </Link>
        <Link
          href="/privacy"
          onClick={() => dialogRef.current?.close()}
          className="underline underline-offset-4 hover:text-[var(--reader-fg)]"
        >
          Privacy
        </Link>
      </div>
    </dialog>
  );
}
