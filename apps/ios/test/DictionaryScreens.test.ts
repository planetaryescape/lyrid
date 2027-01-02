import { Native, NativeRouter } from "@effect/ui-native";
import { TestDevice } from "@effect/ui-native/testing";
import { expect, it } from "@effect/vitest";
import { Effect, Layer, Option, Schema, Stream } from "effect";
import { Locator, Play, TestHost } from "effect/ui/testing";
import { AccountApi, AccountApiError } from "../src/account/AccountApi";
import { AccountSessionHost } from "../src/app/AccountSessionHost";
import { AppRoute } from "../src/app/Routes";
import {
  ENGLISH_DICTIONARY_SOURCE,
  NATIVE_ENGLISH_DICTIONARY_MODULE_NAME,
} from "../src/dictionary/EnglishDictionary";
import { ArticleDefine } from "../src/features/article/ArticleDefine";
import { DictionaryScreen } from "../src/features/room/DictionaryScreen";

const press = {
  locationX: 0,
  locationY: 0,
  pageX: 0,
  pageY: 0,
  timestamp: 0,
};

const articleProps = {
  articleId: "article",
  title: "River",
  unitIndex: null,
  paragraphIndex: 0,
  paragraph: "He caught a bass.",
};

const deviceLayer = (module: unknown) => {
  const base = TestDevice.layer("ios");
  return Layer.effect(
    Native.Device,
    Effect.map(Native.Device, (device): Native.Device => ({
      os: device.os,
      on: device.on,
      blur: device.blur,
      color: device.color,
      module: (name): unknown =>
        name === NATIVE_ENGLISH_DICTIONARY_MODULE_NAME
          ? module
          : device.module(name),
    })),
  ).pipe(Layer.provideMerge(base));
};

const api = (
  account: string | null,
  action: (
    path: string,
    word: string,
  ) => Effect.Effect<unknown, AccountApiError>,
  start: "signed_in" | "signed_out" | "no_server" = "signed_out",
) =>
  ({
    start: Effect.succeed(start),
    account: Effect.succeed(account),
    signOut: Effect.die("Unexpected sign out"),
    origin: Effect.die("Unexpected origin"),
    query: () => Effect.die("Unexpected query"),
    mutation: () => Effect.die("Unexpected mutation"),
    action: (path, args, result) =>
      action(path, typeof args.word === "string" ? args.word : "").pipe(
        Effect.flatMap((value) =>
          Schema.decodeUnknownEffect(result)(value).pipe(Effect.orDie),
        ),
      ),
  }) satisfies typeof AccountApi.Service;

const sessionHost = Layer.succeed(AccountSessionHost, {
  currentBinding: Effect.succeedNone,
  changes: Stream.make(Option.none()),
  selectServer: () => Effect.die("Unexpected select server"),
  sessionFor: () => Effect.die("Unexpected session"),
});

const platform = (module: unknown, account: typeof AccountApi.Service) =>
  Layer.mergeAll(
    TestHost.layer(),
    deviceLayer(module),
    sessionHost,
    NativeRouter.layer({ routes: AppRoute, prefixes: ["lyrid-effect://"] }),
    Layer.succeed(AccountApi, account),
  );

const bassModule = (requests: unknown[]) => ({
  async meanings(request: unknown) {
    requests.push(request);
    return {
      kind: "meanings",
      meanings: [
        {
          id: 1,
          word: "bass",
          part: "noun",
          pronunciation: "bæs",
          definition: "A spiny-finned fish.",
        },
        {
          id: 2,
          word: "bass",
          part: "noun",
          pronunciation: "beɪs",
          definition: "A musical instrument.",
        },
      ],
    };
  },
});

it.effect("defines a word from the bundled dictionary for a guest", () => {
  const requests: unknown[] = [];
  const dictionaryModule = bassModule(requests);
  const account = api(null, () => Effect.die("Unexpected server action"));
  return Effect.gen(function* () {
    const play = yield* Play.make(ArticleDefine, articleProps);
    yield* play.fire(Locator.testId("definition-word-3"), "press", press);
    yield* TestHost.settle;
    yield* play.expect(Locator.testId("definition-sentence")).toExist();
    yield* play.expect(Locator.text("A spiny-finned fish.")).toExist();
    yield* play.expect(Locator.text(ENGLISH_DICTIONARY_SOURCE)).toExist();
    expect(requests).toEqual([
      { word: "bass", sentence: "He caught a bass.", offset: 12 },
    ]);
    expect(play.root.model()?.unavailable).toBe(false);
  }).pipe(Effect.provide(platform(dictionaryModule, account)), Effect.scoped);
});

it.effect("shows no English entry for a missing guest word", () => {
  const dictionaryModule = {
    async meanings() {
      return { kind: "meanings", meanings: [] };
    },
  };
  const account = api(null, () => Effect.die("Unexpected server action"));
  return Effect.gen(function* () {
    const play = yield* Play.make(ArticleDefine, articleProps);
    yield* play.fire(Locator.testId("definition-word-3"), "press", press);
    yield* TestHost.settle;
    yield* play
      .expect(Locator.text("No English entry for this selection."))
      .toExist();
  }).pipe(Effect.provide(platform(dictionaryModule, account)), Effect.scoped);
});

it.effect("falls back to the server dictionary for a signed-in reader", () => {
  const dictionaryModule = {
    async meanings() {
      return { kind: "error", reason: "unavailable" };
    },
  };
  const calls: Array<{ path: string; word: string }> = [];
  const account = api(
    "reader",
    (path, word) => {
      calls.push({ path, word });
      return Effect.succeed({
        entries: [
          {
            phonetic: "/bæs/",
            meanings: [
              { partOfSpeech: "noun", definitions: ["A server fish."] },
            ],
            license: { name: "Wiktionary" },
          },
        ],
      });
    },
    "signed_in",
  );
  return Effect.gen(function* () {
    const play = yield* Play.make(ArticleDefine, articleProps);
    yield* play.fire(Locator.testId("definition-word-3"), "press", press);
    yield* TestHost.settle;
    yield* play.expect(Locator.text("A server fish.")).toExist();
    yield* play.expect(Locator.text("Wiktionary")).toExist();
    expect(calls).toEqual([
      { path: "actions/bible:defineEnglishWord", word: "bass" },
    ]);
  }).pipe(Effect.provide(platform(dictionaryModule, account)), Effect.scoped);
});

it.effect("looks up a word from the device dictionary for a guest", () => {
  const requests: unknown[] = [];
  const dictionaryModule = {
    async meanings(request: unknown) {
      requests.push(request);
      return {
        kind: "meanings",
        meanings: [
          {
            id: 9,
            word: "bank",
            part: "noun",
            pronunciation: "bæŋk",
            definition: "A financial institution.",
          },
        ],
      };
    },
  };
  const account = api(null, () => Effect.die("Unexpected server action"));
  return Effect.gen(function* () {
    const play = yield* Play.make(DictionaryScreen, { canGoBack: false });
    yield* TestHost.settle;
    yield* play.expect(Locator.text("No words yet")).toExist();
    yield* play.fire(Locator.testId("bar-trailing"), "select", {
      id: "lookup",
    });
    yield* TestHost.settle;
    yield* play.expect(Locator.testId("dictionary-lookup-input")).toExist();
    yield* play.fire(Locator.testId("dictionary-lookup-input"), "input", {
      value: "Bank.",
    });
    yield* play.fire(Locator.text("Look up"), "press", press);
    yield* TestHost.settle;
    yield* play.expect(Locator.text("A financial institution.")).toExist();
    yield* play.expect(Locator.text(ENGLISH_DICTIONARY_SOURCE)).toExist();
    expect(requests).toEqual([{ word: "bank", sentence: "bank", offset: 0 }]);
  }).pipe(Effect.provide(platform(dictionaryModule, account)), Effect.scoped);
});
