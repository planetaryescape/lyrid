import { Native } from "@effect/ui-native";
import { Effect, Layer, Match, Option, Redacted, Schema } from "effect";
import {
  MAX_READER_MAP_PARAGRAPHS,
  ReaderMapError,
  ReaderMapMatcher,
} from "./ReaderMap";

export const NATIVE_READER_MAP_MODULE_NAME = "LyridReaderMap";

interface NativeReaderMapModule {
  readonly matchParagraphs: (request: {
    readonly query: string;
    readonly paragraphs: ReadonlyArray<ReadonlyArray<string>>;
  }) => Promise<unknown>;
}

function isNativeReaderMapModule(
  value: unknown,
): value is NativeReaderMapModule {
  return (
    typeof value === "object" &&
    value !== null &&
    "matchParagraphs" in value &&
    typeof value.matchParagraphs === "function"
  );
}

const decodeReply = Schema.decodeUnknownOption(
  Schema.Union([
    Schema.Struct({
      kind: Schema.Literal("matched"),
      matches: Schema.Array(Schema.Boolean).check(
        Schema.isMaxLength(MAX_READER_MAP_PARAGRAPHS),
      ),
    }),
    Schema.Struct({
      kind: Schema.Literal("error"),
      reason: Schema.Literals(["invalid_request", "too_large"]),
    }),
  ]),
);

export const NativeReaderMapLive = Layer.effect(
  ReaderMapMatcher,
  Effect.gen(function* () {
    const device = yield* Native.Device;
    const native: unknown =
      device.os === "ios"
        ? device.module(NATIVE_READER_MAP_MODULE_NAME)
        : undefined;
    return ReaderMapMatcher.of({
      match: Effect.fn("ReaderMapMatcher.match")(function* (query, paragraphs) {
        if (!isNativeReaderMapModule(native)) {
          return yield* new ReaderMapError({ reason: "unavailable" });
        }
        const fields = Redacted.value(paragraphs);
        const raw = yield* Effect.tryPromise({
          try: () =>
            native.matchParagraphs({
              query: Redacted.value(query),
              paragraphs: fields,
            }),
          catch: () => new ReaderMapError({ reason: "failed" }),
        });
        const reply = decodeReply(raw, { onExcessProperty: "error" });
        if (Option.isNone(reply)) {
          return yield* new ReaderMapError({ reason: "invalid_response" });
        }
        return yield* Match.value(reply.value).pipe(
          Match.when({ kind: "error" }, ({ reason }) =>
            Effect.fail(new ReaderMapError({ reason })),
          ),
          Match.when({ kind: "matched" }, ({ matches }) =>
            matches.length === fields.length
              ? Effect.succeed(matches)
              : Effect.fail(new ReaderMapError({ reason: "invalid_response" })),
          ),
          Match.exhaustive,
        );
      }),
    });
  }),
);
