import { Native } from "@effect/ui-native";
import { Context, Effect, Layer, Match, Option, Schema } from "effect";
import { ServerOrigin, sessionContainerKey } from "../discovery/ServerOrigin";
import {
  AuthStorageError,
  OfflineReaderSnapshot,
  type SessionHandle,
} from "./AuthModels";
import type { PrivateAuthTransportInterface } from "./AuthTransport";

/** React Native native module name registered by the EffectHost iOS target. */
export const NATIVE_OFFLINE_READER_MODULE_NAME = "LyridOfflineReaderStore";

/** Wire protocol version shared between `LyridOfflineReaderStore` and this adapter. */
export const NATIVE_OFFLINE_READER_PROTOCOL_VERSION = 1 as const;

/** Durable non-secret offline reader snapshot storage contract matching `PrivateAuthTransport`. */
export type OfflineReaderStoreInterface = Pick<
  PrivateAuthTransportInterface,
  "readOfflineReader" | "writeOfflineReader" | "clearOfflineReader"
>;

/** Effect service tag for protected offline reader snapshot persistence. */
export class OfflineReaderStore extends Context.Service<
  OfflineReaderStore,
  OfflineReaderStoreInterface
>()("@lyrid/ios/OfflineReaderStore") {}

interface NativeOfflineReaderPayload {
  readonly serverOrigin: string;
  readonly sessionHandle: string;
  readonly readerId: string;
  readonly isOwner: boolean;
  readonly lastVerifiedAtMs: number;
}

interface NativeOfflineReaderModule {
  readonly readOfflineReader: (sessionHandle: string) => Promise<unknown>;
  readonly writeOfflineReader: (
    sessionHandle: string,
    snapshot: NativeOfflineReaderPayload,
  ) => Promise<unknown>;
  readonly clearOfflineReader: (sessionHandle: string) => Promise<unknown>;
}

function isNativeOfflineReaderModule(
  value: unknown,
): value is NativeOfflineReaderModule {
  return (
    typeof value === "object" &&
    value !== null &&
    "readOfflineReader" in value &&
    typeof value.readOfflineReader === "function" &&
    "writeOfflineReader" in value &&
    typeof value.writeOfflineReader === "function" &&
    "clearOfflineReader" in value &&
    typeof value.clearOfflineReader === "function"
  );
}

const NativeErrorCode = Schema.Literals(["corrupt", "unavailable"]);

const NativeErrorReply = Schema.Struct({
  version: Schema.Literal(NATIVE_OFFLINE_READER_PROTOCOL_VERSION),
  kind: Schema.Literal("error"),
  code: NativeErrorCode,
});

const NativeReadReply = Schema.Union([
  Schema.Struct({
    version: Schema.Literal(NATIVE_OFFLINE_READER_PROTOCOL_VERSION),
    kind: Schema.Literal("none"),
  }),
  Schema.Struct({
    version: Schema.Literal(NATIVE_OFFLINE_READER_PROTOCOL_VERSION),
    kind: Schema.Literal("snapshot"),
    snapshot: OfflineReaderSnapshot,
  }),
  NativeErrorReply,
]);

const NativeAckReply = Schema.Union([
  Schema.Struct({
    version: Schema.Literal(NATIVE_OFFLINE_READER_PROTOCOL_VERSION),
    kind: Schema.Literal("ok"),
  }),
  NativeErrorReply,
]);

const STRICT_OPTIONS = { onExcessProperty: "error" } as const;
const HANDLE_PREFIX = "server:";

const decodeOrigin = Schema.decodeUnknownOption(ServerOrigin);
const decodeSnapshot = Schema.decodeUnknownOption(OfflineReaderSnapshot);
const decodeReadReply = Schema.decodeUnknownOption(NativeReadReply);
const decodeAckReply = Schema.decodeUnknownOption(NativeAckReply);

const parseHandleOrigin = Effect.fnUntraced(function* (
  sessionHandle: SessionHandle,
) {
  const origin = sessionHandle.startsWith(HANDLE_PREFIX)
    ? decodeOrigin(sessionHandle.slice(HANDLE_PREFIX.length))
    : Option.none();
  if (
    Option.isNone(origin) ||
    sessionContainerKey(origin.value) !== sessionHandle
  ) {
    return yield* corrupt();
  }
  return origin.value;
});

const unavailable = () => new AuthStorageError({ reason: "unavailable" });
const corrupt = () => new AuthStorageError({ reason: "corrupt" });

const decodeAck = Effect.fnUntraced(function* (raw: unknown) {
  const reply = decodeAckReply(raw, STRICT_OPTIONS);
  if (Option.isNone(reply)) {
    return yield* corrupt();
  }
  return yield* Match.value(reply.value).pipe(
    Match.when({ kind: "ok" }, () => Effect.void),
    Match.when({ kind: "error" }, ({ code }) =>
      Effect.fail(new AuthStorageError({ reason: code })),
    ),
    Match.exhaustive,
  );
});

/**
 * Native iOS `OfflineReaderStore` Layer backed by the protected
 * `LyridOfflineReaderStore` module.
 *
 * Validates `SessionHandle` and `ServerOrigin` ownership on both write and
 * read boundaries, rejects extra fields and corrupt replies, and fails closed
 * with `AuthStorageError({ reason: "unavailable" })` when unavailable.
 */
export const NativeOfflineReaderStoreLive: Layer.Layer<OfflineReaderStore> =
  Layer.effect(
    OfflineReaderStore,
    Effect.gen(function* () {
      const device = yield* Native.Device;
      const native: unknown =
        device.os === "ios"
          ? device.module(NATIVE_OFFLINE_READER_MODULE_NAME)
          : undefined;
      if (!isNativeOfflineReaderModule(native)) {
        return OfflineReaderStore.of({
          readOfflineReader: Effect.fn("OfflineReaderStore.read")(() =>
            Effect.fail(unavailable()),
          ),
          writeOfflineReader: Effect.fn("OfflineReaderStore.write")(() =>
            Effect.fail(unavailable()),
          ),
          clearOfflineReader: Effect.fn("OfflineReaderStore.clear")(() =>
            Effect.fail(unavailable()),
          ),
        });
      }

      return OfflineReaderStore.of({
        readOfflineReader: Effect.fn("OfflineReaderStore.read")(
          function* (sessionHandle) {
            const expectedOrigin = yield* parseHandleOrigin(sessionHandle);
            const raw = yield* Effect.tryPromise({
              try: () => native.readOfflineReader(sessionHandle),
              catch: unavailable,
            });
            const reply = decodeReadReply(raw, STRICT_OPTIONS);
            if (Option.isNone(reply)) {
              return yield* corrupt();
            }
            return yield* Match.value(reply.value).pipe(
              Match.when({ kind: "none" }, () => Effect.succeedNone),
              Match.when({ kind: "snapshot" }, ({ snapshot }) =>
                snapshot.serverOrigin === expectedOrigin &&
                snapshot.sessionHandle === sessionHandle
                  ? Effect.succeedSome(snapshot)
                  : Effect.fail(corrupt()),
              ),
              Match.when({ kind: "error" }, ({ code }) =>
                Effect.fail(new AuthStorageError({ reason: code })),
              ),
              Match.exhaustive,
            );
          },
        ),

        writeOfflineReader: Effect.fn("OfflineReaderStore.write")(
          function* (sessionHandle, reader) {
            const expectedOrigin = yield* parseHandleOrigin(sessionHandle);
            const parsed = decodeSnapshot(reader, STRICT_OPTIONS);
            if (
              Option.isNone(parsed) ||
              parsed.value.serverOrigin !== expectedOrigin ||
              parsed.value.sessionHandle !== sessionHandle
            ) {
              return yield* corrupt();
            }
            const raw = yield* Effect.tryPromise({
              try: () => native.writeOfflineReader(sessionHandle, parsed.value),
              catch: unavailable,
            });
            yield* decodeAck(raw);
          },
        ),

        clearOfflineReader: Effect.fn("OfflineReaderStore.clear")(
          function* (sessionHandle) {
            yield* parseHandleOrigin(sessionHandle);
            const raw = yield* Effect.tryPromise({
              try: () => native.clearOfflineReader(sessionHandle),
              catch: unavailable,
            });
            yield* decodeAck(raw);
          },
        ),
      });
    }),
  );
