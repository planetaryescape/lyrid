import type { Doc } from "@marginalia/backend/convex/_generated/dataModel";
import type { SidenoteAnswer } from "@/components/sidenotes";
import { answerPreview } from "./answer-preview";
import type { CompanionMode, CompanionThread } from "./companion";
import { kindLabel } from "./margin-kinds";

export const MODE_LABELS = {
  explain: "Explain",
  simplify: "Simplify",
  define: "Define",
  ask: "Ask",
  article: "Ask the article",
} as const satisfies Record<CompanionMode, string>;

const answerText = (turns: { role: string; content: string }[]) =>
  answerPreview(
    turns.find((t) => t.role === "assistant" && t.content.trim())?.content ??
      "",
  ) || "…";

export function answerLabel({
  mode,
  annotation,
}: Pick<CompanionThread, "mode" | "annotation">): string {
  if (!annotation) return MODE_LABELS[mode];
  const { name } = kindLabel(annotation.type, annotation);
  return name.charAt(0).toUpperCase() + name.slice(1);
}

export const answerSource = ({
  annotation,
}: Pick<CompanionThread, "mode" | "annotation">) =>
  annotation ? "Marginalia’s note" : "Marginalia’s answer";

const labelOf = (
  thread: Pick<CompanionThread, "mode" | "annotation">,
  kept: boolean,
) => (kept ? `${answerLabel(thread)} · kept` : answerLabel(thread));

/**
 * Everything Marginalia has said on this article as margin notes: this visit's
 * answers, then saved answers not already among them. An answer's identity is
 * its id, never its passage and question: asking the same thing of a kept
 * passage again is a new answer and must show.
 */
export function answerNotes(
  answers: CompanionThread[],
  kept: Doc<"companionThreads">[] | undefined,
): SidenoteAnswer[] {
  const saved = kept ?? [];
  const notes: SidenoteAnswer[] = [];
  for (const a of answers) {
    notes.push({
      id: a.id,
      label: labelOf(a, Boolean(a.savedId)),
      text: answerText(a.turns),
      selection: a.selection,
      occurrence: a.occurrence,
      paragraphIndex: a.paragraphIndex,
    });
  }
  for (const doc of saved) {
    if (answers.some((a) => a.id === doc._id || a.savedId === doc._id))
      continue;
    notes.push({
      id: doc._id,
      label: labelOf(doc, doc.keptAt !== undefined),
      text: answerText(doc.turns),
      selection: doc.selection,
      occurrence: doc.occurrence,
      paragraphIndex: doc.paragraphIndex ?? null,
    });
  }
  return notes;
}

/** One whole-article question in the Ask history. */
export interface ArticleHistoryItem {
  id: string;
  question: string;
  /** When it was kept or last extended; absent for an answer only held for this visit. */
  when?: number;
  questions: number;
}

const questionsIn = (turns: { role: string }[]) =>
  turns.filter((t) => t.role === "user").length + 1;

/**
 * Every whole-article conversation the reader can reopen: this visit's answers
 * first (kept or not, newest first), then earlier kept ones. The history is
 * the handle for a temporary answer wherever the margin has no column.
 */
export function articleHistory(
  answers: CompanionThread[],
  saved: Doc<"companionThreads">[] | undefined,
): ArticleHistoryItem[] {
  const live = answers
    .filter((a) => a.mode === "article" && a.question)
    .reverse()
    .map((a) => ({
      id: a.id,
      question: a.question ?? "",
      questions: questionsIn(a.turns),
    }));
  const earlier = (saved ?? [])
    .filter(
      (doc) =>
        doc.mode === "article" &&
        doc.question &&
        !answers.some((a) => a.id === doc._id || a.savedId === doc._id),
    )
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .map((doc) => ({
      id: doc._id,
      question: doc.question ?? "",
      when: doc.updatedAt,
      questions: questionsIn(doc.turns),
    }));
  return [...live, ...earlier];
}
