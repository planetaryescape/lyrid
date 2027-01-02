import { NativeRouter } from "@effect/ui-native";
import { TestDevice } from "@effect/ui-native/testing";
import { expect, it } from "@effect/vitest";
import { Effect, Layer, Option, Schema, Stream } from "effect";
import { Locator, Play, TestHost } from "effect/ui/testing";
import { AccountApi, AccountApiError } from "../src/account/AccountApi";
import { AccountSessionHost } from "../src/app/AccountSessionHost";
import { Downloads } from "../src/downloads/Downloads";
import { AppRoute } from "../src/app/Routes";
import { ArticleMarginScreen } from "../src/features/article/ArticleMarginScreen";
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

const input = Locator.tag("input");

const saveReply = Locator.make("Save", (root) =>
  Locator.elements(root).filter(
    (node) => node.props?.accessibilityLabel === "Save",
  ),
);

it.effect(
  "never shows or signs out an account that is no longer active",
  () => {
    let reader = "first";
    let signOuts = 0;
    const answers = (): Readonly<Record<string, unknown>> => ({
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
    const api: typeof AccountApi.Service = {
      start: Effect.succeed("signed_in"),
      account: Effect.sync(() => reader),
      signOut: Effect.sync(() => {
        signOuts += 1;
      }),
      origin: Effect.succeed("https://server.example.test"),
      query: (path, _args, result) => reply(result, answers()[path]),
      mutation: unused,
      action: unused,
    };

    return Effect.gen(function* () {
      const play = yield* Play.make(SettingsScreen, {
        canGoBack: false,
        active: true,
      });
      yield* play.expect(Locator.text(/first@example\.test/)).toExist();
      yield* play.fire(Locator.testId("row-account"), "press");
      yield* play.fire(Locator.testId("row-sign-out"), "press");

      reader = "second";
      const device = yield* TestDevice.TestDevice;
      device.answerAlert("Sign out");
      yield* TestHost.settle;
      expect(signOuts).toBe(0);
      yield* play.expect(Locator.text(/first@example\.test/)).toBeAbsent();
      yield* play.expect(Locator.text(/second@example\.test/)).toExist();

      play.root.setProps({ canGoBack: false, active: false });
      reader = "third";
      play.root.setProps({ canGoBack: false, active: true });
      yield* play.expect(Locator.text(/third@example\.test/)).toExist();
    }).pipe(Effect.provide(platform(api)), Effect.scoped);
  },
);

it.effect("keeps each reply draft and its key until that reply saves", () => {
  const created: Array<Args> = [];
  const annotation = (id: string, offset: number, unitIndex: number) => ({
    _id: id,
    type: "context",
    anchorText: `passage ${id}`,
    anchorStartOffset: offset,
    content: `margin ${id}`,
    unitIndex,
  });
  const answers: Readonly<Record<string, unknown>> = {
    "annotations:listByArticle": [
      annotation("one", 1, 2),
      annotation("two", 2, 3),
    ],
    "highlights:listByArticle": [],
    "userNotes:listByArticle": [],
    "readerBootstrap:get": { unitIndex: 2 },
  };
  const api: typeof AccountApi.Service = {
    start: Effect.succeed("signed_in"),
    account: Effect.succeed("reader"),
    signOut: unused(),
    origin: unused(),
    query: (path, _args, result) => reply(result, answers[path] ?? []),
    mutation: (path, args, result) => {
      if (path !== "userNotes:create") return reply(result, null);
      created.push(args);
      return created.length === 1
        ? Effect.fail(
            new AccountApiError({ reason: "offline", message: "No network" }),
          )
        : reply(result, "note");
    },
    action: unused,
  };

  return Effect.gen(function* () {
    const play = yield* Play.make(ArticleMarginScreen, {
      articleId: "article",
      canGoBack: false,
      active: true,
    });
    const draft = () => play.root.get(input).props?.value;

    yield* play.fire(Locator.text("margin one"), "press");
    yield* play.fire(input, "input", { value: "first draft" });
    yield* play.fire(Locator.text("margin two"), "press");
    expect(draft()).toBe("");
    yield* play.fire(input, "input", { value: "second draft" });

    yield* play.fire(saveReply, "press");
    expect(draft()).toBe("second draft");
    yield* play.fire(saveReply, "press");
    expect(draft()).toBe("");
    expect(created).toHaveLength(2);
    expect(created[0]?.clientKey).toBe(created[1]?.clientKey);
    expect(created[1]?.unitIndex).toBe(3);

    play.root.setProps({
      articleId: "article",
      canGoBack: false,
      active: false,
    });
    play.root.setProps({
      articleId: "article",
      canGoBack: false,
      active: true,
    });
    yield* play.fire(Locator.text("margin one"), "press");
    expect(draft()).toBe("first draft");
  }).pipe(Effect.provide(platform(api)), Effect.scoped);
});

it.effect(
  "deletes a reader’s account only after the typed confirmation",
  () => {
    const sent: Array<Args> = [];
    let signOuts = 0;
    const answers: Readonly<Record<string, unknown>> = {
      "auth:currentReader": {
        isOwner: false,
        email: "reader@example.test",
        name: "reader",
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
      "providerCredentials:list": [],
      "providerCredentials:capabilities": {},
      "chatgpt:connection": null,
    };
    const api: typeof AccountApi.Service = {
      start: Effect.succeed("signed_in"),
      account: Effect.succeed("reader"),
      signOut: Effect.sync(() => {
        signOuts += 1;
      }),
      origin: Effect.succeed("https://server.example.test"),
      query: (path, _args, result) => reply(result, answers[path]),
      mutation: (path, args, result) => {
        sent.push({ path, ...args });
        return reply(result, "library");
      },
      action: unused,
    };

    return Effect.gen(function* () {
      const play = yield* Play.make(SettingsScreen, {
        canGoBack: false,
        active: true,
      });
      yield* play.fire(Locator.testId("row-account"), "press");
      yield* play.fire(Locator.testId("row-delete-account"), "press");
      yield* play.fire(input, "input", { value: "delete" });
      expect(
        play.root.get(Locator.testId("row-delete-confirm")).props
          ?.accessibilityState,
      ).toEqual({ disabled: true });

      yield* play.fire(input, "input", { value: "DELETE" });
      yield* play.fire(Locator.testId("row-delete-confirm"), "press");
      yield* play.expect(Locator.text(/being deleted/)).toExist();
      expect(sent).toEqual([
        { path: "account:deleteMine", confirmation: "DELETE" },
      ]);
      expect(signOuts).toBe(1);
    }).pipe(Effect.provide(platform(api)), Effect.scoped);
  },
);
