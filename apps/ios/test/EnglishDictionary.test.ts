import { Native } from "@effect/ui-native";
import { describe, expect, it } from "@effect/vitest";
import { Effect, Layer, Schema } from "effect";
import { AccountApi, AccountApiError } from "../src/account/AccountApi";
import {
  ENGLISH_DICTIONARY_SOURCE,
  EnglishDictionary,
  EnglishDictionaryError,
  localSenses,
  lookupEnglishWord,
  NATIVE_ENGLISH_DICTIONARY_MODULE_NAME,
  NativeEnglishDictionaryLive,
} from "../src/dictionary/EnglishDictionary";
import { definitionContext } from "../src/features/article/ArticleDefinition";

const meaning = {
  id: 7,
  word: "bass",
  part: "noun",
  pronunciation: "bæs",
  definition: "A spiny-finned fish.",
};

const nativeLayer = (module: unknown, os = "ios") =>
  NativeEnglishDictionaryLive.pipe(
    Layer.provide(
      Layer.succeed(Native.Device, {
        os,
        module: (name) =>
          name === NATIVE_ENGLISH_DICTIONARY_MODULE_NAME ? module : undefined,
        on: () => () => {},
        blur() {},
        color: (value) => value,
      }),
    ),
  );

const unused = (name: string) => Effect.die(`Unexpected ${name}`);

const api = (
  account: string | null,
  onAction: (
    path: string,
    args: Readonly<Record<string, unknown>>,
  ) => Effect.Effect<unknown, AccountApiError>,
) =>
  ({
    start: Effect.succeed("signed_in"),
    account: Effect.succeed(account),
    signOut: unused("sign out"),
    origin: unused("origin"),
    query: () => unused("query"),
    mutation: () => unused("mutation"),
    action: (path, args, result) =>
      onAction(path, args).pipe(
        Effect.flatMap((value) =>
          Schema.decodeUnknownEffect(result)(value).pipe(Effect.orDie),
        ),
      ),
  }) satisfies typeof AccountApi.Service;

const dictionary = (
  meanings: Effect.Effect<
    ReadonlyArray<typeof meaning>,
    EnglishDictionaryError
  >,
) =>
  EnglishDictionary.of({
    meanings: () => meanings,
  });

describe("English dictionary", () => {
  it("maps local meanings with the selected word and pronunciation", () => {
    expect(localSenses([meaning], "bass")).toEqual([
      { heading: "noun  /bæs/", definition: meaning.definition },
    ]);
    expect(localSenses([{ ...meaning, word: "catch" }], "caught")).toEqual([
      { heading: "catch · noun  /bæs/", definition: meaning.definition },
    ]);
  });

  it("points the lookup at the tapped occurrence inside its sentence", () => {
    const passage = "I caught a bass while you played the bass.";
    const tapped = passage.lastIndexOf("bass");
    const context = definitionContext(passage, "bass", tapped);
    expect(context?.sentence).toBe(passage);
    expect(
      context?.sentence.slice(context.offset, context.offset + "bass".length),
    ).toBe("bass");
    expect(context?.offset).toBe(passage.lastIndexOf("bass"));
  });

  it.effect("passes the word, sentence and offset to the bundled lookup", () =>
    Effect.gen(function* () {
      const requests: unknown[] = [];
      const layer = nativeLayer({
        async meanings(request: unknown) {
          requests.push(request);
          return { kind: "meanings", meanings: [meaning] };
        },
      });
      const result = yield* EnglishDictionary.use((service) =>
        service.meanings({ word: "bass", sentence: "A bank bass.", offset: 7 }),
      ).pipe(Effect.provide(layer));
      expect(result).toEqual([meaning]);
      expect(requests).toEqual([
        { word: "bass", sentence: "A bank bass.", offset: 7 },
      ]);
    }),
  );

  it.effect("reports unavailable, missing and malformed native replies", () =>
    Effect.gen(function* () {
      const missing = yield* EnglishDictionary.use((service) =>
        service.meanings({ word: "bass" }),
      ).pipe(Effect.flip, Effect.provide(nativeLayer(undefined)));
      expect(missing.reason).toBe("unavailable");

      const refused = yield* EnglishDictionary.use((service) =>
        service.meanings({ word: "bass" }),
      ).pipe(
        Effect.flip,
        Effect.provide(
          nativeLayer({
            async meanings() {
              return { kind: "error", reason: "unavailable" };
            },
          }),
        ),
      );
      expect(refused.reason).toBe("unavailable");

      const invalid = yield* EnglishDictionary.use((service) =>
        service.meanings({ word: "bass" }),
      ).pipe(
        Effect.flip,
        Effect.provide(
          nativeLayer({
            async meanings() {
              return {
                kind: "meanings",
                meanings: [{ ...meaning, id: "seven" }],
              };
            },
          }),
        ),
      );
      expect(invalid.reason).toBe("invalid_response");
    }),
  );

  it.effect("uses a local definition first without calling the server", () =>
    Effect.gen(function* () {
      const result = yield* lookupEnglishWord(
        api("reader", () => unused("server action")),
        dictionary(Effect.succeed([meaning])),
        { word: "bass", sentence: "He caught a bass.", offset: 12 },
      );
      expect(result).toEqual({
        _tag: "Found",
        senses: [{ heading: "noun  /bæs/", definition: meaning.definition }],
        source: ENGLISH_DICTIONARY_SOURCE,
        local: true,
      });
    }),
  );

  it.effect("returns missing for a guest without server lookup", () =>
    Effect.gen(function* () {
      const result = yield* lookupEnglishWord(
        api(null, () => unused("server action")),
        dictionary(Effect.succeed([])),
        { word: "bass" },
      );
      expect(result).toEqual({ _tag: "Missing" });
    }),
  );

  it.effect(
    "returns unavailable for a guest when the bundled dictionary fails",
    () =>
      Effect.gen(function* () {
        const result = yield* lookupEnglishWord(
          api(null, () => unused("server action")),
          dictionary(
            Effect.fail(new EnglishDictionaryError({ reason: "unavailable" })),
          ),
          { word: "bass" },
        );
        expect(result).toEqual({ _tag: "Unavailable" });
      }),
  );

  it.effect("falls back to the server for a signed-in reader", () =>
    Effect.gen(function* () {
      const calls: Array<string> = [];
      const result = yield* lookupEnglishWord(
        api("reader", (path) => {
          calls.push(path);
          return Effect.succeed({
            entries: [
              {
                phonetic: "/bæs/",
                meanings: [{ partOfSpeech: "noun", definitions: ["A fish."] }],
                license: { name: "Wiktionary" },
              },
            ],
          });
        }),
        dictionary(Effect.succeed([])),
        { word: "bass" },
      );
      expect(calls).toEqual(["actions/bible:defineEnglishWord"]);
      expect(result).toEqual({
        _tag: "Found",
        senses: [{ heading: "noun  /bæs/", definition: "A fish." }],
        source: "Wiktionary",
        local: false,
      });
    }),
  );

  it.effect("returns unavailable when the signed-in fallback fails", () =>
    Effect.gen(function* () {
      const result = yield* lookupEnglishWord(
        api("reader", () =>
          Effect.fail(
            new AccountApiError({ reason: "offline", message: "Offline" }),
          ),
        ),
        dictionary(Effect.succeed([])),
        { word: "bass" },
      );
      expect(result).toEqual({ _tag: "Unavailable" });
    }),
  );
});
