import { Context, Effect, Redacted, Schema } from "effect";

export const GuestTextDraft = Schema.Struct({
  title: Schema.String,
  text: Schema.String,
});
export interface GuestTextDraft extends Schema.Schema.Type<
  typeof GuestTextDraft
> {}

export const PreparedGuestText = Schema.Struct({
  title: Schema.NonEmptyString,
  paragraphs: Schema.Array(Schema.NonEmptyString).check(Schema.isMinLength(1)),
});
export interface PreparedGuestText extends Schema.Schema.Type<
  typeof PreparedGuestText
> {}

export class GuestTextPreparationError extends Schema.TaggedError<
  GuestTextPreparationError,
  { readonly brand: unique symbol }
>()("GuestTextPreparationError", {
  reason: Schema.Literals([
    "empty",
    "unavailable",
    "failed",
    "invalid_response",
  ]),
}) {}

export class GuestTextPreparation extends Context.Service<
  GuestTextPreparation,
  {
    readonly prepare: (
      draft: Redacted.Redacted<GuestTextDraft>,
    ) => Effect.Effect<
      Redacted.Redacted<PreparedGuestText>,
      GuestTextPreparationError
    >;
  }
>()("@lyrid/ios/GuestTextPreparation") {}
