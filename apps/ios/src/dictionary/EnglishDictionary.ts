import { Native } from "@effect/ui-native";
import { Context, Effect, Layer, Option, Schema } from "effect";
import type { AccountApi } from "../account/AccountApi";

export const ENGLISH_DICTIONARY_SOURCE = "Open English Wordnet · 2026";
export const NATIVE_ENGLISH_DICTIONARY_MODULE_NAME = "LyridEnglishDictionary";

export const WordMeaning = Schema.Struct({
  id: Schema.Finite,
  word: Schema.String,
  part: Schema.String,
  pronunciation: Schema.String,
  definition: Schema.String,
});
export interface WordMeaning extends Schema.Schema.Type<typeof WordMeaning> {}

export const DictionarySense = Schema.Struct({
  heading: Schema.String,
  definition: Schema.String,
});
export interface DictionarySense extends Schema.Schema.Type<
  typeof DictionarySense
> {}

export class EnglishDictionaryError extends Schema.TaggedError<
  EnglishDictionaryError,
  { readonly brand: unique symbol }
>()("EnglishDictionary.Error", {
  reason: Schema.Literals([
    "unavailable",
    "invalid_request",
    "invalid_response",
  ]),
}) {}

export interface EnglishDictionaryRequest {
  readonly word: string;
  readonly sentence?: string;
  readonly offset?: number;
}

export interface EnglishDictionaryInterface {
  readonly meanings: (
    request: EnglishDictionaryRequest,
  ) => Effect.Effect<ReadonlyArray<WordMeaning>, EnglishDictionaryError>;
}

export class EnglishDictionary extends Context.Service<
  EnglishDictionary,
  EnglishDictionaryInterface
>()("@lyrid/ios/EnglishDictionary") {}

const ServerEnglishMeaning = Schema.Struct({
  entries: Schema.Array(
    Schema.Struct({
      phonetic: Schema.optionalKey(Schema.String),
      meanings: Schema.Array(
        Schema.Struct({
          partOfSpeech: Schema.String,
          definitions: Schema.Array(Schema.String),
        }),
      ),
      license: Schema.optionalKey(Schema.Struct({ name: Schema.String })),
    }),
  ),
});
type ServerEnglishMeaning = typeof ServerEnglishMeaning.Type;

export const serverSenses = (meaning: ServerEnglishMeaning) =>
  meaning.entries.flatMap((entry) =>
    entry.meanings.flatMap((part) =>
      part.definitions.map((definition) => ({
        heading: entry.phonetic
          ? `${part.partOfSpeech}  ${entry.phonetic}`
          : part.partOfSpeech,
        definition,
      })),
    ),
  );

export function meaningHeading(
  meaning: WordMeaning,
  selectedWord: string,
): string {
  const part =
    meaning.pronunciation.length > 0
      ? `${meaning.part}  /${meaning.pronunciation}/`
      : meaning.part;
  return meaning.word.toLowerCase() === selectedWord.toLowerCase()
    ? part
    : `${meaning.word} · ${part}`;
}

export const localSenses = (
  meanings: ReadonlyArray<WordMeaning>,
  selectedWord: string,
): ReadonlyArray<DictionarySense> =>
  meanings.map((meaning) => ({
    heading: meaningHeading(meaning, selectedWord),
    definition: meaning.definition,
  }));

export type WordLookupResult =
  | {
      readonly _tag: "Found";
      readonly senses: ReadonlyArray<DictionarySense>;
      readonly source: string;
      readonly local: boolean;
    }
  | { readonly _tag: "Missing" }
  | { readonly _tag: "Unavailable" };

export const lookupEnglishWord = (
  api: typeof AccountApi.Service,
  dictionary: EnglishDictionaryInterface,
  input: EnglishDictionaryRequest,
): Effect.Effect<WordLookupResult> =>
  Effect.gen(function* () {
    const local = yield* dictionary.meanings(input).pipe(
      Effect.match({
        onSuccess: (meanings) => ({
          ok: true as const,
          meanings,
        }),
        onFailure: () => ({
          ok: false as const,
          meanings: [] as ReadonlyArray<WordMeaning>,
        }),
      }),
    );
    if (local.ok && local.meanings.length > 0) {
      return {
        _tag: "Found" as const,
        senses: localSenses(local.meanings, input.word),
        source: ENGLISH_DICTIONARY_SOURCE,
        local: true,
      };
    }
    const account = yield* api.account.pipe(Effect.orElseSucceed(() => null));
    if (account === null) {
      return local.ok
        ? { _tag: "Missing" as const }
        : { _tag: "Unavailable" as const };
    }
    return yield* api
      .action(
        "actions/bible:defineEnglishWord",
        { word: input.word },
        ServerEnglishMeaning,
      )
      .pipe(
        Effect.map((meaning): WordLookupResult => ({
          _tag: "Found",
          senses: serverSenses(meaning),
          source: meaning.entries[0]?.license?.name ?? "",
          local: false,
        })),
        Effect.orElseSucceed(() => ({ _tag: "Unavailable" as const })),
      );
  });

interface NativeEnglishDictionaryModule {
  readonly meanings: (request: EnglishDictionaryRequest) => Promise<unknown>;
}

function isNativeEnglishDictionaryModule(
  value: unknown,
): value is NativeEnglishDictionaryModule {
  return (
    typeof value === "object" &&
    value !== null &&
    "meanings" in value &&
    typeof value.meanings === "function"
  );
}

const NativeDictionaryReply = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("meanings"),
    meanings: Schema.Array(WordMeaning).check(Schema.isMaxLength(200)),
  }),
  Schema.Struct({
    kind: Schema.Literal("error"),
    reason: Schema.Literals(["unavailable", "invalid_request"]),
  }),
]);
const decodeNativeReply = Schema.decodeUnknownOption(NativeDictionaryReply);
const decodeStrict = { onExcessProperty: "error" } as const;

export const NativeEnglishDictionaryLive: Layer.Layer<EnglishDictionary> =
  Layer.effect(
    EnglishDictionary,
    Effect.gen(function* () {
      const device = yield* Native.Device;
      const native: unknown =
        device.os === "ios"
          ? device.module(NATIVE_ENGLISH_DICTIONARY_MODULE_NAME)
          : undefined;
      return EnglishDictionary.of({
        meanings: Effect.fn("EnglishDictionary.meanings")(function* (request) {
          if (!isNativeEnglishDictionaryModule(native)) {
            return yield* new EnglishDictionaryError({ reason: "unavailable" });
          }
          const raw = yield* Effect.tryPromise({
            try: () => native.meanings(request),
            catch: () => new EnglishDictionaryError({ reason: "unavailable" }),
          });
          const reply = decodeNativeReply(raw, decodeStrict);
          if (Option.isNone(reply)) {
            return yield* new EnglishDictionaryError({
              reason: "invalid_response",
            });
          }
          if (reply.value.kind === "error") {
            return yield* new EnglishDictionaryError({
              reason: reply.value.reason,
            });
          }
          return reply.value.meanings;
        }),
      });
    }),
  );
