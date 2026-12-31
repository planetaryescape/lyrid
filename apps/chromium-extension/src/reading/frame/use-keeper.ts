import type { KeepInput, KeptAnswer, Turn } from "@lyrid/capture/reading";
import { useMemo, useRef, useState } from "react";
import type { ReadingSession } from "../bridge";
import { keepItem, ReadingApiError, removeKept } from "./api";
import type { ReadingController } from "./use-reading-session";

export type AnswerInput = Extract<KeepInput, { answerId: string }>;

export interface KeepFailure {
  message: string;
  removing: boolean;
}

export interface KeepStatus {
  busy: boolean;
  failure: KeepFailure | null;
}

interface Job {
  wish: "keep" | "remove";
  latest: AnswerInput | null;
  stored: AnswerInput | null;
  row: KeptAnswer | null;
}

const IDLE: KeepStatus = { busy: false, failure: null };

export const answerKey = (kept: KeptAnswer) => kept.answerId ?? kept.id;

export const keptFor = (kept: readonly KeptAnswer[], answerId: string) =>
  kept.find((row) => answerKey(row) === answerId);

export function answered(turns: readonly Turn[]): Turn[] {
  const last = turns.at(-1);
  if (last?.role !== "assistant" || last.content.trim()) return [...turns];
  return turns.slice(0, turns.at(-2)?.role === "user" ? -2 : -1);
}

async function removeStored(session: ReadingSession, keptId: string) {
  try {
    await removeKept(session, keptId);
  } catch (error) {
    if (!(error instanceof ReadingApiError && error.status === 404))
      throw error;
  }
}

export function useKeeper(
  session: ReadingSession,
  ctrl: ReadingController,
  onHiddenFailure?: (answerId: string, message: string) => void,
) {
  const [statuses, setStatuses] = useState<Record<string, KeepStatus>>({});
  const jobs = useRef(new Map<string, Job>());
  const latest = useRef({ session, ctrl, onHiddenFailure });
  latest.current = { session, ctrl, onHiddenFailure };

  const actions = useMemo(() => {
    const report = (id: string, status: KeepStatus) =>
      setStatuses((current) => ({ ...current, [id]: status }));

    const run = async (id: string, job: Job) => {
      jobs.current.set(id, job);
      report(id, { busy: true, failure: null });
      let failure: KeepFailure | null = null;
      for (;;) {
        const { session, ctrl } = latest.current;
        const { wish, latest: input } = job;
        try {
          if (wish === "remove") {
            if (!job.row) break;
            ctrl.removeKeptFromState(job.row.id);
            await removeStored(session, job.row.id);
            job.row = null;
            job.stored = null;
          } else {
            if (!input || input === job.stored) break;
            job.row = await keepItem(session, input);
            job.stored = input;
            if (job.wish === "keep") ctrl.addKeptToState(job.row);
          }
        } catch (error) {
          if (ctrl.handleApiError(error, session.readUrl)) break;
          if (job.wish !== wish) continue;
          failure = {
            removing: wish === "remove",
            message:
              error instanceof Error
                ? error.message
                : wish === "remove"
                  ? "Could not remove that answer."
                  : "Could not keep that answer.",
          };
          if (wish === "keep") break;
          job.wish = "keep";
          if (job.row) ctrl.addKeptToState(job.row);
        }
      }
      jobs.current.delete(id);
      report(id, { busy: false, failure });
      if (failure) latest.current.onHiddenFailure?.(id, failure.message);
    };

    const want = (id: string, wish: Job["wish"], input: AnswerInput | null) => {
      const job = jobs.current.get(id);
      if (job) {
        job.wish = wish;
        job.latest = input ?? job.latest;
        return;
      }
      void run(id, {
        wish,
        latest: input,
        stored: null,
        row: latest.current.ctrl.keptRow(id) ?? null,
      });
    };

    return {
      keep: (input: AnswerInput) => want(input.answerId, "keep", input),
      remove: (id: string) => want(id, "remove", null),
      follow: (input: AnswerInput) => {
        const job = jobs.current.get(input.answerId);
        if (job) job.latest = input;
        else if (latest.current.ctrl.keptRow(input.answerId))
          want(input.answerId, "keep", input);
      },
    };
  }, []);

  return useMemo(
    () => ({ ...actions, status: (id: string) => statuses[id] ?? IDLE }),
    [actions, statuses],
  );
}
