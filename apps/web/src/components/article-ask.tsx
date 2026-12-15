"use client";
import * as Popover from "@radix-ui/react-popover";
import { AnimatePresence, motion } from "framer-motion";
import { ArrowUp, Globe, History, MessagesSquare, X } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { Keycap } from "@/components/keycap";
import type { ArticleHistoryItem } from "@/lib/margin-answers";
import type { AnswerDepth } from "@/lib/reader-settings";
import { useShortcuts } from "@/lib/shortcuts";
import { usePrefersReducedMotion } from "@/lib/use-margin-mode";
import { cn } from "@/lib/utils";

const MOVE = { duration: 0.24, ease: [0.2, 0.8, 0.2, 1] } as const;

function when(timestamp: number) {
  const minutes = Math.round((Date.now() - timestamp) / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  return new Date(timestamp).toLocaleDateString(undefined, {
    day: "numeric",
    month: "short",
  });
}

/**
 * Desktop pill and whole-article question editor. On phones the reading bar
 * opens the editor instead of leaving a floating trigger over the content.
 */
export function ArticleAsk({
  hidden,
  hideTrigger = false,
  open,
  onOpenChange: setOpen,
  onAsk,
  depth,
  onDepthChange,
  web,
  onWebChange,
  history,
  onOpen,
  noun = "article",
}: {
  /** What is being asked about: a book is answered from its outline and matching passages. */
  noun?: "article" | "book";
  hidden: boolean;
  hideTrigger?: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onAsk: (question: string) => boolean | Promise<boolean>;
  depth: AnswerDepth;
  onDepthChange: (depth: AnswerDepth) => void;
  web: boolean;
  onWebChange: (web: boolean) => void;
  /** Whole-article conversations, this visit's first. */
  history: ArticleHistoryItem[];
  onOpen: (id: string) => void;
}) {
  const reducedMotion = usePrefersReducedMotion();
  const historyHeadingId = useId();
  const [question, setQuestion] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  useShortcuts(
    {
      "/": () => {
        setOpen(true);
        window.setTimeout(
          () => inputRef.current?.focus({ preventScroll: true }),
          0,
        );
      },
    },
    !hidden,
    {
      help: { group: "Reading", keys: [["/", `Ask about the whole ${noun}`]] },
    },
  );

  useEffect(() => {
    if (!open || hidden) return;
    const frame = requestAnimationFrame(() =>
      inputRef.current?.focus({ preventScroll: true }),
    );
    return () => cancelAnimationFrame(frame);
  }, [open, hidden]);

  const submit = async () => {
    if (submitting || !question.trim()) return;
    setSubmitting(true);
    try {
      if ((await onAsk(question.trim())) === false) return;
      setQuestion("");
      setOpen(false);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <AnimatePresence>
      {!hidden && (!hideTrigger || open) && (
        <motion.div
          initial={reducedMotion ? false : { opacity: 0, y: 12 }}
          animate={{ opacity: 1, y: 0 }}
          exit={reducedMotion ? { opacity: 0 } : { opacity: 0, y: 12 }}
          transition={reducedMotion ? { duration: 0 } : { duration: 0.2 }}
          // Centred by the flex container: motion's inline transform would override a translate class
          className={cn(
            "article-ask fixed inset-x-3 z-30 justify-center pointer-events-none",
            open ? "flex" : "hidden sm:flex",
          )}
        >
          <div
            className={cn(
              "flex items-center gap-2 pointer-events-auto",
              open && "w-full max-w-[560px]",
            )}
          >
            <motion.div
              layout={!reducedMotion}
              transition={reducedMotion ? { duration: 0 } : MOVE}
              className={cn(
                "flex items-center p-1 font-sans reader-float shadow-[0_10px_30px_-8px_rgba(0,0,0,0.45)] ring-1 ring-black/5",
                open
                  ? "flex-1 min-w-0 rounded-lg md:rounded-full"
                  : "rounded-full",
              )}
            >
              {open ? (
                <form
                  id="article-question"
                  className="flex flex-wrap md:flex-nowrap items-center gap-1 px-2 md:pl-3 md:pr-0 w-full"
                  onSubmit={(e) => {
                    e.preventDefault();
                    void submit();
                  }}
                >
                  <MessagesSquare
                    size={15}
                    className="hidden md:block opacity-60 shrink-0"
                  />
                  <input
                    ref={inputRef}
                    readOnly={submitting}
                    value={question}
                    onChange={(e) => setQuestion(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.nativeEvent.isComposing || e.keyCode === 229)
                        return;
                      if (e.key === "Escape") setOpen(false);
                    }}
                    placeholder={`Ask about the whole ${noun}…`}
                    aria-label={`Ask about the whole ${noun}`}
                    className="w-full md:w-auto md:flex-1 md:min-w-0 h-11 md:h-auto bg-transparent text-[16px] md:text-[14px] outline-none placeholder:opacity-50"
                  />
                  <button
                    type="button"
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => onWebChange(!web)}
                    aria-pressed={web}
                    title="Let the model search the web if it helps"
                    className={cn(
                      "flex items-center gap-1 px-2 h-11 md:h-7 rounded-full text-[12px] transition-colors",
                      web
                        ? "bg-[var(--float-active-bg)] text-[var(--float-active-fg)]"
                        : "opacity-60 hover:opacity-100",
                    )}
                  >
                    <Globe size={12} />
                    Web
                  </button>
                  <div
                    role="radiogroup"
                    aria-label="Answer depth"
                    className="flex items-center rounded-full bg-[var(--float-chip-bg)] p-0.5 text-[12px]"
                  >
                    {(["quick", "deep"] as const).map((d) => (
                      <button
                        key={d}
                        type="button"
                        role="radio"
                        aria-checked={depth === d}
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => onDepthChange(d)}
                        className={cn(
                          "px-2.5 h-11 md:h-6 rounded-full capitalize transition-colors",
                          depth === d
                            ? "bg-[var(--float-active-bg)] text-[var(--float-active-fg)]"
                            : "opacity-60 hover:opacity-100",
                        )}
                      >
                        {d}
                      </button>
                    ))}
                  </div>
                  <button
                    type="submit"
                    disabled={submitting || !question.trim()}
                    aria-label="Send question"
                    className="w-11 h-11 md:w-8 md:h-8 ml-auto md:ml-1 shrink-0 flex items-center justify-center rounded-full bg-[var(--float-active-bg)] text-[var(--float-active-fg)] transition-opacity disabled:opacity-40"
                  >
                    <ArrowUp size={16} strokeWidth={2.5} />
                  </button>
                  <button
                    type="button"
                    aria-label="Close question"
                    onClick={() => setOpen(false)}
                    className="w-11 h-11 md:w-8 md:h-8 shrink-0 flex items-center justify-center rounded-full opacity-60 hover:opacity-100"
                  >
                    <X size={16} />
                  </button>
                </form>
              ) : (
                <button
                  type="button"
                  onClick={() => setOpen(true)}
                  className="flex items-center gap-2 h-11 md:h-8 pl-3 pr-2 rounded-full text-[13px] font-medium"
                >
                  <MessagesSquare size={14} />
                  Ask about this {noun}
                  <Keycap className="ml-1">/</Keycap>
                </button>
              )}
            </motion.div>

            {history.length > 0 && (
              <Popover.Root>
                <Popover.Trigger asChild>
                  <button
                    type="button"
                    title={`Earlier questions about this ${noun}`}
                    aria-label={`Earlier questions about this ${noun}`}
                    className="relative shrink-0 w-11 h-11 sm:w-10 sm:h-10 flex items-center justify-center rounded-full font-sans reader-float shadow-[0_10px_30px_-8px_rgba(0,0,0,0.45)] ring-1 ring-black/5"
                  >
                    <History size={15} />
                    <span className="absolute -top-1 -right-1 min-w-4 h-4 px-1 rounded-full bg-[var(--float-active-bg)] text-[var(--float-active-fg)] text-[9px] font-bold flex items-center justify-center">
                      {history.length}
                    </span>
                  </button>
                </Popover.Trigger>
                <Popover.Portal>
                  <Popover.Content
                    side="top"
                    align="end"
                    sideOffset={10}
                    collisionPadding={12}
                    aria-labelledby={historyHeadingId}
                    className="reader-popover z-50 w-[320px] max-h-[50dvh] overflow-y-auto overscroll-contain rounded-lg p-1.5 font-sans bg-[var(--reader-surface)] text-[var(--reader-fg)] ring-1 ring-[var(--reader-border)] shadow-[0_24px_60px_-24px_rgba(0,0,0,0.45)] outline-none"
                  >
                    <p
                      id={historyHeadingId}
                      className="px-2.5 pt-1.5 pb-1 text-[11px] font-medium uppercase tracking-wider text-[var(--reader-muted)]"
                    >
                      Earlier questions
                    </p>
                    {history.map((item) => (
                      <Popover.Close asChild key={item.id}>
                        <button
                          type="button"
                          onClick={() => {
                            setOpen(false);
                            onOpen(item.id);
                          }}
                          className="w-full text-left rounded-lg px-2.5 py-2 hover:bg-[var(--reader-chip)] transition-colors"
                        >
                          <span className="block text-[13px] leading-snug line-clamp-2">
                            {item.question}
                          </span>
                          <span className="mt-0.5 block text-[11px] text-[var(--reader-muted)]">
                            {item.when === undefined
                              ? "This visit"
                              : when(item.when)}
                            {item.questions > 1 &&
                              ` · ${item.questions} questions`}
                          </span>
                        </button>
                      </Popover.Close>
                    ))}
                  </Popover.Content>
                </Popover.Portal>
              </Popover.Root>
            )}
          </div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
