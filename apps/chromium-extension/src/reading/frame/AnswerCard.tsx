import type { AnswerMode, PassageInput, Turn } from "@lyrid/capture/reading";
import {
  BookA,
  BookOpenText,
  Feather,
  MessageCircleQuestion,
  MessagesSquare,
  RotateCcw,
  Square,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { conversationFull } from "./api";
import { answerModeLabel } from "./kinds";
import { MarkdownText } from "./markdown";
import {
  CloseBtn,
  Composer,
  CopyBtn,
  Ic,
  InlineError,
  KeepBtn,
  Skeleton,
  useDraft,
} from "./ui";

export interface LiveAnswerState {
  id: string;
  answerId: string | null;
  mode: AnswerMode;
  passage: PassageInput | null;
  sentence: string;
  top: number;
  phase: "asking" | "streaming" | "done" | "error";
  turns: Turn[];
  error: string | null;
  errorCode: string | null;
  keepError: string | null;
  removeFailed?: boolean;
  keptId: string | null;
  keeping: boolean;
}

const MODE_ICON = {
  explain: BookOpenText,
  simplify: Feather,
  define: BookA,
  ask: MessageCircleQuestion,
  article: MessagesSquare,
} as const;

export function AnswerCard({
  articleId,
  answer,
  settingsUrl,
  onSendQuestion,
  onStop,
  onRetry,
  onToggleKeep,
  onRetrySyncKeep,
  onClose,
  onJumpParagraph,
  onDraftDirty,
}: {
  articleId: string;
  answer: LiveAnswerState;
  settingsUrl: string;
  onSendQuestion: (question: string) => void;
  onStop: () => void;
  onRetry: () => void;
  onToggleKeep: () => void;
  onRetrySyncKeep: () => void;
  onClose: () => void;
  onJumpParagraph: (paragraphIndex: number) => void;
  onDraftDirty?: (dirty: boolean) => void;
}) {
  const Icon = MODE_ICON[answer.mode];
  const [draft, updateDraft, clear] = useDraft(
    articleId,
    `answer:${answer.answerId ?? answer.id}`,
  );
  const [copyError, setCopyError] = useState(false);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const cardRef = useRef<HTMLDivElement>(null);
  const initialPhaseRef = useRef(answer.phase);
  initialPhaseRef.current = answer.phase;

  useEffect(() => {
    onDraftDirty?.(draft.trim().length > 0);
  }, [draft, onDraftDirty]);

  useEffect(() => {
    if (!answer.id) return;
    const frame = requestAnimationFrame(() => {
      if (initialPhaseRef.current === "asking" && inputRef.current) {
        inputRef.current.focus({ preventScroll: true });
      } else {
        cardRef.current?.focus({ preventScroll: true });
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [answer.id]);

  const submitDraft = () => {
    const trimmed = draft.trim();
    if (!trimmed || answer.phase === "streaming") return;
    clear();
    onSendQuestion(trimmed);
    requestAnimationFrame(() =>
      cardRef.current?.focus({ preventScroll: true }),
    );
  };

  const transcript = answer.turns
    .filter((t) => t.role === "assistant")
    .map((t) => t.content.trim())
    .filter(Boolean)
    .join("\n\n");

  const streaming = answer.phase === "streaming";
  const kept = Boolean(answer.keptId);
  const canKeep =
    !streaming &&
    !answer.keeping &&
    answer.turns.some(
      (t) => t.role === "assistant" && t.content.trim().length > 0,
    );
  const full = conversationFull(answer.turns);
  const titleText = answerModeLabel(answer.mode);

  return (
    <div
      ref={cardRef}
      tabIndex={-1}
      className="card card-answer"
      role="region"
      aria-label={`${titleText} answer`}
      data-hit-rect="true"
    >
      <div className="card-header">
        <span className="card-title card-title-pencil">
          <Ic as={Icon} size={14} />
          <span>{titleText}</span>
          {kept && <span className="card-title-muted">· kept</span>}
        </span>
        <CloseBtn onClick={onClose} label="Close answer" />
      </div>

      <div className="card-body">
        {answer.passage?.text && (
          <blockquote
            className={
              answer.phase === "asking"
                ? "card-quote card-quote-one"
                : "card-quote"
            }
          >
            {answer.passage.text}
          </blockquote>
        )}

        {answer.turns.length > 0 && (
          <div className="answer-turns">
            {answer.turns.map((turn, idx) => {
              const isLast = idx === answer.turns.length - 1;
              if (turn.role === "user") {
                return (
                  <p key={idx} className="answer-question">
                    {turn.content}
                  </p>
                );
              }
              if (!turn.content && streaming && isLast) {
                return <Skeleton key={idx} />;
              }
              return (
                <MarkdownText
                  key={idx}
                  text={turn.content}
                  lead={idx === 0 || answer.turns[idx - 1]?.role === "user"}
                  streaming={streaming && isLast}
                  onJump={onJumpParagraph}
                />
              );
            })}
          </div>
        )}

        {answer.phase === "error" && (
          <InlineError
            message={
              answer.errorCode === "no_service"
                ? "Connect a service in Lyrid to ask questions."
                : (answer.error ?? "Could not finish that answer.")
            }
            href={answer.errorCode === "no_service" ? settingsUrl : null}
            linkLabel="Open Lyrid settings"
            action="Try again"
            onAction={onRetry}
          />
        )}

        {answer.keepError && (
          <InlineError
            message={answer.keepError}
            action="Try again"
            onAction={
              answer.keptId && !answer.removeFailed
                ? onRetrySyncKeep
                : onToggleKeep
            }
          />
        )}

        {copyError && <InlineError message="Could not copy answer." />}
      </div>

      {answer.phase !== "asking" && (
        <div className="card-actions">
          {streaming ? (
            <button
              type="button"
              className="text-btn text-btn-flush"
              onClick={onStop}
            >
              <Ic as={Square} size={12} />
              Stop
            </button>
          ) : (
            <KeepBtn
              kept={kept}
              disabled={!canKeep}
              onClick={onToggleKeep}
              thing="answer"
            />
          )}
          <div className="card-actions-end">
            {!streaming && answer.turns.length > 0 && (
              <button
                type="button"
                className="icon-btn"
                onClick={onRetry}
                aria-label="Try again"
                title="Try again"
              >
                <Ic as={RotateCcw} size={14} />
              </button>
            )}
            <CopyBtn
              text={transcript}
              label="Copy answer"
              onError={() => setCopyError(true)}
            />
          </div>
        </div>
      )}

      <Composer
        inputRef={inputRef}
        rows={answer.phase === "asking" ? 2 : 1}
        value={draft}
        onChange={updateDraft}
        onSubmit={submitDraft}
        disabled={streaming || full}
        placeholder={
          full
            ? "This conversation is full. Select the text to ask again."
            : answer.phase === "asking"
              ? "Ask about this passage…"
              : "Ask a follow-up…"
        }
        label={
          answer.phase === "asking"
            ? "Ask about this passage"
            : "Ask a follow-up"
        }
        sendLabel={
          answer.phase === "asking" ? "Send question" : "Send follow-up"
        }
      />
    </div>
  );
}
