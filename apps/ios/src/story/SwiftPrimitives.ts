import {
  Effect,
  Option,
  Schema,
  SchemaGetter,
  SchemaIssue,
  SchemaParser,
} from "effect";

const noNegativeZero = Schema.makeFilter(
  (value: number) => !Object.is(value, -0),
  { expected: "canonical number" },
);

const CanonicalDouble = Schema.Finite.pipe(
  Schema.decodeTo(Schema.Finite.check(noNegativeZero), {
    decode: SchemaGetter.transform((value) => (value === 0 ? 0 : value)),
    encode: SchemaGetter.passthrough(),
  }),
);

/** Matches Swift `Foundation.UUID(uuidString:)` (any 8-4-4-4-12 hex UUID). */
export const SwiftUuid = Schema.String.check(
  Schema.isPattern(
    /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/,
    { expected: "Swift UUID string" },
  ),
).pipe(Schema.brand("SwiftUuid"));
export type SwiftUuid = typeof SwiftUuid.Type;

export const StoryId = SwiftUuid.pipe(Schema.brand("StoryId"));
export type StoryId = typeof StoryId.Type;

export const SwiftInt = Schema.Int.check(noNegativeZero);

export const NonNegativeInt = SwiftInt.check(Schema.isGreaterThanOrEqualTo(0));

export const ParagraphIndexKey = Schema.String.check(
  Schema.isPattern(/^(?:0|[1-9][0-9]*)$/, {
    expected: "canonical non-negative integer key",
  }),
);

/** Swift `Date` default `JSONEncoder` value: seconds since 2001-01-01T00:00:00Z. */
export const SwiftDate = CanonicalDouble.pipe(Schema.brand("SwiftDate"));
export type SwiftDate = typeof SwiftDate.Type;

export const UnixMillis = CanonicalDouble.pipe(Schema.brand("UnixMillis"));

/**
 * Matches Swift `Foundation.URL` JSON strings. Darwin `JSONEncoder` always
 * encodes `URL` as a plain string and `JSONDecoder` rejects object-form URLs.
 */
export const SwiftUrl = Schema.String.check(
  Schema.makeFilter(
    (value) => {
      if (value.trim().length === 0) return false;
      for (let index = 0; index < value.length; index += 1) {
        const code = value.charCodeAt(index);
        if (code <= 0x1f || code === 0x7f) return false;
      }
      try {
        new URL(value, "https://example.invalid/");
        return true;
      } catch {
        return false;
      }
    },
    { expected: "valid URL string" },
  ),
);

/** Matches Swift `decodeIfPresent` (absent or `null`) and `encodeIfPresent` (omitted when absent). */
export const swiftOptionalKey = <S extends Schema.Top>(schema: S) =>
  Schema.optionalKey(Schema.NullOr(schema)).pipe(
    Schema.decodeTo(Schema.optionalKey(Schema.toType(schema)), {
      decode: SchemaGetter.transformOptional(
        Option.flatMap((value) =>
          value === null ? Option.none() : Option.some(value),
        ),
      ),
      encode: SchemaGetter.passthrough(),
    }),
  );

const decodeUuid = SchemaParser.decodeUnknownEffect(SwiftUuid);

/**
 * Matches Swift `[UUID: Value]` dictionaries, which `JSONEncoder` serializes
 * as a flat alternating array `[uuid0, value0, uuid1, value1, ...]`.
 */
export const swiftUuidMap = <V extends Schema.Top>(valueSchema: V) => {
  const decodeValue = SchemaParser.decodeUnknownEffect(valueSchema);
  const encodeValue = SchemaParser.encodeEffect(valueSchema);

  return Schema.Array(Schema.Unknown).pipe(
    Schema.decodeTo(Schema.ReadonlyMap(SwiftUuid, Schema.toType(valueSchema)), {
      decode: SchemaGetter.transformEffect(
        Effect.fn("SwiftPrimitives.decodeUuidMap")(
          function* (entries, options) {
            if (entries.length % 2 !== 0) {
              return yield* Effect.fail(
                new SchemaIssue.InvalidValue({
                  message: "expected even-length [uuid, value, ...] array",
                }),
              );
            }
            const result = new Map<SwiftUuid, V["Type"]>();
            const seen = new Set<string>();
            for (let index = 0; index < entries.length; index += 2) {
              const key = yield* decodeUuid(entries[index], options).pipe(
                Effect.mapError(
                  (issue) => new SchemaIssue.Pointer([index], issue),
                ),
              );
              const canonical = key.toLowerCase();
              if (seen.has(canonical)) {
                return yield* Effect.fail(
                  new SchemaIssue.Pointer(
                    [index],
                    new SchemaIssue.InvalidValue({
                      message: "duplicate key in Swift UUID dictionary array",
                    }),
                  ),
                );
              }
              seen.add(canonical);
              const value = yield* decodeValue(
                entries[index + 1],
                options,
              ).pipe(
                Effect.mapError(
                  (issue) => new SchemaIssue.Pointer([index + 1], issue),
                ),
              );
              result.set(key, value);
            }
            return result;
          },
        ),
      ),
      encode: SchemaGetter.transformEffect(
        Effect.fn("SwiftPrimitives.encodeUuidMap")(function* (map, options) {
          const out: Array<unknown> = [];
          for (const [key, value] of map.entries()) {
            out.push(key, yield* encodeValue(value, options));
          }
          return out;
        }),
      ),
    }),
  );
};

export const swiftSet = <V extends Schema.Top>(elementSchema: V) =>
  Schema.Array(elementSchema).pipe(
    Schema.decodeTo(Schema.ReadonlySet(Schema.toType(elementSchema)), {
      decode: SchemaGetter.transform((items) => new Set(items)),
      encode: SchemaGetter.transform((set) => Array.from(set)),
    }),
  );
