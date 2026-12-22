"use client";
import {
  ArrowUp,
  BookA,
  BookOpenText,
  Check,
  Copy,
  Feather,
  Maximize2,
  MessageCircleQuestion,
  MessagesSquare,
  RotateCcw,
  Trash2,
} from "lucide-react";
import { useRef, useState } from "react";
import type { CompanionThread } from "@/lib/companion";
import { onThisWebsite } from "@/lib/failure-copy";
import { definitionClueQuestion } from "@/lib/lookups";
import { answerLabel } from "@/lib/margin-answers";
import { modelName } from "@/lib/models";
import { CompanionAnswer } from "./companion-answer";
import { AiFailure } from "./connect-service";
import { DefinitionQuote } from "./definition-quote";
import { EnglishMeanings } from "./english-meanings";
import { InlineError } from "./in-place";
import { KeepButton } from "./keep-button";
import { CardQuote, cardIconButton, MarginCard } from "./margin-card";
import { ReaderPane } from "./reader-pane";

type ReaderTypography = NonNullable<
  React.ComponentProps<typeof ReaderPane>["style"]
>;

const MODES = {
  explain: { label: "Explain", Icon: BookOpenText },
  simplify: { label: "Simplify", Icon: Feather },
  define: { label: "Define", Icon: BookA },
  ask: { label: "Ask", Icon: MessageCircleQuestion },
  article: { label: "Article", Icon: MessagesSquare },
} as const;

function followUps(mode: CompanionThread["mode"]) {
  if (mode === "define")
    return [
      ["Why this meaning?", definitionClueQuestion],
      [
        "Another use",
        "Can you show a different use of the same word and explain what changes?",
      ],
    ];
  if (mode === "simplify")
    return [
      ["An example", "Can you give me a concrete example?"],
      [
        "What changed?",
        "Which details from the original get lost in this simpler version?",
      ],
    ];
  return [
    ["Find evidence", "Which passage best supports that reading?"],
    [
      "Test the claim",
      "What is the strongest objection to this argument, and does the author address it?",
    ],
  ];
}

function SelectedPassage({ thread }: { thread: CompanionThread }) {
  const { selection, usage } = thread;
  if (!selection) return null;
  if (thread.mode === "define")
    return (
      <DefinitionQuote
        key={thread.id}
        selection={selection}
        sentence={usage}
        offset={thread.usageOffset}
      />
    );
  return <CardQuote>{selection}</CardQuote>;
}

export function CompanionCard({
  thread,
  range,
  containerRef,
  layoutVersion,
  inline = false,
  onClose,
  onDelete,
  onFollowUp,
  onRegenerate,
  onStop,
  onJump,
  onKeep,
  onResync,
  isBook = false,
  readerTypography,
  wide = thread.mode === "article",
  onExpand,
  draft: controlledDraft,
  onDraftChange,
}: {
  thread: CompanionThread;
  /** The passage the answer is about, for the floating card to sit beside. */
  range?: Range | null;
  containerRef: React.RefObject<HTMLElement | null>;
  layoutVersion: number;
  /** Sits in the margin column or the text flow, which place it. */
  inline?: boolean;
  /** Folds the answer back into the margin. */
  onClose: () => void;
  onDelete: () => void;
  onFollowUp: (question: string) => void;
  onRegenerate: () => void;
  onStop?: () => void;
  onJump: (index: number) => boolean;
  onKeep: () => void;
  /** Writes the latest follow-up to the kept record again after a failed update. */
  onResync: () => void;
  /** A question about a whole book reads as one, not as an article. */
  isBook?: boolean;
  readerTypography?: ReaderTypography;
  wide?: boolean;
  onExpand?: () => void;
  draft?: string;
  onDraftChange?: (value: string) => void;
}) {
  const followUpField = useRef<HTMLInputElement>(null);
  const [missingSource, setMissingSource] = useState(false);
  const leavingForSource = useRef(false);
  const [localDraft, setLocalDraft] = useState("");
  const draft = controlledDraft ?? localDraft;
  const setDraft = onDraftChange ?? setLocalDraft;
  const [copied, setCopied] = useState(false);

  const { Icon } = MODES[thread.mode];
  const label = thread.annotation
    ? answerLabel(thread)
    : thread.mode === "article" && isBook
      ? "Book"
      : MODES[thread.mode].label;
  const streaming = thread.status === "streaming";
  const kept = Boolean(thread.savedId);
  // Kept now, or saved automatically before answers became temporary
  const saved = kept || Boolean(thread.legacyId);
  const transcript = thread.turns
    .filter((t) => t.role === "assistant")
    .map((t) => t.content.trim())
    .join("\n\n");
  const dictionaryOnly =
    thread.mode === "define" && thread.status === "error" && !transcript;
  const textLength = thread.turns.reduce((n, t) => n + t.content.length, 0);

  const copy = async () => {
    await navigator.clipboard.writeText(transcript);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1500);
  };
  const jumpToSource = (index: number) => {
    const found = onJump(index) !== false;
    setMissingSource(!found);
    if (!found) return;
    if (wide && window.matchMedia("(max-width: 1023px)").matches) {
      leavingForSource.current = true;
      onClose();
    }
  };

  const readable = wide || thread.mode === "define";
  const body = (
    <>
      <SelectedPassage thread={thread} />

      {thread.question && (
        <p
          className={`mb-3 font-medium text-[var(--reader-fg)] ${readable ? "text-[length:var(--reader-size)]" : "text-[14px]"}`}
        >
          {thread.question}
        </p>
      )}

      <div className={wide ? "space-y-6" : "space-y-4"}>
        {thread.turns.map((turn, i) => {
          const isLast = i === thread.turns.length - 1;
          if (turn.role === "user") {
            return (
              <div
                key={i}
                className="pt-3 border-t border-[var(--reader-border)]"
              >
                <p
                  className={`font-medium text-[var(--reader-fg)] ${readable ? "text-[length:var(--reader-size)]" : "text-[14px]"}`}
                >
                  {turn.content}
                </p>
              </div>
            );
          }
          if (!turn.content && streaming && isLast) {
            return (
              <div
                key={i}
                className="space-y-2 py-1"
                role="status"
                aria-label="Thinking"
              >
                <div className="companion-shimmer h-3 w-[92%] rounded" />
                <div className="companion-shimmer h-3 w-[78%] rounded" />
                <div className="companion-shimmer h-3 w-[60%] rounded" />
              </div>
            );
          }
          return (
            <CompanionAnswer
              key={i}
              text={turn.content}
              lead={i === 0 || thread.turns[i - 1]?.role === "user"}
              streaming={streaming && isLast}
              onJump={jumpToSource}
              readable={readable}
            />
          );
        })}
      </div>

      {dictionaryOnly && (
        <EnglishMeanings
          key={thread.id}
          selection={thread.selection}
          sentence={thread.usage}
          offset={thread.usageOffset}
        />
      )}

      {thread.planPaused && (
        <p
          role="status"
          className="mx-3 mb-2 text-[13px] text-[var(--ink-soft)]"
        >
          ChatGPT reported a limit.{" "}
          <a
            className="underline"
            href="https://chatgpt.com/settings/usage"
            target="_blank"
            rel="noreferrer"
          >
            Check usage
          </a>{" "}
          before you{" "}
          <a
            className="underline"
            href="/account/services#ai-providers"
            target="_blank"
            rel="noreferrer"
          >
            resume your plan
          </a>
          .
        </p>
      )}
      {missingSource && (
        <p
          role="status"
          className="mx-3 mb-2 text-[13px] text-[var(--ink-soft)]"
        >
          That paragraph isn’t in this part of the text.
        </p>
      )}
      {thread.status === "error" && (
        <div className="mt-3 flex items-center justify-between gap-3 text-[13px]">
          {dictionaryOnly && thread.errorCode === "no_provider" ? (
            <a
              href="/account/services#ai-providers"
              className="quiet-link"
              target="_blank"
              rel="noreferrer"
            >
              Connect a model for context
            </a>
          ) : (
            <AiFailure>
              <span className="text-[var(--danger)]">
                {thread.error && onThisWebsite(thread.error)}
              </span>
              <button
                type="button"
                onClick={onRegenerate}
                className="font-medium quiet-link"
              >
                Retry
              </button>
            </AiFailure>
          )}
        </div>
      )}
      {thread.syncFailed && (
        <div className="mt-3 text-[13px]">
          <InlineError
            message={thread.syncError ?? "Couldn't update the kept answer."}
            onRetry={onResync}
          />
        </div>
      )}
    </>
  );

  const footer = dictionaryOnly ? null : (
    <>
      <div className="flex items-center gap-1 px-4 pb-2 pt-1">
        <span className="truncate font-mono text-[10px] text-[var(--reader-muted)] opacity-80">
          {thread.model
            ? modelName(thread.model)
            : thread.annotation
              ? ""
              : "…"}
        </span>
        <div className="ml-auto flex items-center">
          {streaming && onStop && (
            <button
              type="button"
              onClick={onStop}
              className="px-2 text-[12px] quiet-link"
            >
              Stop
            </button>
          )}
          <KeepButton
            kept={kept}
            disabled={streaming || thread.keeping || thread.status !== "done"}
            thing="answer"
            onKeep={onKeep}
          />
          {!(thread.annotation && thread.turns.length === 1) && (
            <button
              type="button"
              onClick={onRegenerate}
              className={cardIconButton}
              disabled={streaming}
              aria-label="Regenerate"
              title="Regenerate"
            >
              <RotateCcw size={14} />
            </button>
          )}
          <button
            type="button"
            onClick={copy}
            className={cardIconButton}
            disabled={!transcript}
            aria-label="Copy answer"
            title="Copy answer"
          >
            {copied ? <Check size={14} /> : <Copy size={14} />}
          </button>
          <button
            type="button"
            onClick={onDelete}
            disabled={thread.keeping}
            className={cardIconButton}
            title={saved ? "Delete the saved answer" : "Dismiss"}
            aria-label={saved ? "Delete the saved answer" : "Dismiss"}
          >
            <Trash2 size={14} />
          </button>
        </div>
      </div>

      {thread.status === "done" && thread.turns.length === 1 && !draft && (
        <div className="mx-3 mb-2 flex flex-wrap gap-1.5">
          {followUps(thread.mode).map(([label, prompt]) => (
            <button
              type="button"
              key={label}
              title={prompt}
              onClick={() => {
                setDraft(prompt);
                followUpField.current?.focus({ preventScroll: true });
              }}
              className="min-h-10 sm:min-h-8 rounded-full border border-[var(--reader-border)] px-3 text-[12.5px] text-[var(--ink-soft)] hover:bg-[var(--reader-chip)] hover:text-[var(--ink)]"
            >
              {label}
            </button>
          ))}
        </div>
      )}
      <form
        className="focus-frame mx-3 mb-3 flex items-center gap-2 rounded-lg bg-[var(--reader-chip)] pl-3 pr-1 py-1 focus-within:ring-1 focus-within:ring-[var(--reader-focus)]"
        onSubmit={(e) => {
          e.preventDefault();
          if (streaming || thread.keeping || !draft.trim()) return;
          onFollowUp(draft);
          setDraft("");
        }}
      >
        <input
          ref={followUpField}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          placeholder="Ask a follow-up"
          aria-label="Ask a follow-up"
          className="flex-1 min-w-0 bg-transparent text-[16px] sm:text-[13px] outline-none placeholder:text-[var(--reader-muted)]"
        />
        <button
          type="submit"
          disabled={streaming || thread.keeping || !draft.trim()}
          aria-label="Send follow-up"
          className="w-10 h-10 sm:w-7 sm:h-7 flex items-center justify-center rounded-lg bg-[var(--ink)] text-[var(--reader-bg)] transition-opacity disabled:opacity-30"
        >
          <ArrowUp size={14} strokeWidth={2.5} />
        </button>
      </form>
    </>
  );

  const definitionStyle: Partial<ReaderTypography> = {
    "--reader-font": readerTypography?.fontFamily,
    "--reader-leading": readerTypography?.["--reader-leading"],
    "--reader-size": readerTypography?.["--reader-pane-size"],
  };
  const content =
    thread.mode === "define" ? (
      <div className="definition-prose" style={definitionStyle}>
        {body}
      </div>
    ) : (
      body
    );

  const title = (
    <>
      <Icon size={13} strokeWidth={2.25} />
      {label}
      {kept && <span className="font-normal opacity-70">· kept</span>}
    </>
  );
  if (wide) {
    return (
      <ReaderPane
        title={
          thread.mode === "article"
            ? `Ask the ${isBook ? "book" : "article"}`
            : `${label} passage`
        }
        onClose={onClose}
        focusFallback={containerRef}
        leavingForSource={leavingForSource}
        style={readerTypography}
      >
        <div className="mx-auto max-w-[68ch] font-sans">
          {content}
          {footer && (
            <div className="mt-8 border-t border-[var(--reader-border)] pt-3">
              {footer}
            </div>
          )}
        </div>
      </ReaderPane>
    );
  }

  return (
    <MarginCard
      inline={inline}
      containerRef={containerRef}
      layoutVersion={layoutVersion}
      anchorKey={range}
      getAnchorRect={() => range?.getBoundingClientRect() ?? null}
      title={title}
      headerAction={
        <button
          type="button"
          onClick={onExpand}
          aria-label="Read answer beside passage"
          title="Read beside passage"
          className="ml-1 flex h-7 w-7 items-center justify-center rounded hover:bg-[var(--reader-chip)]"
        >
          <Maximize2 size={13} />
        </button>
      }
      label={
        thread.mode === "article"
          ? isBook
            ? "Ask the book"
            : "Ask the article"
          : `${label} passage`
      }
      pinned={thread.mode === "article"}
      paragraphIndex={thread.paragraphIndex}
      onJump={onJump}
      onClose={onClose}
      body={content}
      footer={footer}
      scrollKey={thread.turns.length > 1 ? textLength : undefined}
    />
  );
}
