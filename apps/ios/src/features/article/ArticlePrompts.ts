import { Schema } from "effect";

export const Prompts = Schema.Struct({
  reflectionId: Schema.NullOr(Schema.String),
  narrative: Schema.Boolean,
  strongest: Schema.String,
  weakest: Schema.String,
  counterview: Schema.String,
  question: Schema.String,
});
export type Prompts = typeof Prompts.Type;
