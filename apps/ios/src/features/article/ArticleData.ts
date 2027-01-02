import { Schema } from "effect";
import { ArticleBlock } from "./ArticleContent";

const optionalText = Schema.optionalKey(Schema.NullOr(Schema.String));

export const MarkKind = Schema.Literals(["highlight", "underline"]);

export const Mark = Schema.Struct({
  _id: Schema.String,
  text: Schema.String,
  kind: Schema.optionalKey(MarkKind),
  paragraphIndex: Schema.optionalKey(Schema.Finite),
  occurrence: Schema.optionalKey(Schema.Finite),
  color: optionalText,
});
export type Mark = typeof Mark.Type;

export const ArticleNote = Schema.Struct({
  _id: Schema.String,
  selectedText: Schema.String,
  contentPlain: Schema.String,
  paragraphIndex: Schema.optionalKey(Schema.Finite),
  highlightId: Schema.optionalKey(Schema.String),
});
export type ArticleNote = typeof ArticleNote.Type;

export const Thread = Schema.Struct({
  selection: Schema.String,
  paragraphIndex: Schema.optionalKey(Schema.Finite),
  mode: Schema.optionalKey(Schema.String),
  keptAt: Schema.optionalKey(Schema.Finite),
});
export type Thread = typeof Thread.Type;

export const Remark = Schema.Struct({
  _id: Schema.String,
  type: Schema.String,
  fallacyName: optionalText,
  articleRefId: optionalText,
  anchorText: Schema.String,
  content: Schema.String,
  wasDismissed: Schema.optionalKey(Schema.Boolean),
});
export type Remark = typeof Remark.Type;

export const Chapter = Schema.Struct({
  title: Schema.String,
  minutes: Schema.Finite,
});

export const Answer = Schema.Struct({
  mode: Schema.Literals(["explain", "simplify", "define", "ask"]),
  question: Schema.NullOr(Schema.String),
  text: Schema.String,
});
export type Answer = typeof Answer.Type;

export const LoadedArticle = Schema.Struct({
  title: Schema.String,
  author: Schema.NullOr(Schema.String),
  url: Schema.NullOr(Schema.String),
  source: Schema.NullOr(Schema.String),
  minutes: Schema.NullOr(Schema.Finite),
  blocks: Schema.Array(ArticleBlock),
  unitIndex: Schema.NullOr(Schema.Finite),
  unitKey: Schema.NullOr(Schema.String),
  unitCount: Schema.Finite,
  unitTitle: Schema.NullOr(Schema.String),
  chapters: Schema.Array(Chapter),
  finished: Schema.Boolean,
  loved: Schema.Boolean,
  saved: Schema.Boolean,
  marks: Schema.Array(Mark),
  notes: Schema.Array(ArticleNote),
  threads: Schema.Array(Thread),
  remarks: Schema.Array(Remark),
  resumeAt: Schema.Finite,
  percent: Schema.Finite,
  visitId: Schema.String,
  startedAt: Schema.Finite,
  offline: Schema.Boolean,
  scripture: Schema.Boolean,
});
export type LoadedArticle = typeof LoadedArticle.Type;

export const Change = Schema.Union([
  Schema.TaggedStruct("Mark", {
    kind: MarkKind,
    color: Schema.optionalKey(Schema.String),
    passages: Schema.Array(
      Schema.Struct({
        text: Schema.String,
        paragraphIndex: Schema.Finite,
        occurrence: Schema.optionalKey(Schema.Finite),
      }),
    ),
  }),
  Schema.TaggedStruct("Clear", { highlightIds: Schema.Array(Schema.String) }),
  Schema.TaggedStruct("Recolor", {
    color: Schema.String,
    highlightIds: Schema.Array(Schema.String),
  }),
  Schema.TaggedStruct("Note", {
    selectedText: Schema.String,
    words: Schema.String,
    paragraphIndex: Schema.Finite,
    clientKey: Schema.String,
  }),
  Schema.TaggedStruct("Love", { loved: Schema.Boolean }),
  Schema.TaggedStruct("Save", { saved: Schema.Boolean }),
  Schema.TaggedStruct("Finish", {}),
  Schema.TaggedStruct("Archive", {}),
  Schema.TaggedStruct("Restore", {}),
]);
export type Change = typeof Change.Type;
