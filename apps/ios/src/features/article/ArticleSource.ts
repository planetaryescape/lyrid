import { Schema } from "effect";

const optionalText = Schema.optionalKey(Schema.NullOr(Schema.String));

export const Bootstrap = Schema.NullOr(
  Schema.Struct({
    article: Schema.NullOr(
      Schema.Struct({
        title: Schema.String,
        url: optionalText,
        author: optionalText,
        content: optionalText,
        bible: Schema.optionalKey(Schema.Unknown),
        contentHtml: optionalText,
        finishedAt: Schema.optionalKey(Schema.Finite),
        bookUnitCount: Schema.optionalKey(Schema.Finite),
        estimatedReadMinutes: Schema.optionalKey(Schema.Finite),
      }),
    ),
    feed: Schema.optionalKey(
      Schema.NullOr(Schema.Struct({ title: Schema.String })),
    ),
    isBook: Schema.Boolean,
    unitIndex: Schema.NullOr(Schema.Finite),
    unitKey: Schema.optionalKey(Schema.NullOr(Schema.String)),
    unitTitle: Schema.NullOr(Schema.String),
  }),
);

export function uuid() {
  return "xxxxxxxx-xxxx-4xxx-8xxx-xxxxxxxxxxxx".replace(/x/g, () =>
    Math.floor(Math.random() * 16).toString(16),
  );
}
