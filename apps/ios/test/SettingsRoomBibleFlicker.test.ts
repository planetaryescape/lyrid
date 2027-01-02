import { NativeRouter } from "@effect/ui-native";
import { TestDevice } from "@effect/ui-native/testing";
import { expect, it } from "@effect/vitest";
import { Effect, Layer, Option, Schema, Stream } from "effect";
import { Locator, Play, TestHost } from "effect/ui/testing";
import { AccountApi } from "../src/account/AccountApi";
import { AccountSessionHost } from "../src/app/AccountSessionHost";
import { AppRoute } from "../src/app/Routes";
import { Downloads } from "../src/downloads/Downloads";
import { BibleMessage } from "../src/features/bible/BibleSchemas";
import { BibleScreen } from "../src/features/bible/BibleScreen";
import { DocumentUpload } from "../src/library/DocumentUpload";
import { LocalAccountKey } from "../src/library/AccountKey";
import { SettingsScreen } from "../src/features/settings/SettingsScreen";
import { SourcesScreen } from "../src/features/settings/SourcesScreen";

const unused = () => Effect.die("Unexpected account call");

const sessionHost = Layer.succeed(AccountSessionHost, {
  currentBinding: Effect.succeedNone,
  changes: Stream.make(Option.none()),
  selectServer: unused,
  sessionFor: unused,
});

const platform = (api: typeof AccountApi.Service) =>
  Layer.mergeAll(
    TestHost.layer(),
    TestDevice.layer("ios"),
    sessionHost,
    Layer.mock(Downloads, {
      shelf: Effect.succeed({ _tag: "Ready" as const, items: [] }),
      owner: Effect.succeedSome(LocalAccountKey.make("reader")),
      forget: () => Effect.void,
      markDeleted: () => Effect.void,
    }),
    Layer.mock(DocumentUpload, {}),
    NativeRouter.layer({ routes: AppRoute, prefixes: ["lyrid-effect://"] }),
    Layer.succeed(AccountApi, api),
  );

const reply = <A>(result: Schema.ConstraintDecoder<A>, value: unknown) =>
  Schema.decodeUnknownEffect(result)(value).pipe(Effect.orDie);

const settingsAnswers = (
  reader: string,
): Readonly<Record<string, unknown>> => ({
  "auth:currentReader": {
    isOwner: false,
    email: `${reader}@example.test`,
    name: reader,
  },
  "bible:preferences": {
    enabled: false,
    translation: "kjv",
    scope: "mixed",
  },
  "userSettings:getModels": {
    overrides: {},
    selected: { annotations: null, quick: null, deep: null },
    available: [],
    panels: [],
  },
  "userSettings:getSpeechVoice": { selected: "", voices: [] },
  "apiTokens:list": [],
  "providerCredentials:list": [],
  "providerCredentials:capabilities": {},
  "chatgpt:connection": null,
});

it.effect("keeps settings content visible while returning to the tab", () => {
  let hold = false;
  const api: typeof AccountApi.Service = {
    start: Effect.succeed("signed_in"),
    account: Effect.succeed("reader"),
    signOut: unused(),
    origin: Effect.succeed("https://server.example.test"),
    query: (path, _args, result) =>
      hold ? Effect.never : reply(result, settingsAnswers("first")[path]),
    mutation: unused,
    action: unused,
  };

  return Effect.gen(function* () {
    const play = yield* Play.make(SettingsScreen, {
      canGoBack: false,
      active: true,
    });
    yield* play.expect(Locator.text(/first@example\.test/)).toExist();

    hold = true;
    play.root.setProps({ canGoBack: false, active: false });
    play.root.setProps({ canGoBack: false, active: true });
    yield* Effect.yieldNow;

    yield* play.expect(Locator.text(/first@example\.test/)).toExist();
    yield* play.expect(Locator.text("Loading preferences…")).toBeAbsent();
  }).pipe(Effect.provide(platform(api)), Effect.scoped);
});

it.effect("keeps sources visible while returning to the tab", () => {
  let hold = false;
  const answers: Readonly<Record<string, unknown>> = {
    "feeds:list": [
      {
        _id: "feed-one",
        title: "Example Feed",
        url: "https://example.test/feed",
        isActive: true,
      },
    ],
    "feedPolling:status": null,
    "feedSuggestions:list": [],
    "readwise:status": {
      connected: false,
      source: null,
      last4: null,
      error: null,
      checkedAt: null,
      syncedAt: null,
      pendingAnnotations: null,
      progress: null,
    },
    "apiTokens:list": [],
  };
  const api: typeof AccountApi.Service = {
    start: Effect.succeed("signed_in"),
    account: Effect.succeed("reader"),
    signOut: unused(),
    origin: Effect.succeed("https://server.example.test"),
    query: (path, _args, result) =>
      hold ? Effect.never : reply(result, path in answers ? answers[path] : []),
    mutation: unused,
    action: unused,
  };

  return Effect.gen(function* () {
    const play = yield* Play.make(SourcesScreen, {
      canGoBack: false,
      active: true,
    });
    yield* play.expect(Locator.text("Example Feed")).toExist();

    hold = true;
    play.root.setProps({ canGoBack: false, active: false });
    play.root.setProps({ canGoBack: false, active: true });
    yield* Effect.yieldNow;

    yield* play.expect(Locator.text("Example Feed")).toExist();
    yield* play.expect(Locator.text("Opening your sources...")).toBeAbsent();
    yield* play.expect(Locator.text("Loading sources…")).toBeAbsent();
  }).pipe(Effect.provide(platform(api)), Effect.scoped);
});

const idle: typeof AccountApi.Service = {
  start: Effect.succeed("signed_out"),
  account: Effect.succeed("reader"),
  signOut: Effect.void,
  origin: Effect.never,
  query: () => Effect.never,
  mutation: () => Effect.never,
  action: () => Effect.never,
};

it.effect("keeps kept passages visible while refreshing them", () =>
  Effect.gen(function* () {
    const play = yield* Play.make(BibleScreen, { canGoBack: false });
    const { send, model } = play.root;

    send(BibleMessage.Started({ status: "signed_in" }));
    send(
      BibleMessage.SetupLoaded({
        enabled: true,
        translations: [
          {
            id: 0,
            title: "World English Bible",
            shortName: "WEB",
            language: "en",
          },
        ],
        catalogueNotice: null,
        keptPassages: [
          {
            _id: "keep-one",
            referenceKey: "JHN.3",
            reference: "John 3",
            estimatedReadMinutes: 4,
            origins: [],
          },
        ],
        keptVerses: [],
      }),
    );
    send(BibleMessage.SelectTab({ tab: "kept" }));
    yield* Effect.yieldNow;

    expect(model()?.keptLoading).toBe(true);
    yield* play.expect(Locator.text("Loading kept passages…")).toBeAbsent();
  }).pipe(Effect.provide(platform(idle)), Effect.scoped),
);
