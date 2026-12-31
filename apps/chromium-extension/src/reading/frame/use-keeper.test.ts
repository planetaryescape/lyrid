import { expect, test } from "bun:test";
import type { Turn } from "@lyrid/capture/reading";
import { cutOffTurns, extendsTurns } from "./use-keeper";

const question: Turn = { role: "user", content: "Why?" };
const answer = (content: string): Turn => ({ role: "assistant", content });
const longAnswer = [question, answer("a".repeat(12_000)), answer("\n")];

test("a retry that stops early keeps the whole earlier answer", () => {
  expect(cutOffTurns(longAnswer, [question, answer("Rep")], true)).toBe(
    longAnswer,
  );
});

test("an unanswered follow-up still belongs to a long stored answer", () => {
  const local = [
    ...longAnswer,
    { role: "user", content: "And then?" } as const,
    answer(""),
  ];
  expect(extendsTurns(local, longAnswer)).toBe(true);
  expect(extendsTurns(local, [question, answer("Changed")])).toBe(false);
});
