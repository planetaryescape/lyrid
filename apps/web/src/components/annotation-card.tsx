"use client";
import { api } from "@marginalia/backend/convex/_generated/api";
import type { Id } from "@marginalia/backend/convex/_generated/dataModel";
import { citedScriptureReferences } from "@marginalia/backend/scripture-references";
import { useMutation, useQuery } from "convex/react";
import {
  ArrowUp,
  ArrowUpRight,
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  EyeOff,
  MessageCircle,
  Trash2,
} from "lucide-react";
import { useState } from "react";
import type { CopiedSource } from "@/lib/margin-copy";
import { type AnnotationKind, kindLabel, kindOf } from "@/lib/margin-kinds";
import { isTypingTarget, overlayOpen, singleKeysOff } from "@/lib/shortcuts";
import { invalidateTopicSearchCache } from "@/lib/topic-search-cache";
import { useCopyMarginNote } from "@/lib/use-copy-margin-note";
import { cn, obsidianLink } from "@/lib/utils";
import { CompanionAnswer } from "./companion-answer";
import { InlineError } from "./in-place";
import { KeepButton } from "./keep-button";
import { CardQuote, cardIconButton, MarginCard } from "./margin-card";
import { ScriptureReferenceKeep } from "./scripture-study-result";

export interface Reflection {
  _id: string;
  contentPlain: string;
  createdAt: number;
  bodyDeferred?: boolean;
}

function DeferredReflection({
  id,
  fallback,
}: {
  id: string;
  fallback: string;
}) {
  const body = useQuery(api.userNotes.getBody, {
    noteId: id as Id<"userNotes">,
  });
  if (body === undefined) {
    if (typeof navigator !== "undefined" && navigator.onLine === false)
      return <>{fallback || "Available when you are back online."}</>;
    return <span role="status">Loading reflection…</span>;
  }
  return <>{body?.contentPlain ?? "This reflection is no longer available."}</>;
}

function ObsidianNoteLink({
  notePath,
  className,
}: {
  notePath: string;
  className?: string;
}) {
  return (
    <a
      href={obsidianLink(notePath)}
      className={cn(
        "inline-flex items-center gap-1 text-[12px] font-medium text-[var(--card-accent)] hover:underline",
        className,
      )}
    >
      {notePath.replace(/\.md$/, "").split("/").pop()}
      <ArrowUpRight size={12} />
    </a>
  );
}

function formatWhen(timestamp: number) {
  const minutes = Math.round((Date.now() - timestamp) / 60_000);
  if (minutes < 1) return "Just now";
  if (minutes < 60) return `${minutes} min ago`;
  return new Date(timestamp).toLocaleDateString(undefined, {
    day: "numeric",
    month: "short",
    year:
      new Date(timestamp).getFullYear() === new Date().getFullYear()
        ? undefined
        : "numeric",
  });
}

export interface AnnotationCardData {
  _id: string;
  type: AnnotationKind;
  fallacyName?: string;
  articleRefId?: string;
  anchorText: string;
  content: string;
  notePath?: string;
  noteExcerpt?: string;
  isShared?: boolean;
}

function ConnectedArticle({
  annotationId,
}: {
  annotationId: Id<"annotations">;
}) {
  const article = useQuery(api.annotations.referencedArticle, { annotationId });
  const save = useMutation(api.savedArticles.save);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(false);
  if (!article) return null;

  const onSave = async () => {
    if (saving || article.saved) return;
    setSaving(true);
    setError(false);
    try {
      await save({ articleId: article._id });
      invalidateTopicSearchCache();
    } catch {
      setError(true);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="mt-3 border-t border-[var(--reader-border)] pt-3">
      <p className="font-serif text-[15px] leading-snug text-[var(--reader-fg)]">
        {article.title}
      </p>
      <p className="mt-0.5 text-[12px] text-[var(--reader-muted)]">
        {article.estimatedReadMinutes
          ? `${article.estimatedReadMinutes} min · `
          : ""}
        {article.read ? "read" : "unread"}
      </p>
      <button
        type="button"
        onClick={onSave}
        disabled={saving || article.saved}
        className="mt-2 rounded-md border border-[var(--reader-border-strong)] px-2.5 py-1 text-[13px] text-[var(--reader-fg)] transition-colors hover:bg-[var(--reader-chip)] disabled:opacity-60"
      >
        {article.saved ? "Saved" : "Save for later"}
      </button>
      <p
        className="mt-1.5 text-[12px] text-[var(--reader-muted)]"
        role={error ? "alert" : undefined}
      >
        {error
          ? "Couldn't save that. Try again."
          : "Saved articles come back to you as picks. Nothing here opens a page."}
      </p>
    </div>
  );
}

function NoteSteps({
  place,
  onStep,
}: {
  place: { index: number; total: number };
  onStep: (delta: 1 | -1) => void;
}) {
  if (place.index === -1 || place.total < 2) return null;
  return (
    <span className="-ml-1.5 flex items-center text-[11px] tabular-nums text-[var(--reader-muted)]">
      <button
        type="button"
        onClick={() => onStep(-1)}
        disabled={place.index === 0}
        className={cardIconButton}
        aria-label="Previous margin note"
        title="Previous margin note (Shift+m)"
      >
        <ChevronUp size={14} />
      </button>
      {place.index + 1} of {place.total}
      <button
        type="button"
        onClick={() => onStep(1)}
        disabled={place.index === place.total - 1}
        className={cardIconButton}
        aria-label="Next margin note"
        title="Next margin note (m)"
      >
        <ChevronDown size={14} />
      </button>
    </span>
  );
}

export function AnnotationCard({
  annotation,
  paragraphIndex,
  reflections,
  containerRef,
  layoutVersion,
  onClose,
  onJump,
  onReflect,
  onDeleteReflection,
  kept,
  keeping,
  onKeep,
  onDiscuss,
  onDismiss,
  source,
  place,
  onStep,
  inline = false,
  scripture = false,
}: {
  annotation: AnnotationCardData;
  reflections: Reflection[];
  onReflect: (text: string) => Promise<void>;
  onDeleteReflection: (id: string) => void;
  kept: boolean;
  keeping: boolean;
  onKeep: () => void;
  onDiscuss?: () => void;
  onDismiss?: () => void;
  source?: CopiedSource;
  place?: { index: number; total: number };
  onStep?: (delta: 1 | -1) => void;
  paragraphIndex: number | null;
  containerRef: React.RefObject<HTMLElement | null>;
  layoutVersion: number;
  onClose: () => void;
  onJump: (index: number) => void;
  inline?: boolean;
  scripture?: boolean;
}) {
  const kind = kindOf(annotation.type);
  const label = kindLabel(annotation.type, annotation);
  const prompt = kind?.prompt ?? "Add your thoughts…";
  const heading = label.name.charAt(0).toUpperCase() + label.name.slice(1);
  const [draft, setDraft] = useState("");
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const { copied, copyFailed, copy } = useCopyMarginNote(annotation, source);

  const submit = async () => {
    const text = draft.trim();
    if (!text || saving) return;
    setSaving(true);
    setFailed(false);
    try {
      await onReflect(text);
      setDraft("");
    } catch {
      // The draft stays in the box; Retry sends it again
      setFailed(true);
    } finally {
      setSaving(false);
    }
  };

  const body = (
    <>
      <CardQuote>{annotation.anchorText}</CardQuote>
      <CompanionAnswer
        text={annotation.content}
        lead={false}
        streaming={false}
        onJump={onJump}
      />
      {scripture && <AnnotationScriptureKeeps annotation={annotation} />}
      {annotation.articleRefId && (
        // SAFETY: `_id` is the id of an annotation the page loaded from api.annotations.
        <ConnectedArticle annotationId={annotation._id as Id<"annotations">} />
      )}
      {annotation.noteExcerpt && (
        <figure className="mt-3 rounded-lg bg-[var(--reader-chip)] px-3 py-2.5">
          <blockquote className="font-serif italic text-[14px] leading-snug text-[var(--reader-fg-soft)]">
            {annotation.noteExcerpt}
          </blockquote>
          {annotation.notePath && (
            <figcaption className="mt-2">
              <ObsidianNoteLink notePath={annotation.notePath} />
            </figcaption>
          )}
        </figure>
      )}
      {!annotation.noteExcerpt && annotation.notePath && (
        <ObsidianNoteLink notePath={annotation.notePath} className="mt-3" />
      )}
      {reflections.length > 0 && (
        <div className="mt-4 pt-3 border-t border-[var(--reader-border)] space-y-3">
          <p className="text-[11px] font-medium uppercase tracking-wider text-[var(--reader-muted)]">
            {annotation.type === "question"
              ? "Your reflection"
              : "Your thoughts"}
          </p>
          {reflections.map((reflection) => (
            <div
              key={reflection._id}
              className="group relative pl-3 border-l-2 border-[var(--card-accent)]"
            >
              <p className="font-serif text-[15px] leading-relaxed whitespace-pre-wrap text-[var(--reader-fg)]">
                {reflection.bodyDeferred ? (
                  <DeferredReflection
                    id={reflection._id}
                    fallback={reflection.contentPlain}
                  />
                ) : (
                  reflection.contentPlain
                )}
              </p>
              <div className="mt-1 flex items-center gap-2">
                <span className="text-[11px] text-[var(--reader-muted)]">
                  {formatWhen(reflection.createdAt)}
                </span>
                <button
                  type="button"
                  onClick={() => onDeleteReflection(reflection._id)}
                  className={cn(
                    cardIconButton,
                    "min-h-6 min-w-6 sm:w-6 sm:h-6 opacity-60 [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover:opacity-100 group-focus-within:opacity-100 focus-visible:opacity-100",
                  )}
                  aria-label={
                    reflection.contentPlain
                      ? `Delete reflection: ${reflection.contentPlain.slice(0, 60)}`
                      : "Delete reflection"
                  }
                  title="Delete"
                >
                  <Trash2 size={11} />
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
    </>
  );

  const footer = (
    <>
      <div className="flex items-center px-3 pt-1">
        {place && onStep && <NoteSteps place={place} onStep={onStep} />}
        <span className="ml-auto flex items-center">
          <KeepButton
            kept={kept}
            disabled={keeping}
            thing="note"
            onKeep={onKeep}
          />
          {onDiscuss && (
            <button
              type="button"
              onClick={onDiscuss}
              className={cardIconButton}
              title="Discuss this note"
              aria-label="Discuss this note"
            >
              <MessageCircle size={14} />
            </button>
          )}
          <button
            type="button"
            onClick={() => void copy()}
            className={cardIconButton}
            title="Copy the passage and this note"
            aria-label="Copy the passage and this note"
          >
            {copied ? <Check size={14} /> : <Copy size={14} />}
          </button>
          {onDismiss && (
            <button
              type="button"
              onClick={onDismiss}
              className={cardIconButton}
              title="Hide this note"
              aria-label="Hide this note"
            >
              <EyeOff size={14} />
            </button>
          )}
        </span>
      </div>
      {copyFailed && (
        <div className="mx-3 mt-1">
          <InlineError
            message="Couldn't copy this note."
            onRetry={() => void copy()}
          />
        </div>
      )}
      {failed && (
        <div className="mx-3 mt-1">
          <InlineError
            message="Couldn't save your reflection."
            onRetry={() => void submit()}
            busy={saving}
          />
        </div>
      )}
      <form
        className="focus-frame mx-3 mb-3 mt-1 flex items-end gap-2 rounded-lg bg-[var(--reader-chip)] pl-3 pr-1 py-1 focus-within:ring-1 focus-within:ring-[var(--card-accent)]"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <textarea
          value={draft}
          rows={1}
          onChange={(e) => {
            setDraft(e.target.value);
            e.target.style.height = "auto";
            e.target.style.height = `${Math.min(e.target.scrollHeight, 180)}px`;
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
              e.preventDefault();
              submit();
            }
          }}
          placeholder={prompt}
          aria-label={prompt.replace("…", "")}
          className="flex-1 min-w-0 resize-none bg-transparent py-1.5 font-serif text-[15px] leading-snug outline-none placeholder:font-sans placeholder:text-[13px] placeholder:text-[var(--reader-muted)]"
        />
        <button
          type="submit"
          disabled={!draft.trim() || saving}
          aria-label="Save"
          title="Save (⌘↵)"
          className="mb-0.5 w-7 h-7 shrink-0 flex items-center justify-center rounded-lg bg-[var(--card-accent)] text-white transition-opacity disabled:opacity-30"
        >
          <ArrowUp size={14} strokeWidth={2.5} />
        </button>
      </form>
    </>
  );

  return (
    <MarginCard
      inline={inline}
      onKeyDown={(event) => {
        if (
          !onStep ||
          singleKeysOff() ||
          overlayOpen() ||
          event.defaultPrevented ||
          event.nativeEvent.isComposing ||
          event.key.toLowerCase() !== "m" ||
          event.metaKey ||
          event.ctrlKey ||
          event.altKey ||
          isTypingTarget(event.target)
        )
          return;
        event.preventDefault();
        onStep(event.shiftKey ? -1 : 1);
      }}
      containerRef={containerRef}
      layoutVersion={layoutVersion}
      anchorKey={annotation._id}
      getAnchorRect={() =>
        containerRef.current
          ?.querySelector(
            `[data-annotation-id="${CSS.escape(annotation._id)}"]`,
          )
          ?.getBoundingClientRect() ?? null
      }
      accent={kind?.color}
      title={
        <>
          {kind && (
            <span
              className="w-1.5 h-1.5 rounded-full bg-[var(--card-accent)]"
              aria-hidden
            />
          )}
          {/* One run of text, so a long label wraps with its family instead of beside it */}
          <span className="min-w-0">
            {heading}
            {label.family && (
              <span className="font-normal text-[var(--reader-muted)]">
                {" · "}
                {label.family}
              </span>
            )}
          </span>
        </>
      }
      label={`${heading} annotation`}
      paragraphIndex={paragraphIndex}
      onJump={onJump}
      onClose={onClose}
      body={<div className="pb-1">{body}</div>}
      footer={footer}
      scrollKey={reflections.length}
    />
  );
}

function AnnotationScriptureKeeps({
  annotation,
}: {
  annotation: AnnotationCardData;
}) {
  const keep = useMutation(api.scriptureKeeps.keep);
  const references = citedScriptureReferences(annotation.content);
  if (!references.length) return null;
  return (
    <div className="mt-4 border-t border-[var(--reader-border)] pt-3 font-sans text-[13px]">
      <p className="text-[var(--ink-muted)]">
        Passages cited in this margin note. These connections are not verified
        Study findings.
      </p>
      {references.map((reference) => (
        <div key={reference.passageId} className="mt-3">
          <p>{reference.reference}</p>
          <ScriptureReferenceKeep
            onKeep={async () => {
              // SAFETY: This ID is from an authenticated annotation preview; the mutation rechecks source ownership and citation membership.
              await keep({
                annotationId: annotation._id as Id<"annotations">,
                referenceKey: reference.passageId,
              });
            }}
          />
        </div>
      ))}
    </div>
  );
}
