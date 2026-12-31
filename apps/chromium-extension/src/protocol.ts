import {
  captureColorSchema,
  extractedSchema,
  highlightInputSchema,
  highlightReceiptSchema,
  httpUrlSchema,
  linkReceiptSchema,
  pageMarksSchema,
  pdfStartSchema,
  pdfStatusSchema,
  receiptSchema,
  savedPageSchema,
} from "@lyrid/capture/contract";
import { Schema } from "effect";

export const selectionSchema = Schema.Struct({
  text: Schema.Trim.check(Schema.isBetweenLength(1, 32_000)),
  prefix: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(400))),
  suffix: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(400))),
});

export type SelectionQuote = typeof selectionSchema.Type;

export const commandSchema = Schema.Union([
  Schema.Struct({ type: Schema.Literal("status") }),
  Schema.Struct({
    type: Schema.Literal("configure"),
    replace: Schema.optionalKey(Schema.NonEmptyString),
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
  Schema.Struct({ type: Schema.Literal("cancelSend"), id: Schema.String }),
  Schema.Struct({ type: Schema.Literal("clear") }),
  Schema.Struct({
    type: Schema.Literal("clearReceipts"),
    ids: Schema.Array(Schema.String),
  }),
  Schema.Struct({ type: Schema.Literal("disconnect") }),
  Schema.Struct({
    type: Schema.Literal("pump"),
    id: Schema.optionalKey(Schema.String),
  }),
  Schema.Struct({
    type: Schema.Literal("marks"),
    articleId: receiptSchema.fields.articleId,
    binding: Schema.String,
  }),
  Schema.Struct({
    type: Schema.Literal("highlight"),
    articleId: receiptSchema.fields.articleId,
    ...selectionSchema.fields,
    color: highlightInputSchema.fields.color,
    kind: highlightInputSchema.fields.kind,
    key: Schema.optionalKey(
      Schema.String.check(Schema.isPattern(/^[a-zA-Z0-9_-]{1,96}$/)),
    ),
    note: highlightInputSchema.fields.note,
    highlightId: highlightInputSchema.fields.highlightId,
    binding: Schema.optionalKey(Schema.String),
  }),
  Schema.Struct({
    type: Schema.Literal("recolor"),
    articleId: receiptSchema.fields.articleId,
    highlightId: receiptSchema.fields.articleId,
    binding: Schema.NonEmptyString,
    color: captureColorSchema,
  }),
  ...(["removeMark", "cancelRemoval"] as const).map((type) =>
    Schema.Struct({
      type: Schema.Literal(type),
      articleId: receiptSchema.fields.articleId,
      highlightId: receiptSchema.fields.articleId,
      binding: Schema.NonEmptyString,
      key: Schema.String.check(Schema.isPattern(/^[a-f0-9]{32}$/)),
    }),
  ),
  Schema.Struct({
    type: Schema.Literal("undoHighlight"),
    articleId: Schema.String,
    highlightId: Schema.String,
    binding: Schema.optionalKey(Schema.String),
  }),
  Schema.Struct({
    type: Schema.Literal("saveLink"),
    url: httpUrlSchema,
    binding: Schema.optionalKey(Schema.String),
  }),
  Schema.Struct({
    type: Schema.Literal("pdfUploadUrl"),
    sha256: Schema.String,
    size: Schema.Int.check(Schema.isGreaterThan(0)),
    binding: Schema.optionalKey(Schema.String),
  }),
  Schema.Struct({
    type: Schema.Literal("startPdf"),
    storageId: Schema.String,
    fileName: Schema.String,
    url: Schema.optionalKey(httpUrlSchema),
    binding: Schema.optionalKey(Schema.String),
  }),
  Schema.Struct({
    type: Schema.Literal("pdfStatus"),
    importId: Schema.String,
    externalId: Schema.optionalKey(Schema.String),
    binding: Schema.optionalKey(Schema.String),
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
      kind: Schema.Literals(["pending", "saved"]),
      status: Schema.String,
      readUrl: Schema.NullOr(httpUrlSchema),
      canRetry: Schema.Boolean,
      canUndo: Schema.Boolean,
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
  highlight: Schema.optionalKey(highlightReceiptSchema),
  marks: Schema.optionalKey(pageMarksSchema.fields.highlights),
  link: Schema.optionalKey(linkReceiptSchema),
  uploadUrl: Schema.optionalKey(httpUrlSchema),
  pdfStart: Schema.optionalKey(pdfStartSchema),
  pdfStatus: Schema.optionalKey(pdfStatusSchema),
  itemId: Schema.optionalKey(Schema.String),
  reason: Schema.optionalKey(Schema.String),
});
export type Reply = typeof replySchema.Type;

export const extractionMessage = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("extracted"),
    opId: Schema.String,
    url: httpUrlSchema,
    page: extractedSchema,
    selection: Schema.optionalKey(selectionSchema),
    selectionTooLarge: Schema.optionalKey(Schema.Boolean),
  }),
  Schema.Struct({
    type: Schema.Literal("pdfUploaded"),
    opId: Schema.String,
    url: httpUrlSchema,
    fileName: Schema.String,
    storageId: Schema.String,
  }),
  Schema.Struct({
    type: Schema.Literal("extractionFailed"),
    opId: Schema.String,
    url: httpUrlSchema,
    reason: Schema.Literals(["pdf_large", "pdf_failed", "short", "large"]),
    detail: Schema.optionalKey(Schema.String),
    selection: Schema.optionalKey(selectionSchema),
    selectionTooLarge: Schema.optionalKey(Schema.Boolean),
  }),
]);

export type ExtractionMessage = typeof extractionMessage.Type;

export const savedDocumentSchema = Schema.Struct({
  title: Schema.optionalKey(Schema.String),
  articleId: receiptSchema.fields.articleId,
  url: httpUrlSchema,
  readUrl: httpUrlSchema,
  binding: Schema.NonEmptyString,
});
export type SavedDocument = typeof savedDocumentSchema.Type;
export type PageCommand = Extract<
  Command,
  {
    type:
      | "marks"
      | "highlight"
      | "undoHighlight"
      | "recolor"
      | "removeMark"
      | "cancelRemoval";
  }
>;
export type OpenReader = { type: "open"; url: string };
export type PageMessage =
  | { type: "rebind"; page: SavedDocument }
  | { type: "reset" | "deactivate" | "navigation" }
  | { type: "annotate"; page: SavedDocument; restore: boolean }
  | { type: "card"; state: CardState; url?: string };

export type CardState =
  | { kind: "blocked"; readUrl: string }
  | {
      kind: "saving";
      title: string;
      detail?: string;
      captureSelection?: boolean;
    }
  | {
      kind: "saved";
      id: string;
      title: string;
      readUrl: string;
      byline?: string;
    }
  | {
      kind: "pdfReading";
      importId: string;
      externalId: string;
      binding: string;
      url: string;
      fileName: string;
      readerUrl: string;
    }
  | {
      kind: "savedLink";
      id: string;
      title: string;
      detail: string;
      readUrl: string;
    }
  | {
      kind: "highlighted";
      articleId: string;
      highlightId: string;
      binding: string;
      title: string;
      quote: string;
      readUrl: string;
      error?: string;
      existing?: boolean;
    }
  | {
      kind: "queued";
      id: string;
      title: string;
      detail: string;
      canRetry: boolean;
      missingHighlight?: boolean;
    }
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
  | { kind: "error"; message: string; readerUrl?: string; settings?: boolean }
  | { kind: "undoFailed"; message: string; id: string; canRetry: boolean };
