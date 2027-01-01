import { Schema } from "effect";
import { ArticleBlock } from "./ArticleContent";

const optionalText = Schema.optionalKey(Schema.NullOr(Schema.String));

export const Mark = Schema.Struct({
  _id: Schema.String,
  text: Schema.String,
  paragraphIndex: Schema.optionalKey(Schema.Finite),
  color: optionalText,
});
export type Mark = typeof Mark.Type;

export const ArticleNote = Schema.Struct({
  _id: Schema.String,
  selectedText: Schema.String,
  contentPlain: Schema.String,
});
export type ArticleNote = typeof ArticleNote.Type;

export const LoadedArticle = Schema.Struct({
  title: Schema.String,
  author: Schema.NullOr(Schema.String),
  blocks: Schema.Array(ArticleBlock),
  unitIndex: Schema.NullOr(Schema.Finite),
  unitCount: Schema.Finite,
  unitTitle: Schema.NullOr(Schema.String),
  finished: Schema.Boolean,
  loved: Schema.Boolean,
  marks: Schema.Array(Mark),
  notes: Schema.Array(ArticleNote),
  resumeAt: Schema.Finite,
  percent: Schema.Finite,
  visitId: Schema.String,
  startedAt: Schema.Finite,
  offline: Schema.Boolean,
});
export type LoadedArticle = typeof LoadedArticle.Type;

export const Change = Schema.Union([
  Schema.TaggedStruct("Highlight", {
    text: Schema.String,
    paragraphIndex: Schema.Finite,
  }),
  Schema.TaggedStruct("Clear", { highlightIds: Schema.Array(Schema.String) }),
  Schema.TaggedStruct("Note", {
    selectedText: Schema.String,
    words: Schema.String,
    paragraphIndex: Schema.Finite,
    clientKey: Schema.String,
  }),
  Schema.TaggedStruct("Love", { loved: Schema.Boolean }),
  Schema.TaggedStruct("Finish", {}),
  Schema.TaggedStruct("Archive", {}),
  Schema.TaggedStruct("Restore", {}),
]);
export type Change = typeof Change.Type;
