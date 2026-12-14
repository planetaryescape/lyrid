import { parseReaderOrigin, strict } from "@marginalia/capture/contract";
import { itemsSchema } from "@marginalia/capture/outbox";
import { Context, Effect, Schema } from "effect";

export const tokenSchema = Schema.String.check(
  Schema.isPattern(/^mrg_[A-Za-z0-9_-]+$/),
  Schema.isMaxLength(512),
);
const configSchema = Schema.Struct({
  origin: Schema.String.check(
    Schema.makeFilter((value) => parseReaderOrigin(value) === value),
  ),
  token: Schema.RedactedFromValue(tokenSchema),
  binding: Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/)),
});
const stateSchema = Schema.Struct({
  version: Schema.Literal(1),
  config: Schema.NullOr(configSchema),
  items: itemsSchema,
  authBlocked: Schema.Boolean,
  blockedUntil: Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0)),
});
export type State = typeof stateSchema.Type;

export class StorageUnavailable extends Schema.TaggedError<StorageUnavailable>()(
  "Capture.StorageUnavailable",
  { operation: Schema.Literals(["read", "write"]) },
) {}
export class StorageUnreadable extends Schema.TaggedError<StorageUnreadable>()(
  "Capture.StorageUnreadable",
  {},
) {}

export class CaptureStorage extends Context.Service<
  CaptureStorage,
  {
    readonly read: () => Effect.Effect<
      State,
      StorageUnavailable | StorageUnreadable
    >;
    readonly write: (state: State) => Effect.Effect<void, StorageUnavailable>;
  }
>()("@marginalia/capture/Storage") {}

export const decodeState = (raw: unknown) =>
  raw === undefined
    ? Effect.succeed<State>({
        version: 1,
        config: null,
        items: [],
        authBlocked: false,
        blockedUntil: 0,
      })
    : Schema.decodeUnknownEffect(stateSchema)(raw, strict).pipe(
        Effect.mapError(() => new StorageUnreadable()),
      );

export const encodeState = (state: State) =>
  Schema.encodeEffect(stateSchema)(state, strict).pipe(
    Effect.mapError(() => new StorageUnavailable({ operation: "write" })),
  );
