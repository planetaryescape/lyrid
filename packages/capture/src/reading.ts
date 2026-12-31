import { Schema } from "effect";
import { httpUrlSchema, receiptSchema } from "./contract";
import { MAX_NOTE_LENGTH } from "./limits";

const id = receiptSchema.fields.articleId;
const index = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));

export const READING_SCOPE = "reading";

export const MARGIN_KINDS = [
  "tension",
  "fallacy",
  "assumption",
  "unsupported",
  "other_explanation",
  "strong_point",
  "crux",
  "cross_reference",
  "context",
  "question",
] as const;

export const HIGHLIGHT_COLORS = [
  "yellow",
  "green",
  "blue",
  "pink",
  "purple",
] as const;
export const UNDERLINE_COLORS = [
  "vermilion",
  "cobalt",
  "forest",
  "graphite",
] as const;

export const markColorSchema = Schema.Literals([
  ...HIGHLIGHT_COLORS,
  ...UNDERLINE_COLORS,
]);
export type MarkColor = typeof markColorSchema.Type;

export const anchorSchema = Schema.Struct({
  text: Schema.String,
  paragraphIndex: Schema.NullOr(index),
  occurrence: Schema.NullOr(index),
  paragraphHash: Schema.NullOr(
    Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/)),
  ),
});
export type Anchor = typeof anchorSchema.Type;

export const passageSchema = Schema.Struct({
  text: Schema.Trim.check(Schema.isBetweenLength(1, 32_000)),
  prefix: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(400))),
  suffix: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(400))),
});
export type PassageInput = typeof passageSchema.Type;

export const writingStatusSchema = Schema.Literals([
  "none",
  "writing",
  "ready",
  "failed",
]);

export const summarySchema = Schema.Struct({
  status: writingStatusSchema,
  thesis: Schema.NullOr(Schema.String),
  gist: Schema.NullOr(Schema.String),
  flow: Schema.NullOr(Schema.String),
  ideas: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      label: Schema.String,
      detail: Schema.String,
      role: Schema.Literals([
        "premise",
        "evidence",
        "claim",
        "counterpoint",
        "conclusion",
      ]),
      paragraphs: Schema.Array(index),
    }),
  ),
  links: Schema.Array(
    Schema.Struct({
      from: Schema.String,
      to: Schema.String,
      relation: Schema.Literals([
        "supports",
        "leads_to",
        "contrasts",
        "illustrates",
      ]),
    }),
  ),
});
export type ReadingSummary = typeof summarySchema.Type;

export const marginNoteSchema = Schema.Struct({
  id,
  kind: Schema.String,
  fallacyName: Schema.NullOr(Schema.String),
  content: Schema.String,
  source: Schema.NullOr(
    Schema.Struct({
      title: Schema.String,
      excerpt: Schema.NullOr(Schema.String),
      readUrl: Schema.NullOr(httpUrlSchema),
    }),
  ),
  anchor: anchorSchema,
  viewed: Schema.Boolean,
});
export type MarginNote = typeof marginNoteSchema.Type;

export const readingMarkSchema = Schema.Struct({
  id,
  kind: Schema.Literals(["highlight", "underline"]),
  color: markColorSchema,
  anchor: anchorSchema,
  createdAt: Schema.Number,
});
export type ReadingMark = typeof readingMarkSchema.Type;

export const readingNoteSchema = Schema.Struct({
  id,
  body: Schema.String,
  formatted: Schema.Boolean,
  anchor: Schema.NullOr(anchorSchema),
  markId: Schema.NullOr(id),
  marginNoteId: Schema.NullOr(id),
  prompt: Schema.NullOr(Schema.String),
  createdAt: Schema.Number,
  updatedAt: Schema.Number,
});
export type ReadingNote = typeof readingNoteSchema.Type;

export const answerModeSchema = Schema.Literals([
  "explain",
  "simplify",
  "define",
  "ask",
  "article",
]);
export type AnswerMode = typeof answerModeSchema.Type;

export const turnSchema = Schema.Struct({
  role: Schema.Literals(["user", "assistant"]),
  content: Schema.String.check(Schema.isMaxLength(12_000)),
});
export type Turn = typeof turnSchema.Type;

export const keptAnswerSchema = Schema.Struct({
  id,
  answerId: Schema.NullOr(Schema.String),
  mode: answerModeSchema,
  question: Schema.NullOr(Schema.String),
  anchor: Schema.NullOr(anchorSchema),
  marginNoteId: Schema.NullOr(id),
  turns: Schema.Array(turnSchema),
  keptAt: Schema.Number,
});
export type KeptAnswer = typeof keptAnswerSchema.Type;

export const readingSchema = Schema.Struct({
  articleId: id,
  title: Schema.String,
  readUrl: httpUrlSchema,
  minutes: Schema.NullOr(Schema.Number),
  finished: Schema.Boolean,
  answers: Schema.Struct({
    available: Schema.Boolean,
    settingsUrl: httpUrlSchema,
  }),
  paragraphs: Schema.Array(Schema.String),
  summary: summarySchema,
  margin: Schema.Struct({
    status: writingStatusSchema,
    settling: Schema.Boolean,
    notes: Schema.Array(marginNoteSchema),
  }),
  marks: Schema.Array(readingMarkSchema),
  notes: Schema.Array(readingNoteSchema),
  kept: Schema.Array(keptAnswerSchema),
});
export type Reading = typeof readingSchema.Type;

export const askInputSchema = Schema.Struct({
  mode: answerModeSchema,
  passage: Schema.optionalKey(passageSchema),
  sentence: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(2000))),
  question: Schema.optionalKey(
    Schema.Trim.check(Schema.isBetweenLength(1, 2000)),
  ),
  history: Schema.optionalKey(
    Schema.Array(turnSchema).check(Schema.isMaxLength(30)),
  ),
});
export type AskInput = typeof askInputSchema.Type;

export const noteInputSchema = Schema.Struct({
  clientKey: Schema.Trim.check(Schema.isBetweenLength(1, 128)),
  note: Schema.Trim.check(Schema.isBetweenLength(1, MAX_NOTE_LENGTH)),
  marginNoteId: Schema.optionalKey(id),
});
export type NoteInput = typeof noteInputSchema.Type;

export const storedAnswerSchema = Schema.Struct({
  answer: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 31 })),
  content: Schema.String,
});
export type StoredAnswer = typeof storedAnswerSchema.Type;

export const keepInputSchema = Schema.Union([
  Schema.Struct({ marginNoteId: id }),
  Schema.Struct({
    answerId: Schema.Trim.check(Schema.isBetweenLength(1, 128)),
    mode: answerModeSchema,
    passage: Schema.optionalKey(passageSchema),
    question: Schema.optionalKey(Schema.String),
    turns: Schema.Array(turnSchema).check(Schema.isBetweenLength(1, 31)),
    replaces: Schema.optionalKey(
      Schema.Array(storedAnswerSchema).check(Schema.isMaxLength(10)),
    ),
    model: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(200))),
  }),
]);
export type KeepInput = typeof keepInputSchema.Type;

export const lookupInputSchema = Schema.Struct({
  passage: passageSchema,
  sentence: Schema.String.check(Schema.isMaxLength(2000)),
  sense: Schema.Trim.check(Schema.isBetweenLength(1, 12_000)),
});
export type LookupInput = typeof lookupInputSchema.Type;

export const apiErrorSchema = Schema.Struct({
  code: Schema.String,
  error: Schema.String,
  noteId: Schema.optionalKey(Schema.String),
});
