import { Effect, Match, Schema } from "effect";
import {
  Annotation,
  AnswerThread,
  DefinitionRecord,
  KeptDraft,
  LineLook,
  MarginState,
  OfflineStamp,
  PageSource,
  PassageInk,
  ReaderSync,
  ReadingTime,
  ReflectionPrompts,
  Scripture,
  StoryArgument,
  StoryFeed,
} from "./StoryParts";
import {
  NonNegativeInt,
  ParagraphIndexKey,
  StoryId,
  SwiftInt,
  SwiftUrl,
  swiftOptionalKey,
  swiftSet,
  swiftUuidMap,
} from "./SwiftPrimitives";

export class StoryCodecError extends Schema.TaggedError<
  StoryCodecError,
  { readonly brand: unique symbol }
>()("StoryCodecError", {
  message: Schema.String,
}) {}

export class UnsupportedLibraryRevision extends Schema.TaggedError<
  UnsupportedLibraryRevision,
  { readonly brand: unique symbol }
>()("UnsupportedLibraryRevision", {
  revision: Schema.Unknown,
  message: Schema.String,
}) {}

/** Full lossless Effect Schema for Swift `Story` (`apps/ios/Desk/Library.swift`). */
export const Story = Schema.Struct({
  id: StoryId,
  title: Schema.String,
  url: swiftOptionalKey(SwiftUrl),
  paragraphs: Schema.Array(Schema.String),
  author: swiftOptionalKey(Schema.String),
  remoteID: swiftOptionalKey(Schema.String),
  accountID: swiftOptionalKey(Schema.String),
  bookPart: swiftOptionalKey(Schema.String),
  sync: swiftOptionalKey(ReaderSync),
  pageSource: swiftOptionalKey(PageSource),
  looks: swiftOptionalKey(Schema.Record(ParagraphIndexKey, LineLook)),
  scripture: swiftOptionalKey(Scripture),
  readingTimes: swiftOptionalKey(swiftUuidMap(ReadingTime)),
  position: NonNegativeInt,
  audioPosition: NonNegativeInt,
  finished: Schema.Boolean,
  favorite: Schema.Boolean,
  marks: swiftSet(NonNegativeInt),
  ink: swiftOptionalKey(swiftUuidMap(PassageInk)),
  dictionaryLookups: swiftOptionalKey(Schema.Array(DefinitionRecord)),
  pdfPages: swiftOptionalKey(Schema.Array(NonNegativeInt)),
  pdfDigest: swiftOptionalKey(Schema.String),
  notes: Schema.Record(ParagraphIndexKey, Schema.String),
  noteKeys: swiftOptionalKey(Schema.Record(ParagraphIndexKey, Schema.String)),
  summary: Schema.String,
  saved: swiftOptionalKey(Schema.Boolean),
  keptAnswers: swiftOptionalKey(
    Schema.Record(ParagraphIndexKey, Schema.String),
  ),
  reflection: swiftOptionalKey(Schema.String),
  rating: swiftOptionalKey(SwiftInt),
  pencil: swiftOptionalKey(Schema.Record(ParagraphIndexKey, Schema.String)),
  remarks: swiftOptionalKey(Schema.Array(Annotation)),
  threads: swiftOptionalKey(Schema.Array(AnswerThread)),
  argument: swiftOptionalKey(StoryArgument),
  topics: swiftOptionalKey(Schema.Array(Schema.String)),
  feed: swiftOptionalKey(StoryFeed),
  margin: swiftOptionalKey(MarginState),
  prompts: swiftOptionalKey(ReflectionPrompts),
  response: swiftOptionalKey(Schema.String),
  impressions: swiftOptionalKey(Schema.Array(Schema.String)),
  parted: swiftOptionalKey(Schema.Boolean),
  drafts: swiftOptionalKey(Schema.Record(Schema.String, KeptDraft)),
  stamp: swiftOptionalKey(OfflineStamp),
});
export interface Story extends Schema.Schema.Type<typeof Story> {}

const StoryJson = Schema.fromJsonString(Story);
const LegacyLibraryJson = Schema.fromJsonString(Schema.Array(Story));

export interface StoredStoryRowInput {
  readonly id: unknown;
  readonly rank: unknown;
  readonly body: Uint8Array | string;
}

export interface StoredStoryRow {
  readonly rank: number;
  readonly story: Story;
}

export interface EncodedStoredStoryRow {
  readonly id: StoryId;
  readonly rank: number;
  readonly body: Uint8Array;
}

export type LibrarySnapshotInput =
  | {
      readonly _tag: "sqlite";
      readonly userVersion: unknown;
      readonly rows: ReadonlyArray<StoredStoryRowInput>;
    }
  | {
      readonly _tag: "legacyJson";
      readonly userVersion: unknown;
      readonly payload: Uint8Array | string;
    };

const STRICT = { onExcessProperty: "error" } as const;
const utf8Decoder = new TextDecoder("utf-8", { fatal: true });
const utf8Encoder = new TextEncoder();

const decodeStoryJsonSchema = Schema.decodeUnknownEffect(StoryJson, STRICT);
const encodeStoryJsonSchema = Schema.encodeEffect(StoryJson);
const decodeLegacyJsonSchema = Schema.decodeUnknownEffect(
  LegacyLibraryJson,
  STRICT,
);
const encodeLegacyJsonSchema = Schema.encodeEffect(LegacyLibraryJson);
const decodeUnknownRank = Schema.decodeUnknownEffect(SwiftInt);
const decodeRank = Schema.decodeEffect(SwiftInt);

const codecError = (message: string) => () => new StoryCodecError({ message });

const decodeUtf8 = Effect.fnUntraced(function* (input: Uint8Array | string) {
  if (typeof input === "string") return input;
  return yield* Effect.try({
    try: () => utf8Decoder.decode(input),
    catch: () => new StoryCodecError({ message: "Invalid UTF-8 story bytes" }),
  });
});

export const decodeStory = Effect.fn("StoryCodec.decodeStory")(function* (
  input: Uint8Array | string,
) {
  const json = yield* decodeUtf8(input);
  return yield* decodeStoryJsonSchema(json).pipe(
    Effect.mapError(codecError("Invalid story JSON")),
  );
});

export const encodeStoryJson = Effect.fn("StoryCodec.encodeStoryJson")(
  function* (story: Story) {
    return yield* encodeStoryJsonSchema(story).pipe(
      Effect.mapError(codecError("Could not encode story JSON")),
    );
  },
);

export const encodeStoryBlob = Effect.fn("StoryCodec.encodeStoryBlob")(
  function* (story: Story) {
    const json = yield* encodeStoryJson(story);
    return utf8Encoder.encode(json);
  },
);

export const encodeLegacyLibrary = Effect.fn("StoryCodec.encodeLegacyLibrary")(
  function* (stories: ReadonlyArray<Story>) {
    return yield* encodeLegacyJsonSchema(stories).pipe(
      Effect.mapError(codecError("Could not encode legacy library JSON")),
    );
  },
);

export const decodeStoredStoryRow = Effect.fn(
  "StoryCodec.decodeStoredStoryRow",
)(function* (row: StoredStoryRowInput) {
  const rank = yield* decodeUnknownRank(row.rank).pipe(
    Effect.mapError(codecError("Invalid SQLite row rank")),
  );
  const story = yield* decodeStory(row.body);
  if (
    typeof row.id !== "string" ||
    row.id.toLowerCase() !== story.id.toLowerCase()
  ) {
    return yield* new StoryCodecError({
      message: "SQLite row id does not match story.id",
    });
  }
  return { rank, story } satisfies StoredStoryRow;
});

export const encodeStoredStoryRow = Effect.fn(
  "StoryCodec.encodeStoredStoryRow",
)(function* (story: Story, rank: number) {
  const validRank = yield* decodeRank(rank).pipe(
    Effect.mapError(codecError("Invalid SQLite row rank")),
  );
  const body = yield* encodeStoryBlob(story);
  return {
    id: StoryId.make(story.id.toUpperCase(), { disableChecks: true }),
    rank: validRank,
    body,
  } satisfies EncodedStoredStoryRow;
});

export const decodeLibrarySnapshot = Effect.fn(
  "StoryCodec.decodeLibrarySnapshot",
)(function* (snapshot: LibrarySnapshotInput) {
  return yield* Match.value(snapshot).pipe(
    Match.tagsExhaustive({
      legacyJson: ({ userVersion, payload }) =>
        Effect.gen(function* () {
          if (userVersion !== 0) {
            return yield* new UnsupportedLibraryRevision({
              revision: userVersion,
              message: "Legacy Library.json requires format revision 0",
            });
          }
          const json = yield* decodeUtf8(payload);
          return yield* decodeLegacyJsonSchema(json).pipe(
            Effect.mapError(codecError("Invalid legacy library JSON")),
          );
        }),
      sqlite: ({ userVersion, rows }) =>
        Effect.gen(function* () {
          if (userVersion !== 0 && userVersion !== 1) {
            return yield* new UnsupportedLibraryRevision({
              revision: userVersion,
              message: "Unsupported SQLite library format revision",
            });
          }
          if (userVersion === 0 && rows.length > 0) {
            return yield* new StoryCodecError({
              message: "Unmigrated revision 0 library cannot contain rows",
            });
          }
          const decoded: Array<StoredStoryRow> = [];
          const seen = new Set<string>();
          for (const row of rows) {
            const parsed = yield* decodeStoredStoryRow(row);
            const key = parsed.story.id.toLowerCase();
            if (seen.has(key)) {
              return yield* new StoryCodecError({
                message: "Duplicate story id in SQLite rows",
              });
            }
            seen.add(key);
            decoded.push(parsed);
          }
          decoded.sort((left, right) => right.rank - left.rank);
          return decoded.map((entry) => entry.story);
        }),
    }),
  );
});
