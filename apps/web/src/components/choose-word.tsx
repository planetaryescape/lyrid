"use client";

import { X } from "lucide-react";
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { occurrencesBefore } from "@/lib/lookups";
import { findOccurrenceRange, rangeText } from "@/lib/text-range";

export function ChooseWord({
  passage,
  onChoose,
  onClose,
}: {
  passage: Range;
  onChoose: (range: Range) => void;
  onClose: () => void;
}) {
  const [failed, setFailed] = useState(false);
  const container = useRef<HTMLDivElement>(null);
  const text = useMemo(() => rangeText(passage), [passage]);
  const parts = useMemo(
    () =>
      Array.from(
        new Intl.Segmenter(undefined, { granularity: "word" }).segment(text),
      ),
    [text],
  );
  const firstWord = parts.find((part) => part.isWordLike);
  const [active, setActive] = useState(firstWord?.index);
  useLayoutEffect(() => {
    const panel = container.current;
    const first = panel?.querySelector<HTMLButtonElement>("[data-word]");
    (first ?? panel?.querySelector("button"))?.focus({ preventScroll: true });
  }, []);

  function choose(word: string, index: number) {
    const paragraph = passage.commonAncestorContainer;
    if (
      paragraph instanceof HTMLElement &&
      paragraph.isConnected &&
      rangeText(passage) === text
    ) {
      const offset = occurrencesBefore(text.slice(0, index), word);
      const range = findOccurrenceRange(paragraph, word, paragraph, offset);
      if (range && rangeText(range) === word) return onChoose(range);
    }
    setFailed(true);
  }

  return (
    <div
      ref={container}
      data-choose-word
      className="w-[min(24rem,calc(100vw-24px))] rounded-xl bg-[var(--reader-surface)] p-3 text-[var(--reader-fg)] shadow-lg ring-1 ring-[var(--reader-border)]"
    >
      <div className="flex items-center justify-between gap-2 pl-1 font-sans text-sm font-medium">
        Choose a word to define
        <button
          type="button"
          aria-label="Close word picker"
          className="flex size-9 items-center justify-center rounded-full hover:bg-[var(--reader-chip)]"
          onKeyDown={(event) => {
            if (event.key !== "Escape") return;
            event.stopPropagation();
            onClose();
          }}
          onClick={onClose}
        >
          <X size={16} />
        </button>
      </div>
      <div className="max-h-[min(17rem,45dvh)] overflow-y-auto overscroll-contain p-1 text-[length:var(--reader-size,18px)] leading-[2] [font-family:var(--reader-font,serif)]">
        {parts.map(({ segment, index, isWordLike }) =>
          isWordLike ? (
            <button
              key={index}
              data-word
              type="button"
              tabIndex={active === index ? 0 : -1}
              onFocus={() => setActive(index)}
              className="inline break-words rounded-sm text-left [overflow-wrap:anywhere] hover:bg-[var(--reader-chip)] focus-visible:bg-[var(--reader-chip)] focus-visible:underline focus-visible:underline-offset-4"
              onKeyDown={(event) => {
                const button = event.currentTarget;
                const buttons =
                  container.current?.querySelectorAll<HTMLButtonElement>(
                    "[data-word]",
                  );
                if (!buttons) return;
                const next = {
                  ArrowRight: button.nextElementSibling,
                  ArrowDown: button.nextElementSibling,
                  ArrowLeft: button.previousElementSibling,
                  ArrowUp: button.previousElementSibling,
                  Home: buttons[0],
                  End: buttons[buttons.length - 1],
                }[event.key];
                event.stopPropagation();
                if (event.key === "Escape") return onClose();
                if (next === undefined) return;
                event.preventDefault();
                if (next instanceof HTMLElement) next.focus();
              }}
              onClick={() => choose(segment, index)}
            >
              {segment}
            </button>
          ) : (
            segment
          ),
        )}
      </div>
      {(failed || !firstWord) && (
        <p role="alert" className="mt-2 px-1 font-sans text-sm">
          Select a word in the article and try again.
        </p>
      )}
    </div>
  );
}
