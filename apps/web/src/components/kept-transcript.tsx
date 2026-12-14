"use client";
import { api } from "@marginalia/backend/convex/_generated/api";
import type { Id } from "@marginalia/backend/convex/_generated/dataModel";
import { useQuery } from "convex/react";
import { useOffline } from "@/lib/offline/context";
import { isOfflineTempId } from "@/lib/offline/overlay";
import type { OfflineThread } from "@/lib/offline/types";
import { CompanionAnswer } from "./companion-answer";

/** Mount only when expanded: no transcript subscription exists for closed rows. */
export function LazyKeptTranscript({
  threadId,
  cachedThreads,
  onJump,
}: {
  threadId: Id<"companionThreads">;
  cachedThreads?: readonly OfflineThread[];
  onJump: (index: number) => void;
}) {
  const { status } = useOffline();
  const cached = cachedThreads?.find((thread) => thread._id === threadId);
  const remoteBody = useQuery(
    api.companionThreads.getBody,
    isOfflineTempId(threadId) ? "skip" : { threadId },
  );
  const body =
    remoteBody !== undefined
      ? remoteBody
      : cached
        ? {
            question: cached.question,
            turns: cached.turns,
            legacyOversized: false,
          }
        : status.isOfflineMode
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
