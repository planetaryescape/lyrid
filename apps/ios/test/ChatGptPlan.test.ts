import { NativeRouter } from "@effect/ui-native";
import { TestDevice } from "@effect/ui-native/testing";
import { expect, it } from "@effect/vitest";
import { Effect, Layer, Option, Schema, Stream } from "effect";
import { Locator, Play, TestHost } from "effect/ui/testing";
import { AccountApi } from "../src/account/AccountApi";
import { AccountSessionHost } from "../src/app/AccountSessionHost";
import { AppRoute } from "../src/app/Routes";
import { Downloads } from "../src/downloads/Downloads";
import { SettingsScreen } from "../src/features/settings/SettingsScreen";
import { LocalAccountKey } from "../src/library/AccountKey";
import { DocumentUpload } from "../src/library/DocumentUpload";

type Args = Readonly<Record<string, unknown>>;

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

const modelCatalogue = (available: ReadonlyArray<unknown> = []) => ({
  overrides: {},
  selected: { annotations: null, quick: null, deep: null },
  available,
  panels: [],
});

const answers = (
  overrides: Readonly<Record<string, unknown>> = {},
): Readonly<Record<string, unknown>> => ({
  "auth:currentReader": {
    isOwner: false,
    email: "reader@example.test",
    name: "reader",
  },
  "bible:preferences": { enabled: false, translation: "kjv", scope: "mixed" },
  "userSettings:getModels": modelCatalogue(),
  "userSettings:getSpeechVoice": { selected: "", voices: [] },
  "providerCredentials:list": [],
  "providerCredentials:capabilities": {},
  "chatgpt:connection": null,
  ...overrides,
});

const api = (
  query: (path: string) => unknown,
  action: (path: string, args: Args) => unknown = unused,
  mutation: (path: string, args: Args) => unknown = unused,
): typeof AccountApi.Service => ({
  start: Effect.succeed("signed_in"),
  account: Effect.succeed("reader"),
  signOut: unused(),
  origin: Effect.succeed("https://server.example.test"),
  query: (path, _args, result) => reply(result, query(path)),
  mutation: (path, args, result) => reply(result, mutation(path, args)),
  action: (path, args, result) => reply(result, action(path, args)),
});

const openServices = (play: {
  readonly expect: (locator: Locator.Locator) => {
    readonly toExist: () => Effect.Effect<void, Play.StepError>;
  };
  readonly fire: (
    locator: Locator.Locator,
    event: string,
  ) => Effect.Effect<void, Play.StepError>;
}) =>
  Effect.gen(function* () {
    yield* play.expect(Locator.text("Settings")).toExist();
    yield* play.fire(Locator.testId("row-services"), "press");
  });

it.effect(
  "asks before connecting ChatGPT and opens the returned sign-in URL",
  () => {
    const started: Array<Args> = [];
    const service: typeof AccountApi.Service = {
      ...api(() => null),
      query: (path, _args, result) =>
        reply(
          result,
          answers({
            "chatgpt:connection": { signIn: "browser", connection: null },
          })[path],
        ),
      action: (path, args, result) => {
        if (path !== "chatgpt:start") return unused();
        started.push(args);
        return reply(result, { url: "https://auth.openai.com/start" });
      },
    };
    return Effect.gen(function* () {
      const device = yield* TestDevice.TestDevice;
      const play = yield* Play.make(SettingsScreen, {
        canGoBack: false,
        active: true,
      });
      yield* openServices(play);
      yield* play.expect(Locator.text("Use your ChatGPT plan")).toExist();
      yield* play.fire(Locator.testId("row-chatgpt-connect"), "press");
      expect(started).toEqual([]);
      device.answerAlert("Continue with ChatGPT");
      yield* TestHost.settle;
      expect(started).toEqual([{ allowProcessing: true, consent: false }]);
      expect(device.log()).toContainEqual({
        _tag: "OpenURL",
        url: "https://auth.openai.com/start",
      });
    }).pipe(Effect.provide(platform(service)), Effect.scoped);
  },
);

it.effect(
  "shows plan usage, refreshes models and lets ChatGPT answer quick questions",
  () => {
    const savedModels: Array<Args> = [];
    const refreshed: Array<Args> = [];
    let connection = {
      email: "plan@example.test",
      status: "connected",
      message: null,
      limit: { message: "Usage limit reached.", until: Date.now() + 60_000 },
      models: 0,
      connectedAt: 1,
    };
    const state = () => ({
      signIn: "browser" as const,
      connection,
    });
    const service = api(
      (path) =>
        answers({
          "userSettings:getModels": modelCatalogue([
            {
              id: "openai:gpt-6.3-astra",
              name: "GPT-6.3 Astra",
              provider: "openai",
            },
            {
              id: "chatgpt:gpt-6.3-astra",
              name: "GPT-6.3 Astra",
              provider: "chatgpt",
            },
          ]),
          "chatgpt:connection": state(),
        })[path],
      (path, args) => {
        if (path !== "chatgpt:refreshModels") return unused();
        refreshed.push(args);
        connection = { ...connection, models: 3 };
        return 3;
      },
      (path, args) => {
        if (path !== "userSettings:setModel") return unused();
        savedModels.push(args);
        return null;
      },
    );
    return Effect.gen(function* () {
      const play = yield* Play.make(SettingsScreen, {
        canGoBack: false,
        active: true,
      });
      yield* openServices(play);
      yield* play.expect(Locator.text("Connected")).toExist();
      yield* play.expect(Locator.text("plan@example.test")).toExist();
      yield* play
        .expect(Locator.text(/Usage limit reached\. Check your usage/))
        .toExist();
      yield* play.expect(Locator.text("Refresh models")).toExist();
      yield* play.fire(Locator.testId("row-chatgpt-refresh"), "press");
      yield* TestHost.settle;
      expect(refreshed).toEqual([{}]);
      yield* play
        .expect(Locator.text("Updated. 3 models available."))
        .toExist();

      yield* play.fire(Locator.testId("model-quick"), "select", {
        id: "chatgpt:gpt-6.3-astra",
      });
      yield* TestHost.settle;
      expect(savedModels).toEqual([
        { role: "quick", model: "chatgpt:gpt-6.3-astra" },
      ]);
    }).pipe(Effect.provide(platform(service)), Effect.scoped);
  },
);

it.effect("paused plans resume and failed revocation warns the reader", () => {
  const mutations: Array<string> = [];
  const actions: Array<string> = [];
  let connection: Record<string, unknown> | null = {
    email: "plan@example.test",
    status: "paused",
    message: "Your ChatGPT plan's usage limit for this app is reached.",
    limit: null,
    models: 2,
    connectedAt: 1,
  };
  const service = api(
    (path) =>
      answers({
        "chatgpt:connection": {
          signIn: "browser",
          connection,
        },
      })[path],
    (path) => {
      actions.push(path);
      if (path !== "chatgpt:disconnect") return unused();
      connection = null;
      return { revoked: false };
    },
    (path) => {
      mutations.push(path);
      if (path !== "chatgpt:resumeUsage") return unused();
      connection = { ...connection, status: "connected" };
      return null;
    },
  );
  return Effect.gen(function* () {
    const device = yield* TestDevice.TestDevice;
    const play = yield* Play.make(SettingsScreen, {
      canGoBack: false,
      active: true,
    });
    yield* openServices(play);
    yield* play.expect(Locator.text("Paused")).toExist();
    yield* play.fire(Locator.testId("row-chatgpt-resume"), "press");
    yield* TestHost.settle;
    expect(mutations).toEqual(["chatgpt:resumeUsage"]);
    yield* play.expect(Locator.text("Connected")).toExist();

    yield* play.fire(Locator.testId("row-chatgpt-disconnect"), "press");
    device.answerAlert("Disconnect");
    yield* TestHost.settle;
    expect(actions).toEqual(["chatgpt:disconnect"]);
    yield* play.expect(Locator.text(/ChatGPT didn’t confirm/)).toExist();
  }).pipe(Effect.provide(platform(service)), Effect.scoped);
});

it.effect("hides the plan when the server does not offer it", () => {
  const service = api((path) => answers()[path]);
  return Effect.gen(function* () {
    const play = yield* Play.make(SettingsScreen, {
      canGoBack: false,
      active: true,
    });
    yield* openServices(play);
    yield* play.expect(Locator.text("Use your ChatGPT plan")).toBeAbsent();
  }).pipe(Effect.provide(platform(service)), Effect.scoped);
});
