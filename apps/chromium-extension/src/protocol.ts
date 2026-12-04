import { extractedSchema, httpUrlSchema } from "@marginalia/capture/contract";
import { Schema } from "effect";

export const commandSchema = Schema.Union([
  Schema.Struct({ type: Schema.Literal("status") }),
  Schema.Struct({
    type: Schema.Literal("configure"),
    origin: Schema.String,
    token: Schema.RedactedFromValue(Schema.Trim),
  }),
  Schema.Struct({
    type: Schema.Literal("enqueue"),
    page: extractedSchema,
    binding: Schema.String,
  }),
  Schema.Struct({ type: Schema.Literal("retry"), id: Schema.String }),
  Schema.Struct({ type: Schema.Literal("remove"), id: Schema.String }),
  Schema.Struct({ type: Schema.Literal("clear") }),
  Schema.Struct({ type: Schema.Literal("disconnect") }),
  Schema.Struct({ type: Schema.Literal("pump") }),
]);
export type Command = typeof commandSchema.Type;

export const viewSchema = Schema.Struct({
  origin: Schema.String,
  binding: Schema.String,
  authBlocked: Schema.Boolean,
  items: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      title: Schema.String,
      status: Schema.String,
      readUrl: Schema.NullOr(httpUrlSchema),
      canRetry: Schema.Boolean,
    }),
  ),
});
export type View = typeof viewSchema.Type;

export const replySchema = Schema.Struct({
  ok: Schema.Boolean,
  message: Schema.String,
  view: Schema.optionalKey(viewSchema),
});
export type Reply = typeof replySchema.Type;

export const extractionMessage = Schema.Union([
  Schema.Struct({ type: Schema.Literal("extracted"), page: extractedSchema }),
  Schema.Struct({ type: Schema.Literal("extractionFailed") }),
]);
