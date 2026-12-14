import {
  extractedSchema,
  httpUrlSchema,
  savedPageSchema,
} from "@marginalia/capture/contract";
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
  Schema.Struct({ type: Schema.Literal("lookup"), url: httpUrlSchema }),
  Schema.Struct({ type: Schema.Literal("undo"), id: Schema.String }),
  Schema.Struct({ type: Schema.Literal("retry"), id: Schema.String }),
  Schema.Struct({ type: Schema.Literal("remove"), id: Schema.String }),
  Schema.Struct({ type: Schema.Literal("clear") }),
  Schema.Struct({ type: Schema.Literal("disconnect") }),
  Schema.Struct({
    type: Schema.Literal("pump"),
    id: Schema.optionalKey(Schema.String),
  }),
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
  saved: Schema.optionalKey(Schema.NullOr(savedPageSchema)),
  undo: Schema.optionalKey(Schema.Literals(["removed", "kept", "failed"])),
});
export type Reply = typeof replySchema.Type;

export const extractionMessage = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("extracted"),
    url: httpUrlSchema,
    page: extractedSchema,
  }),
  Schema.Struct({
    type: Schema.Literal("extractionFailed"),
    url: httpUrlSchema,
    reason: Schema.Literals(["pdf", "short", "large"]),
  }),
]);

export type ExtractionMessage = typeof extractionMessage.Type;

export type CardState =
  | { kind: "saving"; title: string }
  | { kind: "saved"; id: string; title: string; readUrl: string }
  | { kind: "queued"; id: string; title: string; detail: string }
  | {
      kind: "already";
      title: string;
      readUrl: string;
      notes: number;
      marks: number;
    }
  | {
      kind: "unsupported";
      title: string;
      detail: string;
      readerUrl?: string;
    }
  | { kind: "removed"; message: string }
  | { kind: "error"; message: string; readerUrl?: string };
