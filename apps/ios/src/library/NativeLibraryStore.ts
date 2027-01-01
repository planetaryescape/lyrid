import { Native } from "@effect/ui-native";
import { Effect, Layer, Match, Option, Result, Schema } from "effect";
import { Base64 } from "effect/encoding";
import { SwiftInt } from "../story/SwiftPrimitives";
import {
  type LibraryCommitResult,
  LibraryPersistence,
  LibraryPersistenceError,
  LibraryPersistenceFailureReason,
  type LibraryStoreSnapshot,
  type PersistedStoryRow,
  StoreRevision,
} from "./LibraryPersistence";

/** React Native native module name registered by the EffectHost iOS target. */
export const NATIVE_LIBRARY_STORE_MODULE_NAME = "LyridLibraryStore";

/** Wire protocol version shared between `LyridLibraryStore` and this adapter. */
export const NATIVE_LIBRARY_STORE_PROTOCOL_VERSION = 1 as const;

/** Maximum byte size of a single stored story body blob across the native bridge. */
export const MAX_LIBRARY_ROW_BYTES = 16 * 1024 * 1024;

/** Maximum cumulative byte size of a read snapshot or commit batch across the native bridge. */
export const MAX_LIBRARY_SNAPSHOT_BYTES = 64 * 1024 * 1024;

/** Maximum row count accepted in a single read snapshot or commit batch across the native bridge. */
export const MAX_LIBRARY_ROW_COUNT = 50_000;

interface NativeLibraryCommitRow {
  readonly id: string;
  readonly rank: number;
  readonly bodyBase64: string;
}

interface NativeLibraryCommitRequest {
  readonly version: typeof NATIVE_LIBRARY_STORE_PROTOCOL_VERSION;
  readonly kind: "migrate" | "upsert";
  readonly expectedRevision: number;
  readonly rows: ReadonlyArray<NativeLibraryCommitRow>;
}

interface NativeLibraryStoreModule {
  readonly readLibrary: () => Promise<unknown>;
  readonly commitLibrary: (
    request: NativeLibraryCommitRequest,
  ) => Promise<unknown>;
}

function isNativeLibraryStoreModule(
  value: unknown,
): value is NativeLibraryStoreModule {
  return (
    typeof value === "object" &&
    value !== null &&
    "readLibrary" in value &&
    typeof value.readLibrary === "function" &&
    "commitLibrary" in value &&
    typeof value.commitLibrary === "function"
  );
}

const STRICT_OPTIONS = { onExcessProperty: "error" } as const;

const NativeErrorReply = Schema.Struct({
  version: Schema.Literal(NATIVE_LIBRARY_STORE_PROTOCOL_VERSION),
  kind: Schema.Literal("error"),
  code: LibraryPersistenceFailureReason,
});

const BoundedRawRows = Schema.declare(
  (value): value is ReadonlyArray<unknown> =>
    Array.isArray(value) && value.length <= MAX_LIBRARY_ROW_COUNT,
);

const NativeReadEnvelope = Schema.Union([
  Schema.Struct({
    version: Schema.Literal(NATIVE_LIBRARY_STORE_PROTOCOL_VERSION),
    kind: Schema.Literal("sqlite"),
    userVersion: SwiftInt,
    revision: StoreRevision,
    rows: BoundedRawRows,
  }),
  Schema.Struct({
    version: Schema.Literal(NATIVE_LIBRARY_STORE_PROTOCOL_VERSION),
    kind: Schema.Literal("legacyJson"),
    userVersion: SwiftInt,
    revision: StoreRevision,
    payloadBase64: Schema.String,
  }),
  NativeErrorReply,
]);

const NativeWireRow = Schema.Struct({
  id: Schema.String,
  rank: SwiftInt,
  bodyBase64: Schema.String,
});

const NativeCommitReply = Schema.Union([
  Schema.Struct({
    version: Schema.Literal(NATIVE_LIBRARY_STORE_PROTOCOL_VERSION),
    kind: Schema.Literal("committed"),
    revision: StoreRevision,
  }),
  NativeErrorReply,
]);

const decodeReadEnvelope = Schema.decodeUnknownOption(NativeReadEnvelope);
const decodeWireRow = Schema.decodeUnknownOption(NativeWireRow);
const decodeCommitReply = Schema.decodeUnknownOption(NativeCommitReply);
const isSwiftInt = Schema.is(SwiftInt);

const unavailable = () =>
  new LibraryPersistenceError({ reason: "unavailable" });
const corrupt = () => new LibraryPersistenceError({ reason: "corrupt" });

function exactBase64ByteLength(
  encoded: string,
  maxBytes: number,
  allowEmpty: boolean,
): number | undefined {
  const length = encoded.length;
  if (length === 0) {
    return allowEmpty ? 0 : undefined;
  }
  if (length % 4 !== 0) {
    return undefined;
  }
  let padding = 0;
  if (encoded.endsWith("==")) {
    padding = 2;
  } else if (encoded.endsWith("=")) {
    padding = 1;
  }
  const byteLength = (length / 4) * 3 - padding;
  return byteLength <= maxBytes ? byteLength : undefined;
}

function decodeBase64Strict(encoded: string): Uint8Array | undefined {
  if (encoded.includes("\r") || encoded.includes("\n")) {
    return undefined;
  }
  const decoded = Base64.decode(encoded);
  return Result.isSuccess(decoded) ? decoded.success : undefined;
}

function decodeWireRows(
  rawRows: ReadonlyArray<unknown>,
): ReadonlyArray<PersistedStoryRow> | undefined {
  const parsedRows: Array<typeof NativeWireRow.Type> = [];
  let totalBytes = 0;
  for (let index = 0; index < rawRows.length; index += 1) {
    const parsed = decodeWireRow(rawRows[index], STRICT_OPTIONS);
    if (Option.isNone(parsed)) {
      return undefined;
    }
    const byteLength = exactBase64ByteLength(
      parsed.value.bodyBase64,
      MAX_LIBRARY_ROW_BYTES,
      false,
    );
    if (byteLength === undefined) {
      return undefined;
    }
    totalBytes += byteLength;
    if (totalBytes > MAX_LIBRARY_SNAPSHOT_BYTES) {
      return undefined;
    }
    parsedRows.push(parsed.value);
  }
  const rows: Array<PersistedStoryRow> = [];
  for (const row of parsedRows) {
    const body = decodeBase64Strict(row.bodyBase64);
    if (body === undefined) {
      return undefined;
    }
    rows.push({
      id: row.id,
      rank: row.rank,
      body,
    });
  }
  return rows;
}

/**
 * Native iOS `LibraryPersistence` Layer backed by the protected
 * `LyridLibraryStore` bridge module.
 *
 * Enforces strict version-1 wire envelopes, bounded row/byte Base64 transfers,
 * monotonic commit revisions, and privacy-safe `LibraryPersistenceError`
 * mapping without repeating `StoryCodec` semantic checks. Because
 * `LyridLibraryStore` exposes no cancellation hook, caller interruption stops
 * waiting immediately and ignores late native settlements. Fails closed with
 * `unavailable` outside iOS or when the native module is absent.
 */
export const NativeLibraryStoreLive: Layer.Layer<LibraryPersistence> =
  Layer.effect(
    LibraryPersistence,
    Effect.gen(function* () {
      const device = yield* Native.Device;
      const native: unknown =
        device.os === "ios"
          ? device.module(NATIVE_LIBRARY_STORE_MODULE_NAME)
          : undefined;

      if (!isNativeLibraryStoreModule(native)) {
        return LibraryPersistence.of({
          read: Effect.fail(unavailable()).pipe(
            Effect.withSpan("LibraryPersistence.read"),
          ),
          commit: Effect.fn("LibraryPersistence.commit")(() =>
            Effect.fail(unavailable()),
          ),
        });
      }

      return LibraryPersistence.of({
        read: Effect.gen(function* () {
          const raw = yield* Effect.tryPromise({
            try: () => native.readLibrary(),
            catch: unavailable,
          });
          const reply = decodeReadEnvelope(raw, STRICT_OPTIONS);
          if (Option.isNone(reply)) {
            return yield* corrupt();
          }
          return yield* Match.value(reply.value).pipe(
            Match.when({ kind: "error" }, ({ code }) =>
              Effect.fail(new LibraryPersistenceError({ reason: code })),
            ),
            Match.when(
              { kind: "legacyJson" },
              ({ userVersion, revision, payloadBase64 }) => {
                if (
                  exactBase64ByteLength(
                    payloadBase64,
                    MAX_LIBRARY_SNAPSHOT_BYTES,
                    true,
                  ) === undefined
                ) {
                  return Effect.fail(corrupt());
                }
                const payload = decodeBase64Strict(payloadBase64);
                return payload === undefined
                  ? Effect.fail(corrupt())
                  : Effect.succeed<LibraryStoreSnapshot>({
                      _tag: "legacyJson",
                      userVersion,
                      revision,
                      payload,
                    });
              },
            ),
            Match.when(
              { kind: "sqlite" },
              ({ userVersion, revision, rows }) => {
                const decodedRows = decodeWireRows(rows);
                return decodedRows === undefined
                  ? Effect.fail(corrupt())
                  : Effect.succeed<LibraryStoreSnapshot>({
                      _tag: "sqlite",
                      userVersion,
                      revision,
                      rows: decodedRows,
                    });
              },
            ),
            Match.exhaustive,
          );
        }).pipe(Effect.withSpan("LibraryPersistence.read")),

        commit: Effect.fn("LibraryPersistence.commit")(function* (request) {
          const kind = Match.value(request).pipe(
            Match.tagsExhaustive({
              migrate: () => "migrate" as const,
              upsert: () => "upsert" as const,
            }),
          );
          if (request.rows.length > MAX_LIBRARY_ROW_COUNT) {
            return yield* corrupt();
          }
          let totalBytes = 0;
          for (const row of request.rows) {
            const byteLength = row.body.byteLength;
            if (
              !isSwiftInt(row.rank) ||
              byteLength === 0 ||
              byteLength > MAX_LIBRARY_ROW_BYTES
            ) {
              return yield* corrupt();
            }
            totalBytes += byteLength;
            if (totalBytes > MAX_LIBRARY_SNAPSHOT_BYTES) {
              return yield* corrupt();
            }
          }
          const rows: Array<NativeLibraryCommitRow> = request.rows.map(
            (row) => ({
              id: row.id,
              rank: row.rank,
              bodyBase64: Base64.encode(row.body),
            }),
          );
          const raw = yield* Effect.tryPromise({
            try: () =>
              native.commitLibrary({
                version: NATIVE_LIBRARY_STORE_PROTOCOL_VERSION,
                kind,
                expectedRevision: request.expectedRevision,
                rows,
              }),
            catch: unavailable,
          });
          const reply = decodeCommitReply(raw, STRICT_OPTIONS);
          if (Option.isNone(reply)) {
            return yield* corrupt();
          }
          return yield* Match.value(reply.value).pipe(
            Match.when({ kind: "committed" }, ({ revision }) =>
              revision > request.expectedRevision
                ? Effect.succeed({ revision } satisfies LibraryCommitResult)
                : Effect.fail(corrupt()),
            ),
            Match.when({ kind: "error" }, ({ code }) =>
              Effect.fail(new LibraryPersistenceError({ reason: code })),
            ),
            Match.exhaustive,
          );
        }),
      });
    }),
  );
