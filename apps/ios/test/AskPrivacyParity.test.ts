import { Native, NativeRouter } from "@effect/ui-native";
import { TestDevice } from "@effect/ui-native/testing";
import { expect, it } from "@effect/vitest";
import { Effect, Layer, Schema, Stream, Struct } from "effect";
import { Locator, Play, TestHost } from "effect/ui/testing";
import { AccountApi } from "../src/account/AccountApi";
import { AccountSessionHost } from "../src/app/AccountSessionHost";
import { AppRoute } from "../src/app/Routes";
import { Downloads } from "../src/downloads/Downloads";
import { ArticleAskScreen } from "../src/features/article/ArticleAskScreen";
import { AskScreen } from "../src/features/ask/AskScreen";
import {
  postSiteEndpoint,
  streamSiteEndpoint,
} from "../src/features/ask/AskTransport";
import { deviceOnlyMessage } from "../src/features/settings/askPreferences";
import { SettingsScreen } from "../src/features/settings/SettingsScreen";
import { LocalAccountKey } from "../src/library/AccountKey";
import { DocumentUpload } from "../src/library/DocumentUpload";

const unused = () => Effect.die("Unexpected account call");

const reply = <A>(result: Schema.ConstraintDecoder<A>, value: unknown) =>
  Schema.decodeUnknownEffect(result)(value).pipe(Effect.orDie);

const sessionHost = Layer.succeed(AccountSessionHost, {
  currentBinding: Effect.succeedNone,
  changes: Stream.empty,
  selectServer: unused,
  sessionFor: unused,
});

const withSettings = (
  stored: Record<string, unknown>,
  modules: Readonly<Record<string, unknown>> = {},
) => {
  const settings = {
    getConstants: () => ({ settings: stored }),
    setValues: (values: Record<string, unknown>) =>
      Object.assign(stored, values),
  };
  return Layer.effect(
    Native.Device,
    Effect.map(Native.Device, (base): Native.Device =>
      Struct.assign(base, {
        module: (name: string): unknown => {
          if (name === "SettingsManager") return settings;
          if (name in modules) return modules[name];
          return base.module(name);
        },
      }),
    ),
  ).pipe(Layer.provideMerge(TestDevice.layer("ios")));
};

const platform = (
  api: typeof AccountApi.Service,
  device: Layer.Layer<TestDevice.TestDevice>,
) =>
  Layer.mergeAll(
    TestHost.layer(),
    device,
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

const settingsAnswers = (
  overrides: Readonly<Record<string, unknown>> = {},
): Readonly<Record<string, unknown>> => ({
  "auth:currentReader": {
    isOwner: false,
    email: "reader@example.test",
    name: "reader",
  },
  "bible:preferences": { enabled: false, translation: "kjv", scope: "mixed" },
  "userSettings:getModels": {
    overrides: {},
    selected: { annotations: null, quick: null, deep: null },
    available: [],
    panels: [],
  },
  "userSettings:getSpeechVoice": { selected: "", voices: [] },
  "providerCredentials:list": [],
  "providerCredentials:capabilities": {},
  "chatgpt:connection": null,
  ...overrides,
});

const settingsApi = (
  query: (path: string) => unknown,
  action: (
    path: string,
    args: Readonly<Record<string, unknown>>,
  ) => unknown = unused,
  mutation: (
    path: string,
    args: Readonly<Record<string, unknown>>,
  ) => unknown = unused,
): typeof AccountApi.Service => ({
  start: Effect.succeed("signed_in"),
  account: Effect.succeed("reader"),
  signOut: unused(),
  origin: Effect.succeed("https://server.example.test"),
  query: (path, _args, result) => reply(result, query(path)),
  mutation: (path, args, result) => reply(result, mutation(path, args)),
  action: (path, args, result) => reply(result, action(path, args)),
});

const providerField = (label: string) =>
  Locator.make(label, (root) =>
    Locator.elements(root).filter(
      (node) => node.props?.accessibilityLabel === label,
    ),
  );

it.effect("saves the device-only and margin suggestion preferences", () => {
  const stored: Record<string, unknown> = {};
  const api = settingsApi((path) => settingsAnswers()[path]);
  return Effect.gen(function* () {
    const play = yield* Play.make(SettingsScreen, {
      canGoBack: false,
      active: true,
    });
    yield* play.fire(Locator.testId("row-services"), "press");
    yield* play.expect(Locator.text("Ask and Define")).toExist();
    expect(play.root.model()?.deviceOnly).toBe(false);
    yield* play.fire(Locator.testId("answer-with"), "select", {
      id: "device",
    });
    yield* TestHost.settle;
    expect(stored.answersOnDeviceOnly).toBe(true);
    expect(play.root.model()?.deviceOnly).toBe(true);

    const suggestions = Locator.make("margin suggestions", (root) =>
      Locator.elements(root).filter(
        (node) =>
          node.props?.accessibilityLabel === "Suggest thoughts in the margin",
      ),
    );
    yield* play.fire(suggestions, "change", { checked: false });
    yield* TestHost.settle;
    expect(stored.marginSuggestions).toBe(false);
    yield* play.expect(Locator.text("On this device")).toExist();
    yield* play.expect(Locator.text("Unavailable")).toExist();
  }).pipe(Effect.provide(platform(api, withSettings(stored))), Effect.scoped);
});

it.effect("blocks online answers when this device only is on", () => {
  let posted = 0;
  let streamed = 0;
  const stored: Record<string, unknown> = { answersOnDeviceOnly: true };
  const device = withSettings(stored, {
    LyridPost: {
      send: () => {
        posted += 1;
        return Promise.resolve({ status: 200, headers: {}, body: "x" });
      },
    },
    LyridPostStream: {
      startRequest: () => {
        streamed += 1;
      },
      cancelRequest: () => {},
      addListener: () => {},
      removeListeners: () => {},
    },
  });
  const api = settingsApi((path) => {
    if (path === "companionThreads:listKeptPreviews") {
      return { page: [], isDone: true, continueCursor: "" };
    }
    if (path === "articles:getById") return { _id: "a", title: "Title" };
    if (path === "summaries:getByArticle") return null;
    return [];
  });
  return Effect.gen(function* () {
    const host = Layer.succeed(AccountSessionHost, {
      currentBinding: Effect.die("Read the account while blocked"),
      changes: Stream.empty,
      selectServer: unused,
      sessionFor: unused,
    });
    const blocked = yield* postSiteEndpoint("/api/companion", {}).pipe(
      Effect.provide(Layer.merge(device, host)),
      Effect.flip,
    );
    expect(blocked.message).toBe(deviceOnlyMessage);
    const streamBlocked = yield* Stream.runCollect(
      streamSiteEndpoint("/api/library", {}),
    ).pipe(Effect.provide(Layer.merge(device, host)), Effect.flip);
    expect(streamBlocked.message).toBe(deviceOnlyMessage);
    expect(posted).toBe(0);
    expect(streamed).toBe(0);

    const play = yield* Play.make(AskScreen, { canGoBack: false });
    yield* TestHost.settle;
    yield* play.expect(Locator.text(deviceOnlyMessage)).toExist();
    yield* play.expect(Locator.testId("ask-library-input")).toBeAbsent();

    const article = yield* Play.make(ArticleAskScreen, {
      articleId: "a",
      canGoBack: false,
    });
    yield* TestHost.settle;
    yield* article.expect(Locator.text(deviceOnlyMessage)).toExist();
    yield* article.expect(Locator.testId("article-ask-input")).toBeAbsent();
    yield* article.expect(Locator.text("Summarise")).toBeAbsent();
    expect(posted).toBe(0);
    expect(streamed).toBe(0);
  }).pipe(Effect.provide(platform(api, device)), Effect.scoped);
});

it.effect(
  "asks before saving a provider key and sends processing consent",
  () => {
    const actions: Array<Readonly<Record<string, unknown>>> = [];
    const api = settingsApi(
      (path) => settingsAnswers()[path],
      (path, args) => {
        if (path !== "providerCredentials:save") return unused();
        actions.push({ path, ...args });
        return { provider: "openai", last4: "test" };
      },
    );
    const stored: Record<string, unknown> = {};
    return Effect.gen(function* () {
      const device = yield* TestDevice.TestDevice;
      const play = yield* Play.make(SettingsScreen, {
        canGoBack: false,
        active: true,
      });
      yield* play.fire(Locator.testId("row-services"), "press");
      yield* play.fire(Locator.testId("row-keys"), "press");
      yield* play.fire(providerField("OpenAI API key"), "input", {
        value: "sk-test",
      });
      yield* play.fire(Locator.testId("row-connect-openai"), "press");
      device.answerAlert("Cancel");
      yield* TestHost.settle;
      expect(actions).toEqual([]);

      yield* play.fire(Locator.testId("row-connect-openai"), "press");
      device.answerAlert("Allow and connect");
      yield* TestHost.settle;
      expect(actions).toEqual([
        {
          path: "providerCredentials:save",
          provider: "openai",
          apiKey: "sk-test",
          allowProcessing: true,
        },
      ]);
    }).pipe(Effect.provide(platform(api, withSettings(stored))), Effect.scoped);
  },
);

it.effect("allows a paused saved key only after the access alert", () => {
  const mutations: Array<Readonly<Record<string, unknown>>> = [];
  const api = settingsApi(
    (path) =>
      settingsAnswers({
        "providerCredentials:list": [
          {
            provider: "openai",
            last4: "1234",
            needsPermission: true,
            updatedAt: 10,
          },
        ],
      })[path],
    unused,
    (path, args) => {
      if (path !== "providerCredentials:allowSaved") return unused();
      mutations.push({ path, ...args });
      return null;
    },
  );
  const stored: Record<string, unknown> = {};
  return Effect.gen(function* () {
    const device = yield* TestDevice.TestDevice;
    const play = yield* Play.make(SettingsScreen, {
      canGoBack: false,
      active: true,
    });
    yield* play.fire(Locator.testId("row-services"), "press");
    yield* play.fire(Locator.testId("row-keys"), "press");
    yield* play.expect(Locator.text("Paused")).toExist();
    yield* play.fire(Locator.testId("row-review-openai"), "press");
    device.answerAlert("Cancel");
    yield* TestHost.settle;
    expect(mutations).toEqual([]);

    yield* play.fire(Locator.testId("row-review-openai"), "press");
    device.answerAlert("Allow and connect");
    yield* TestHost.settle;
    expect(mutations).toEqual([
      {
        path: "providerCredentials:allowSaved",
        provider: "openai",
        updatedAt: 10,
        allowProcessing: true,
      },
    ]);
  }).pipe(Effect.provide(platform(api, withSettings(stored))), Effect.scoped);
});
