import { Effect, Schema } from "effect";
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

const STRICT = { onExcessProperty: "error" } as const;
const utf8Decoder = new TextDecoder("utf-8", { fatal: true });
const utf8Encoder = new TextEncoder();

const decodeStoryJsonSchema = Schema.decodeUnknownEffect(StoryJson, STRICT);
const encodeStoryJsonSchema = Schema.encodeEffect(StoryJson);

const toCodecError = (error: Schema.SchemaError): StoryCodecError =>
  new StoryCodecError({ message: error.message });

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
  return yield* decodeStoryJsonSchema(json).pipe(Effect.mapError(toCodecError));
});

export const encodeStoryJson = Effect.fn("StoryCodec.encodeStoryJson")(
  function* (story: Story) {
    return yield* encodeStoryJsonSchema(story).pipe(
      Effect.mapError(toCodecError),
    );
  },
);

export const encodeStoryBlob = Effect.fn("StoryCodec.encodeStoryBlob")(
  function* (story: Story) {
    const json = yield* encodeStoryJson(story);
    return utf8Encoder.encode(json);
  },
);
