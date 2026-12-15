"use client";
import { api } from "@marginalia/backend/convex/_generated/api";
import { useQuery } from "convex/react";
import type { KeptThread } from "@/lib/notes-groups";
import { useOffline } from "@/lib/offline/context";
import { isOfflineTempId, pendingAnswer } from "@/lib/offline/overlay";
import type { OfflineThread } from "@/lib/offline/types";
import { CompanionAnswer } from "./companion-answer";

/** Mount only when expanded: no transcript subscription exists for closed rows. */
export function LazyKeptTranscript({
  thread,
  cachedThreads,
  onJump,
}: {
  thread: KeptThread;
  cachedThreads?: readonly OfflineThread[];
  onJump: (index: number) => void;
}) {
  const { status, outbox } = useOffline();
  const { _id: threadId, question, articleId, unitIndex } = thread;
  const pending = pendingAnswer(outbox, threadId, articleId, unitIndex);
  const cached = cachedThreads?.find((row) => row._id === threadId);
  const localOnly =
    !!pending || isOfflineTempId(threadId) || status.isOfflineMode;
  const remoteBody = useQuery(
    api.companionThreads.getBody,
    localOnly ? "skip" : { threadId },
  );
  if (pending?.type === "answer.update")
    return (
      <KeptTranscript
        thread={{ question, turns: pending.turns }}
        onJump={onJump}
      />
    );
  if (pending?.type === "answer.keep")
    return <KeptTranscript thread={pending.answer} onJump={onJump} />;
  if (pending?.type === "answer.remove") return null;
  const body =
    remoteBody !== undefined
      ? remoteBody
      : cached
        ? {
            question: cached.question,
            turns: cached.turns,
            legacyOversized: false,
          }
        : localOnly
          ? null
          : undefined;
  if (body === undefined) return <p role="status">Loading answer…</p>;
  if (body === null)
    return <p role="status">This answer is no longer available.</p>;
  return (
    <>
      {body.legacyOversized && (
        <p role="status">
          This older conversation is larger than the current save limit. The
          complete saved conversation is shown.
        </p>
      )}
      <KeptTranscript thread={body} onJump={onJump} />
    </>
  );
}

/** A kept answer's conversation: the question, each answer and each follow-up. */
export function KeptTranscript({
  thread,
  onJump,
}: {
  thread: {
    question?: string;
    turns: { role: "user" | "assistant"; content: string }[];
  };
  onJump: (index: number) => void;
}) {
  return (
    <div className="space-y-3">
      {thread.question && (
        <p className="text-[14px] font-medium text-[var(--reader-fg)]">
          {thread.question}
        </p>
      )}
      {thread.turns.map((turn, i) =>
        turn.role === "user" ? (
          <p
            key={i}
            className="border-t border-[var(--reader-border)] pt-3 text-[14px] font-medium text-[var(--reader-fg)]"
          >
            {turn.content}
          </p>
        ) : (
          <CompanionAnswer
            key={i}
            text={turn.content}
            lead={false}
            streaming={false}
            onJump={onJump}
          />
        ),
      )}
    </div>
  );
}
