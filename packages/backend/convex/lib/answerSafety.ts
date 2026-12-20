import { z } from "zod";

export const answerStopped =
  "A safety check stopped this answer. Try a different question about the passage.";

export class AnswerBlocked extends Error {
  constructor() {
    super(answerStopped);
  }
}

export function filteredAnswer(headers?: HeadersInit) {
  return Response.json(
    { code: "content_filtered", error: answerStopped },
    { status: 422, headers },
  );
}

const safetySignal = z.union([
  z.object({
    code: z.enum([
      "content_filter",
      "content_policy_violation",
      "safety_violation",
      "moderation_blocked",
    ]),
  }),
  z.object({ finishReason: z.literal("content-filter") }),
  z.object({
    metadata: z.object({
      reasons: z.array(z.string()),
      flagged_input: z.string(),
    }),
  }),
]);
const refusal = z.union([safetySignal, z.object({ error: safetySignal })]);

export const providerRefusal = z.union([
  z.instanceof(AnswerBlocked),
  refusal,
  z.object({ data: refusal }),
]);
