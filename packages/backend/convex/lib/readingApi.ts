import { z } from "zod";
import { HIGHLIGHTER_COLORS, PEN_COLORS } from "./markColours";
import { TRANSCRIPT_BYTES } from "./readerBodies";

export const colorSchema = z.enum([
  ...HIGHLIGHTER_COLORS,
  "purple",
  ...PEN_COLORS,
]);
const id = z.string().regex(/^[a-zA-Z0-9_-]{1,200}$/);
const key = z.string().trim().min(1).max(128);
const note = z.string().trim().min(1).max(12_000);
const mode = z.enum(["explain", "simplify", "define", "ask", "article"]);
const turn = z.object({
  role: z.enum(["user", "assistant"]),
  content: z.string().max(12_000),
});
const sentence = z.string().max(2000);
const passage = z.object({
  text: z.string().trim().min(1).max(32_000),
  prefix: z.string().max(400).optional(),
  suffix: z.string().max(400).optional(),
});

export const askInputSchema = z
  .strictObject({
    mode,
    passage: passage.optional(),
    sentence: sentence.optional(),
    question: z.string().trim().min(1).max(2000).optional(),
    history: z.array(turn).max(30).optional(),
  })
  .refine((input) => input.mode === "article" || !!input.passage)
  .refine(
    (input) => !["article", "ask"].includes(input.mode) || !!input.question,
  );

const bytes = (value: string) => new TextEncoder().encode(value).length;

const keepInputSchema = z.union([
  z.strictObject({ marginNoteId: id }),
  z
    .strictObject({
      answerId: key,
      mode,
      passage: passage.optional(),
      question: z.string().optional(),
      turns: z.array(turn).min(1).max(31),
      replaces: z
        .array(
          z.object({
            answer: z.number().int().min(1).max(31),
            content: z.string(),
          }),
        )
        .max(10)
        .optional(),
      model: z.string().max(200).optional(),
    })
    .refine(
      (input) =>
        bytes(input.passage?.text ?? "") <= 32_000 &&
        bytes(input.question ?? "") <= 16_000 &&
        bytes(input.model ?? "") <= 512 &&
        bytes(JSON.stringify(input.turns)) <= TRANSCRIPT_BYTES &&
        bytes(JSON.stringify(input.replaces ?? [])) <= TRANSCRIPT_BYTES,
    ),
]);

const noteInputSchema = z.object({
  clientKey: key,
  note,
  marginNoteId: id.optional(),
});
const lookupInputSchema = z
  .object({ passage, sentence, sense: z.string().trim().min(1).max(12_000) })
  .refine((input) => bytes(input.passage.text) <= 64 * 1024);

export const changeSchema = z.discriminatedUnion("operation", [
  z.object({
    operation: z.literal("PATCH reading"),
    body: z.object({ finished: z.boolean() }),
  }),
  z.object({ operation: z.literal("POST summary") }),
  z.object({
    operation: z.literal("POST margin"),
    body: z.strictObject({ ifDeferred: z.literal(true) }).optional(),
  }),
  z.object({
    operation: z.literal("PATCH margin"),
    itemId: id,
    body: z.union([
      z.strictObject({ viewed: z.literal(true) }),
      z.strictObject({ dismissed: z.boolean() }),
    ]),
  }),
  z.object({
    operation: z.literal("POST reading-notes"),
    body: noteInputSchema,
  }),
  z.object({
    operation: z.literal("PATCH reading-notes"),
    itemId: id,
    body: z.object({ note }),
  }),
  z.object({ operation: z.literal("DELETE reading-notes"), itemId: id }),
  z.object({
    operation: z.literal("PATCH reading-marks"),
    itemId: id,
    body: z.object({ color: colorSchema }),
  }),
  z.object({ operation: z.literal("DELETE reading-marks"), itemId: id }),
  z.object({ operation: z.literal("POST kept"), body: keepInputSchema }),
  z.object({ operation: z.literal("DELETE kept"), itemId: id }),
  z.object({ operation: z.literal("POST lookups"), body: lookupInputSchema }),
]);

export function readingPath(request: Request) {
  const match =
    /^\/api\/v1\/articles\/([^/]+)\/(reading|ask|summary|margin|reading-notes|reading-marks|kept|lookups)(?:\/([^/]+))?\/?$/.exec(
      new URL(request.url).pathname,
    );
  if (!match) return null;
  const [, articleId, resource, itemId] = match;
  const operation = `${request.method} ${resource}`;
  if (
    Boolean(itemId) !==
    (request.method === "DELETE" ||
      (request.method === "PATCH" && resource !== "reading"))
  )
    return null;
  if (
    operation !== "GET reading" &&
    operation !== "POST ask" &&
    !changeSchema.options.some(
      (schema) => schema.shape.operation.value === operation,
    )
  )
    return null;
  return { articleId, operation, itemId };
}
