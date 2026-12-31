import { Schema, type SchemaAST } from "effect";
import { MAX_NOTE_LENGTH } from "./limits";

export const MAX_REQUEST_BYTES = 2_000_000;
export const MAX_PDF_BYTES = 60 * 1024 * 1024;
export const httpUrlSchema = Schema.String.check(
  Schema.isMaxLength(2048),
  Schema.makeFilter((value) => {
    try {
      const url = new URL(value);
      return (
        ["https:", "http:"].includes(url.protocol) &&
        !url.username &&
        !url.password
      );
    } catch {
      return false;
    }
  }),
);

export const articleSchema = Schema.Struct({
  externalId: Schema.Trim.check(Schema.isBetweenLength(1, 200)),
  title: Schema.Trim.check(Schema.isBetweenLength(1, 500)),
  html: Schema.String.check(Schema.isBetweenLength(1, MAX_REQUEST_BYTES)),
  url: Schema.optionalKey(httpUrlSchema),
  author: Schema.optionalKey(Schema.Trim.check(Schema.isMaxLength(200))),
  publishedAt: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThan(0))),
}).check(Schema.makeFilter((value) => byteLength(value) <= MAX_REQUEST_BYTES));

export type Article = typeof articleSchema.Type;

export const extractedSchema = Schema.Struct({
  title: articleSchema.fields.title,
  html: articleSchema.fields.html,
  url: httpUrlSchema,
  author: articleSchema.fields.author,
});

export type Extracted = typeof extractedSchema.Type;

export const receiptSchema = Schema.Struct({
  articleId: Schema.String.check(Schema.isPattern(/^[a-zA-Z0-9_-]{1,200}$/)),
  readUrl: httpUrlSchema,
  created: Schema.Boolean,
});

export type Receipt = typeof receiptSchema.Type;

export const savedPageSchema = Schema.Struct({
  saved: Schema.Literal(true),
  articleId: receiptSchema.fields.articleId,
  title: Schema.String,
  readUrl: httpUrlSchema,
  notes: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  marks: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  needsText: Schema.optionalKey(Schema.Boolean),
});

export type SavedPage = typeof savedPageSchema.Type;

export const savedLookupSchema = Schema.Union([
  Schema.Struct({ saved: Schema.Literal(false) }),
  savedPageSchema,
]);

export const captureColorSchema = Schema.Literals([
  "yellow",
  "green",
  "blue",
  "pink",
  "purple",
  "vermilion",
  "cobalt",
  "forest",
  "graphite",
]);

export const highlightInputSchema = Schema.Struct({
  color: Schema.optionalKey(captureColorSchema),
  note: Schema.optionalKey(
    Schema.Trim.check(Schema.isBetweenLength(1, MAX_NOTE_LENGTH)),
  ),
  highlightId: Schema.optionalKey(receiptSchema.fields.articleId),
  text: Schema.Trim.check(Schema.isBetweenLength(1, 32_000)),
  kind: Schema.optionalKey(Schema.Literals(["highlight", "underline"])),
  prefix: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(400))),
  suffix: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(400))),
  clientKey: Schema.optionalKey(
    Schema.Trim.check(Schema.isBetweenLength(1, 128)),
  ),
});

export type HighlightInput = typeof highlightInputSchema.Type;

export const highlightReceiptSchema = Schema.Struct({
  color: Schema.optionalKey(captureColorSchema),
  noteId: Schema.optionalKey(receiptSchema.fields.articleId),
  id: receiptSchema.fields.articleId,
  articleId: receiptSchema.fields.articleId,
  title: Schema.String,
  readUrl: httpUrlSchema,
  kind: Schema.Literals(["highlight", "underline"]),
  text: Schema.String,
  paragraphIndex: Schema.NullOr(
    Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  ),
  occurrence: Schema.NullOr(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
  created: Schema.Boolean,
});

export type HighlightReceipt = typeof highlightReceiptSchema.Type;

export const pageMarkSchema = Schema.Struct({
  color: Schema.optionalKey(captureColorSchema),
  id: highlightReceiptSchema.fields.id,
  kind: highlightReceiptSchema.fields.kind,
  text: highlightInputSchema.fields.text,
  paragraphIndex: highlightReceiptSchema.fields.paragraphIndex,
  occurrence: Schema.optionalKey(highlightReceiptSchema.fields.occurrence),
  paragraphHash: Schema.optionalKey(
    Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/)),
  ),
  createdAt: Schema.Number,
});

export type PageMark = typeof pageMarkSchema.Type;

export const pageMarksSchema = Schema.Struct({
  articleId: receiptSchema.fields.articleId,
  title: Schema.String,
  highlights: Schema.Array(pageMarkSchema).check(Schema.isMaxLength(500)),
});

export const linkReceiptSchema = Schema.Struct({
  articleId: receiptSchema.fields.articleId,
  title: Schema.String,
  readUrl: httpUrlSchema,
  created: Schema.Boolean,
  needsText: Schema.Boolean,
  notes: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
  marks: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
});

export type LinkReceipt = typeof linkReceiptSchema.Type;

export const pdfUploadUrlSchema = Schema.Struct({
  uploadUrl: httpUrlSchema,
});

export const pdfStartSchema = Schema.Union([
  Schema.Struct({
    status: Schema.Literal("ready"),
    articleId: receiptSchema.fields.articleId,
    title: Schema.String,
    readUrl: httpUrlSchema,
    created: Schema.Boolean,
  }),
  Schema.Struct({
    status: Schema.Literal("reading"),
    importId: receiptSchema.fields.articleId,
  }),
]);

export type PdfStart = typeof pdfStartSchema.Type;

export const pdfStatusSchema = Schema.Struct({
  importId: receiptSchema.fields.articleId,
  status: Schema.Literals(["reading", "ready", "failed"]),
  step: Schema.String,
  pages: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
  articleId: Schema.optionalKey(receiptSchema.fields.articleId),
  readUrl: Schema.optionalKey(httpUrlSchema),
  title: Schema.optionalKey(Schema.String),
  created: Schema.optionalKey(Schema.Boolean),
  failure: Schema.optionalKey(Schema.String),
  error: Schema.optionalKey(Schema.String),
});

export type PdfStatus = typeof pdfStatusSchema.Type;

export const strict = {
  onExcessProperty: "error",
} satisfies SchemaAST.ParseOptions;

export function byteLength(value: unknown): number {
  return new TextEncoder().encode(JSON.stringify(value)).byteLength;
}

export { parseReaderOrigin } from "./origin";

export function safeReadUrl(
  receipt: { articleId: string; readUrl: string },
  origin: string,
): string | null {
  const url = new URL(receipt.readUrl);
  if (
    url.origin !== origin ||
    url.pathname !== `/read/${receipt.articleId}` ||
    url.search ||
    url.hash
  ) {
    return null;
  }
  return url.href;
}
