import "./zod-config";
import {
  furthestParagraph,
  mergeDwell,
  mergePageCredit,
  type ReadingCheckpoint,
  readingCheckpointSchema,
} from "@marginalia/backend/reading-activity";
import { ARTICLE_NOT_FOUND } from "@marginalia/backend/refusals";
import { ConvexError } from "convex/values";
import { z } from "zod";
import { tokenSessionGeneration } from "./convex-token";

const queuedCheckpointSchema = readingCheckpointSchema.extend({
  readerId: z.string().min(1).optional().catch(undefined),
});
export type QueuedCheckpoint = z.infer<typeof queuedCheckpointSchema>;

export function parseCheckpoints(raw: string | null): QueuedCheckpoint[] {
  let value: unknown;
  try {
    value = JSON.parse(raw ?? "[]");
  } catch {
    return [];
  }
  return Array.isArray(value)
    ? value.flatMap((entry) => {
        const parsed = queuedCheckpointSchema.safeParse(entry);
        return parsed.success ? [parsed.data] : [];
      })
    : [];
}
const sameVisitDay = (a: ReadingCheckpoint, b: ReadingCheckpoint) =>
  a.visitId === b.visitId &&
  a.day === b.day &&
  a.articleId === b.articleId &&
  a.startedAt === b.startedAt;

export function mergeCheckpoint(
  queue: QueuedCheckpoint[],
  snapshot: QueuedCheckpoint,
): QueuedCheckpoint[] {
  const old = queue.find((entry) => sameVisitDay(entry, snapshot));
  const merged = old
    ? {
        ...old,
        readerId: snapshot.readerId ?? old.readerId,
        sessionId: snapshot.sessionId ?? old.sessionId,
        sessionKey: snapshot.sessionKey ?? old.sessionKey,
        requestedMinutes: snapshot.requestedMinutes ?? old.requestedMinutes,
        updatedAt: Math.max(old.updatedAt, snapshot.updatedAt),
        activeTimeMs: Math.max(old.activeTimeMs, snapshot.activeTimeMs),
        visibleTimeMs: Math.max(old.visibleTimeMs, snapshot.visibleTimeMs),
        timeSpentMs: Math.max(old.timeSpentMs, snapshot.timeSpentMs),
        maxScrollPercent: Math.max(
          old.maxScrollPercent,
          snapshot.maxScrollPercent,
        ),
        paragraphIndex: furthestParagraph(old, snapshot),
        annotationsOpened: [
          ...new Set([...old.annotationsOpened, ...snapshot.annotationsOpened]),
        ].slice(0, 128),
        finished: old.finished || snapshot.finished,
        dwell: mergeDwell(old.dwell, snapshot.dwell),
        pageCredit: mergePageCredit(old.pageCredit, snapshot.pageCredit),
      }
    : snapshot;
  return [
    ...queue.filter((entry) => !sameVisitDay(entry, snapshot)),
    merged,
  ].slice(-64);
}
const dwellAhead = (
  entry: Record<string, number> | undefined,
  sent: Record<string, number> | undefined,
) => Object.entries(entry ?? {}).some(([key, ms]) => ms > (sent?.[key] ?? 0));

export function acknowledgeCheckpoint(
  queue: QueuedCheckpoint[],
  sent: ReadingCheckpoint,
) {
  return queue.filter(
    (entry) =>
      !sameVisitDay(entry, sent) ||
      entry.sessionId !== sent.sessionId ||
      entry.sessionKey !== sent.sessionKey ||
      entry.updatedAt > sent.updatedAt ||
      entry.activeTimeMs > sent.activeTimeMs ||
      entry.visibleTimeMs > sent.visibleTimeMs ||
      entry.timeSpentMs > sent.timeSpentMs ||
      entry.maxScrollPercent > sent.maxScrollPercent ||
      (entry.paragraphIndex !== undefined &&
        entry.paragraphIndex !== sent.paragraphIndex) ||
      entry.annotationsOpened.some(
        (id) => !sent.annotationsOpened.includes(id),
      ) ||
      dwellAhead(entry.dwell, sent.dwell) ||
      (entry.pageCredit !== undefined &&
        (sent.pageCredit?.sourceId !== entry.pageCredit.sourceId ||
          mergePageCredit(entry.pageCredit, sent.pageCredit)?.coverage !==
            sent.pageCredit.coverage ||
          entry.pageCredit.visualTimeMs > sent.pageCredit.visualTimeMs)) ||
      (entry.finished && !sent.finished),
  );
}

const QUEUE_KEY = "marginalia-reading-checkpoints-v3";
const OLDER_QUEUE_KEYS = [
  "marginalia-reading-checkpoints-v1",
  "marginalia-reading-checkpoints-v2",
];
const UNCLAIMED_MS = 30 * 24 * 60 * 60_000;
const refusedThisVisit = new Set<string>();
const refusalKey = (readerId: string | null, entry: ReadingCheckpoint) =>
  `${readerId}:${entry.visitId}:${entry.day}:${entry.articleId}`;
let fallback: QueuedCheckpoint[] = [];
let tail: Promise<void> = Promise.resolve();
let priorityPending = 0;

function readQueue() {
  try {
    return [...OLDER_QUEUE_KEYS, QUEUE_KEY]
      .flatMap((key) => parseCheckpoints(localStorage.getItem(key)))
      .reduce(mergeCheckpoint, fallback);
  } catch {
    return fallback;
  }
}
function writeQueue(queue: QueuedCheckpoint[]) {
  fallback = queue;
  try {
    localStorage.setItem(QUEUE_KEY, JSON.stringify(queue));
  } catch {
    /* Live in-memory delivery still works. */
  }
}
const belongsTo = (readerId: string | null) => (entry: QueuedCheckpoint) =>
  !entry.readerId || entry.readerId === readerId;

export function queuedPlace(articleId: string, readerId: string | null) {
  return readQueue()
    .filter(belongsTo(readerId))
    .filter((entry) => entry.articleId === articleId)
    .reduce<{ percent: number; paragraphIndex?: number } | null>(
      (furthest, entry) =>
        entry.maxScrollPercent > (furthest?.percent ?? 0)
          ? {
              percent: entry.maxScrollPercent,
              paragraphIndex: entry.paragraphIndex,
            }
          : furthest,
      null,
    );
}
export function queueCheckpoints(
  snapshots: ReadingCheckpoint[],
  readerId: string | null,
) {
  writeQueue(
    snapshots
      .map((snapshot) => (readerId ? { ...snapshot, readerId } : snapshot))
      .reduce(mergeCheckpoint, readQueue()),
  );
}

function changeOlderQueues(
  change: (queue: QueuedCheckpoint[]) => QueuedCheckpoint[],
) {
  try {
    for (const key of OLDER_QUEUE_KEYS) {
      const older = localStorage.getItem(key);
      if (older)
        localStorage.setItem(
          key,
          JSON.stringify(change(parseCheckpoints(older))),
        );
    }
  } catch {
    /* The in-memory queue still retains unsent work. */
  }
}

export function forgetCheckpoints(readerId: string) {
  const others = (queue: QueuedCheckpoint[]) =>
    queue.filter((entry) => entry.readerId !== readerId);
  writeQueue(others(readQueue()));
  changeOlderQueues(others);
}

const articleGone = z.object({ code: z.literal(ARTICLE_NOT_FOUND) });
const articleIsGone = (error: unknown) =>
  error instanceof ConvexError && articleGone.safeParse(error.data).success;

/** One foreground sender across startup, online, periodic, cleanup and Done.
 * Done sends its own cumulative snapshots first, never a backlog of other visits.
 * Queue changes are persisted once per batch; acknowledgements re-read newer state.
 */
export function drainCheckpoints(
  send: (entry: ReadingCheckpoint) => Promise<void>,
  readerId: string | null,
  priority?: ReadingCheckpoint[],
) {
  if (priority) priorityPending++;
  const session = tokenSessionGeneration();
  const sameSession = () => tokenSessionGeneration() === session;
  const run = tail
    .catch(() => {})
    .then(async () => {
      if (globalThis.navigator?.onLine === false)
        throw new Error(
          "Reading activity is saved on this device. Reconnect to finish.",
        );
      const batch: QueuedCheckpoint[] =
        priority ??
        readQueue()
          .filter(belongsTo(readerId))
          .filter(
            (entry) => !refusedThisVisit.has(refusalKey(readerId, entry)),
          );
      const acknowledged: ReadingCheckpoint[] = [];
      try {
        for (const entry of batch) {
          if ((!priority && priorityPending) || !sameSession()) break;
          const { readerId: owner, ...checkpoint } = entry;
          try {
            await send(checkpoint);
          } catch (error) {
            if (priority || !articleIsGone(error) || !sameSession())
              throw error;
            if (!owner && Date.now() - entry.updatedAt < UNCLAIMED_MS) {
              refusedThisVisit.add(refusalKey(readerId, entry));
              continue;
            }
          }
          acknowledged.push(checkpoint);
        }
      } finally {
        if (acknowledged.length) {
          writeQueue(acknowledged.reduce(acknowledgeCheckpoint, readQueue()));
          changeOlderQueues((queue) =>
            acknowledged.reduce(acknowledgeCheckpoint, queue),
          );
        }
      }
    });
  const settled = run.finally(() => {
    if (priority) priorityPending--;
  });
  tail = settled;
  return settled;
}
