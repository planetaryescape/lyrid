import type { KeepInput, KeptAnswer, Turn } from "@lyrid/capture/reading";
import { useMemo, useRef, useState } from "react";
import type { ReadingSession } from "../bridge";
import { keepItem, ReadingApiError, removeKept } from "./api";
import type { ReadingController } from "./use-reading-session";

export type AnswerInput = Extract<KeepInput, { answerId: string }>;

export interface KeepFailure {
  message: string;
  removing: boolean;
  changed: boolean;
}

export interface KeepStatus {
  busy: boolean;
  unsaved: boolean;
  failure: KeepFailure | null;
}

interface Job {
  wish: "keep" | "remove";
  latest: AnswerInput | null;
  stored: AnswerInput | null;
  row: KeptAnswer | null;
}

const IDLE: KeepStatus = { busy: false, unsaved: false, failure: null };

export const answerKey = (kept: KeptAnswer) => kept.answerId ?? kept.id;

export const keptFor = (kept: readonly KeptAnswer[], answerId: string) =>
  kept.find((row) => answerKey(row) === answerId);

export function answered(turns: readonly Turn[]): Turn[] {
  const kept: Turn[] = [];
  for (const turn of turns) {
    if (turn.role === "user" || turn.content.trim()) kept.push(turn);
    else if (kept.at(-1)?.role === "user") kept.pop();
  }
  return kept;
}

export const hasAnswer = (turns: readonly Turn[]) =>
  turns.some(({ role, content }) => role === "assistant" && content.trim());

export function extendsTurns(local: readonly Turn[], stored: readonly Turn[]) {
  const turns = answered(local);
  return stored.every(
    ({ role, content }, i) =>
      turns[i]?.role === role && turns[i].content === content,
  );
}

function askedInput({ question: _, ...asked }: AnswerInput): AnswerInput {
  const turns = answered(asked.turns);
  const first = turns.find((turn) => turn.role === "user");
  return first && (asked.mode === "article" || first === turns[0])
    ? { ...asked, question: first.content, turns }
    : { ...asked, turns };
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
  onFailure?: (
    answerId: string,
    message: string,
    input: AnswerInput | null,
    failing: () => boolean,
  ) => void,
) {
  const [statuses, setStatuses] = useState<Record<string, KeepStatus>>({});
  const jobs = useRef(new Map<string, Job>());
  const unsaved = useRef(new Map<string, AnswerInput>());
  const latest = useRef({ session, ctrl, onFailure });
  latest.current = { session, ctrl, onFailure };

  const actions = useMemo(() => {
    const report = (id: string, status: KeepStatus) =>
      setStatuses((current) => ({ ...current, [id]: status }));

    const reportBusy = (id: string, { wish }: Job) =>
      report(id, { busy: true, unsaved: wish === "keep", failure: null });

    const run = async (id: string, job: Job) => {
      jobs.current.set(id, job);
      reportBusy(id, job);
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
            changed:
              error instanceof ReadingApiError &&
              error.code === "answer_changed",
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
      if (failure && job.latest) unsaved.current.set(id, job.latest);
      else unsaved.current.delete(id);
      report(id, {
        busy: false,
        unsaved: failure !== null && !failure.removing && !failure.changed,
        failure,
      });
      if (failure)
        latest.current.onFailure?.(
          id,
          failure.message,
          job.latest,
          () => jobs.current.has(id) || unsaved.current.has(id),
        );
    };

    const want = (id: string, wish: Job["wish"], asked: AnswerInput | null) => {
      const input = asked && askedInput(asked);
      const job = jobs.current.get(id);
      if (job) {
        job.wish = wish;
        job.latest = input ?? job.latest;
        reportBusy(id, job);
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
      newest: (id: string) =>
        jobs.current.get(id)?.latest ?? unsaved.current.get(id),
      follow: (input: AnswerInput) => {
        const wish = jobs.current.get(input.answerId)?.wish;
        if (wish || latest.current.ctrl.keptRow(input.answerId))
          want(input.answerId, wish ?? "keep", input);
      },
    };
  }, []);

  return useMemo(
    () => ({ ...actions, status: (id: string) => statuses[id] ?? IDLE }),
    [actions, statuses],
  );
}
