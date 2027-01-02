import { Native, NativeRouter } from "@effect/ui-native";
import { TestDevice } from "@effect/ui-native/testing";
import { expect, it } from "@effect/vitest";
import { Effect, Layer, Option, Schema, Stream, Struct } from "effect";
import { Locator, Play, TestHost } from "effect/ui/testing";
import { AccountApi } from "../src/account/AccountApi";
import { AccountSessionHost } from "../src/app/AccountSessionHost";
import { AppRoute } from "../src/app/Routes";
import { DiagnosticsPanel } from "../src/features/diagnostics/DiagnosticsPanel";
import { SettingsScreen } from "../src/features/settings/SettingsScreen";
import { Downloads, type DownloadShelf } from "../src/downloads/Downloads";
import { LocalAccountKey } from "../src/library/AccountKey";
import { DocumentUpload } from "../src/library/DocumentUpload";

const decodeStoredReport = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Struct({ launchID: Schema.String })),
);

const clipboardTexts: Array<string> = [];

const clipboard = {
  setString(text: string) {
    clipboardTexts.push(text);
  },
};

const deviceLayer = Layer.effect(
  Native.Device,
  Effect.map(Native.Device, (base): Native.Device =>
    Struct.assign(base, {
      module: (name: string): unknown =>
        name === "Clipboard" ? clipboard : base.module(name),
    }),
  ),
).pipe(Layer.provideMerge(TestDevice.layer("ios")));

it.effect("copies, shares and clears the diagnostics report", () => {
  clipboardTexts.length = 0;
  return Effect.gen(function* () {
    const device = yield* TestDevice.TestDevice;
    const play = yield* Play.make(DiagnosticsPanel, {});
    yield* TestHost.settle;
    yield* play.expect(Locator.text("Report")).toExist();
    yield* play.expect(Locator.text("Resident memory")).toExist();
    yield* play.expect(Locator.text("Recent Lifecycle Events")).toExist();
    yield* play.expect(Locator.text("Copy JSON report")).toExist();

    yield* play.fire(Locator.testId("row-copy-diagnostics"), "press");
    yield* TestHost.settle;
    expect(clipboardTexts).toHaveLength(1);
    const copied = decodeStoredReport(clipboardTexts[0] ?? "{}");
    expect(typeof copied.launchID).toBe("string");
    yield* play.expect(Locator.text("Copied JSON report")).toExist();

    yield* play.fire(Locator.testId("row-share-diagnostics"), "press");
    yield* Effect.yieldNow;
    const shared = device.log().find((entry) => entry._tag === "Share");
    expect(shared?._tag).toBe("Share");
    if (shared?._tag === "Share") {
      expect(decodeStoredReport(shared.message ?? "{}").launchID).toBe(
        copied.launchID,
      );
    }
    device.answerShare();
    yield* TestHost.settle;

    yield* play.fire(Locator.testId("row-clear-diagnostics"), "press");
    yield* TestHost.settle;
    yield* play.expect(Locator.text("Copy JSON report")).toExist();
    yield* play.expect(Locator.text("Recent Lifecycle Events")).toBeAbsent();
  }).pipe(
    Effect.provide(Layer.mergeAll(TestHost.layer(), deviceLayer)),
    Effect.scoped,
  );
});

const unused = () => Effect.die("Unexpected account call");

const sessionHost = Layer.succeed(AccountSessionHost, {
  currentBinding: Effect.succeedNone,
  changes: Stream.make(Option.none()),
  selectServer: unused,
  sessionFor: unused,
});

const reply = <A>(result: Schema.ConstraintDecoder<A>, value: unknown) =>
  Schema.decodeUnknownEffect(result)(value).pipe(Effect.orDie);

const emptyShelf: DownloadShelf = { _tag: "Ready", items: [] };

const settingsAnswers: Readonly<Record<string, unknown>> = {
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
  "apiTokens:list": [],
  "providerCredentials:list": [],
  "providerCredentials:capabilities": {},
  "chatgpt:connection": null,
};

it.effect(
  "opens support, report and diagnostics entries from Help and about",
  () => {
    clipboardTexts.length = 0;
    const api: typeof AccountApi.Service = {
      start: Effect.succeed("signed_in"),
      account: Effect.succeed("reader"),
      signOut: unused(),
      origin: Effect.succeed("https://server.example.test"),
      query: (path, _args, result) => reply(result, settingsAnswers[path]),
      mutation: unused,
      action: unused,
    };
    return Effect.gen(function* () {
      const device = yield* TestDevice.TestDevice;
      const play = yield* Play.make(SettingsScreen, {
        canGoBack: false,
        active: true,
      });
      yield* play.fire(Locator.testId("row-about"), "press");
      yield* play.expect(Locator.testId("row-support")).toExist();
      yield* play.expect(Locator.testId("row-copy-support")).toExist();
      yield* play.expect(Locator.testId("row-report-answer")).toExist();
      yield* play.expect(Locator.testId("row-diagnostics")).toExist();
      yield* play
        .expect(
          Locator.text("Choose what to share. No reading text is attached."),
        )
        .toExist();

      yield* play.fire(Locator.testId("row-copy-support"), "press");
      yield* TestHost.settle;
      expect(clipboardTexts).toEqual(["lyrid@bhekani.com"]);

      yield* play.fire(Locator.testId("row-report-answer"), "press");
      yield* TestHost.settle;
      expect(device.log()).toContainEqual({
        _tag: "OpenURL",
        url: "mailto:lyrid@bhekani.com?subject=Report%20a%20Lyrid%20answer",
      });

      yield* play.fire(Locator.testId("row-diagnostics"), "press");
      yield* TestHost.settle;
      yield* play.expect(Locator.text("Diagnostics")).toExist();
      yield* play.expect(Locator.text("Resident memory")).toExist();
      yield* play.expect(Locator.text("Copy JSON report")).toExist();
      yield* play.fire(Locator.testId("row-copy-diagnostics"), "press");
      yield* TestHost.settle;
      expect(clipboardTexts).toHaveLength(2);
      yield* play.fire(Locator.testId("row-clear-diagnostics"), "press");
      yield* TestHost.settle;
      yield* play.expect(Locator.text("Copy JSON report")).toExist();
    }).pipe(
      Effect.provide(
        Layer.mergeAll(
          TestHost.layer(),
          deviceLayer,
          sessionHost,
          Layer.mock(Downloads, {
            shelf: Effect.succeed(emptyShelf),
            owner: Effect.succeedSome(LocalAccountKey.make("reader")),
            forget: () => Effect.void,
            markDeleted: () => Effect.void,
          }),
          Layer.mock(DocumentUpload, {}),
          NativeRouter.layer({
            routes: AppRoute,
            prefixes: ["lyrid-effect://"],
          }),
          Layer.succeed(AccountApi, api),
        ),
      ),
      Effect.scoped,
    );
  },
);
