import { Native } from "@effect/ui-native";
import { Context, Effect, Layer, Match, Option, Schema } from "effect";
import { PersistedServerOrigin } from "./PersistedServerOrigin";

const StorageReason = Schema.Literals([
  "locked",
  "corrupt",
  "invalidOrigin",
  "unavailable",
]);

export class SelectedServerStorageError extends Schema.TaggedError<
  SelectedServerStorageError,
  { readonly brand: unique symbol }
>()("Discovery.SelectedServerStorageError", {
  reason: StorageReason,
}) {}

export class SelectedServerStore extends Context.Service<
  SelectedServerStore,
  {
    readonly read: Effect.Effect<
      Option.Option<PersistedServerOrigin>,
      SelectedServerStorageError
    >;
    readonly write: (
      serverOrigin: string,
    ) => Effect.Effect<void, SelectedServerStorageError>;
    readonly clear: Effect.Effect<void, SelectedServerStorageError>;
  }
>()("@lyrid/ios/SelectedServerStore") {}

interface NativeSelectedServerModule {
  readonly readSelectedServer: () => Promise<unknown>;
  readonly writeSelectedServer: (serverOrigin: string) => Promise<unknown>;
  readonly clearSelectedServer: () => Promise<unknown>;
}

function isNativeSelectedServerModule(
  value: unknown,
): value is NativeSelectedServerModule {
  return (
    typeof value === "object" &&
    value !== null &&
    "readSelectedServer" in value &&
    typeof value.readSelectedServer === "function" &&
    "writeSelectedServer" in value &&
    typeof value.writeSelectedServer === "function" &&
    "clearSelectedServer" in value &&
    typeof value.clearSelectedServer === "function"
  );
}

const NativeErrorReply = Schema.Struct({
  version: Schema.Literal(1),
  kind: Schema.Literal("error"),
  code: StorageReason,
});

const decodeReadReply = Schema.decodeUnknownEffect(
  Schema.Union([
    Schema.Struct({
      version: Schema.Literal(1),
      kind: Schema.Literal("none"),
    }),
    Schema.Struct({
      version: Schema.Literal(1),
      kind: Schema.Literal("selected"),
      serverOrigin: PersistedServerOrigin,
    }),
    NativeErrorReply,
  ]),
);
const decodeAckReply = Schema.decodeUnknownEffect(
  Schema.Union([
    Schema.Struct({
      version: Schema.Literal(1),
      kind: Schema.Literal("ok"),
    }),
    NativeErrorReply,
  ]),
);
const decodeOrigin = Schema.decodeUnknownEffect(PersistedServerOrigin);
const STRICT_OPTIONS = { onExcessProperty: "error" } as const;
const unavailable = () =>
  new SelectedServerStorageError({ reason: "unavailable" });
const corrupt = () => new SelectedServerStorageError({ reason: "corrupt" });

const decodeAck = Effect.fnUntraced(function* (raw: unknown) {
  const reply = yield* decodeAckReply(raw, STRICT_OPTIONS).pipe(
    Effect.mapError(corrupt),
  );
  return yield* Match.value(reply).pipe(
    Match.when({ kind: "ok" }, () => Effect.void),
    Match.when({ kind: "error" }, ({ code }) =>
      Effect.fail(new SelectedServerStorageError({ reason: code })),
    ),
    Match.exhaustive,
  );
});

export const NativeSelectedServerStoreLive = Layer.effect(
  SelectedServerStore,
  Effect.gen(function* () {
    const device = yield* Native.Device;
    const native: unknown =
      device.os === "ios"
        ? device.module("LyridSelectedServerStore")
        : undefined;
    const bridge = isNativeSelectedServerModule(native) ? native : undefined;

    return SelectedServerStore.of({
      read: Effect.gen(function* () {
        if (bridge === undefined) return yield* unavailable();
        const raw = yield* Effect.tryPromise({
          try: () => bridge.readSelectedServer(),
          catch: unavailable,
        });
        const reply = yield* decodeReadReply(raw, STRICT_OPTIONS).pipe(
          Effect.mapError(corrupt),
        );
        return yield* Match.value(reply).pipe(
          Match.when({ kind: "none" }, () => Effect.succeedNone),
          Match.when({ kind: "selected" }, ({ serverOrigin }) =>
            Effect.succeedSome(serverOrigin),
          ),
          Match.when({ kind: "error" }, ({ code }) =>
            Effect.fail(new SelectedServerStorageError({ reason: code })),
          ),
          Match.exhaustive,
        );
      }).pipe(Effect.withSpan("SelectedServerStore.read")),
      write: Effect.fn("SelectedServerStore.write")(function* (serverOrigin) {
        const origin = yield* decodeOrigin(serverOrigin).pipe(
          Effect.mapError(
            () => new SelectedServerStorageError({ reason: "invalidOrigin" }),
          ),
        );
        if (bridge === undefined) return yield* unavailable();
        const raw = yield* Effect.tryPromise({
          try: () => bridge.writeSelectedServer(origin),
          catch: unavailable,
        });
        yield* decodeAck(raw);
      }),
      clear: Effect.gen(function* () {
        if (bridge === undefined) return yield* unavailable();
        const raw = yield* Effect.tryPromise({
          try: () => bridge.clearSelectedServer(),
          catch: unavailable,
        });
        yield* decodeAck(raw);
      }).pipe(Effect.withSpan("SelectedServerStore.clear")),
    });
  }),
);
