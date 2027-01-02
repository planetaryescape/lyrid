import { Native, NativeRouter } from "@effect/ui-native";
import { TestDevice } from "@effect/ui-native/testing";
import { expect, it } from "@effect/vitest";
import { Effect, Layer, Option, Schema, Stream, Struct } from "effect";
import { Locator, Play, TestHost } from "effect/ui/testing";
import { AccountApi } from "../src/account/AccountApi";
import { AccountSessionHost } from "../src/app/AccountSessionHost";
import { AppRoute } from "../src/app/Routes";
import { Downloads } from "../src/downloads/Downloads";
import { SettingsScreen } from "../src/features/settings/SettingsScreen";
import { SourcesScreen } from "../src/features/settings/SourcesScreen";
import { nextOpmlBatch, parseOpml } from "../src/features/settings/sourcesOpml";
import { curateVoices } from "../src/features/settings/voiceCuration";
import { LocalAccountKey } from "../src/library/AccountKey";
import { DocumentUpload } from "../src/library/DocumentUpload";

const unused = () => Effect.die("Unexpected account call");

const sessionHost = Layer.succeed(AccountSessionHost, {
  currentBinding: Effect.succeedNone,
  changes: Stream.make(Option.none()),
  selectServer: unused,
  sessionFor: unused,
});

const platform = (
  api: typeof AccountApi.Service,
  device: Layer.Layer<TestDevice.TestDevice | Native.Host> = TestDevice.layer(
    "ios",
  ),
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

const reply = <A>(result: Schema.ConstraintDecoder<A>, value: unknown) =>
  Schema.decodeUnknownEffect(result)(value).pipe(Effect.orDie);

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

const countReadingSwitch = Locator.make("count reading switch", (root) =>
  Locator.elements(root).filter(
    (node) => node.props?.accessibilityLabel === "Count reading time and pages",
  ),
);

it("reads OPML feeds and rejects broken input", () => {
  const parsed = parseOpml(
    `<?xml version="1.0"?><opml version="2.0"><body><outline text="Folder"><outline type="rss" text="First &amp; Best" xmlUrl="https://one.example/feed?a=1&amp;b=2"/><outline title="Second" text="ignored" xmlUrl="https://two.example/rss"/></outline></body></opml>`,
  );
  expect(parsed).toEqual({
    ok: true,
    entries: [
      { url: "https://one.example/feed?a=1&b=2", title: "First & Best" },
      { url: "https://two.example/rss", title: "Second" },
    ],
  });
  expect(parseOpml("not xml")).toEqual({
    ok: false,
    message: "Choose a valid OPML or XML file.",
  });
  expect(
    parseOpml("<opml><body><outline text='no url'/></body></opml>"),
  ).toEqual({ ok: false, message: "This file contains no feed URLs." });
  expect(
    parseOpml(
      "<opml><body><outline xmlUrl='https://x.example/feed'></body></opml>",
    ),
  ).toEqual({ ok: false, message: "Choose a valid OPML or XML file." });
  expect(
    parseOpml(
      `<opml>${"<outline xmlUrl='https://x.example/feed'/>".repeat(2001)}</opml>`,
    ),
  ).toEqual({ ok: false, message: "Import up to 2,000 feeds at a time." });
  expect(parseOpml(`<opml/>${" ".repeat(2 * 1024 * 1024)}`)).toEqual({
    ok: false,
    message: "Choose an OPML file no larger than 2 MiB.",
  });
});

it("splits OPML imports into batches and marks oversized entries", () => {
  const entries = Array.from({ length: 12 }, (_, index) => ({
    url: `https://${index}.example/feed`,
    title: `Feed ${index}`,
  }));
  const first = nextOpmlBatch(entries, 0);
  expect(first.kind === "batch" ? first.entries : []).toEqual(
    entries.slice(0, 10),
  );
  const second = nextOpmlBatch(entries, 10);
  expect(second.kind === "batch" ? second.entries : []).toEqual(
    entries.slice(10),
  );
  const big = [
    { url: `https://big.example/${"a".repeat(40000)}`, title: "Big" },
  ];
  expect(nextOpmlBatch(big, 0)).toEqual({
    kind: "oversized",
    entry: big[0],
  });
});

it("deduplicates and filters installed device voices", () => {
  const voices = [
    { id: "a", name: "Samantha", detail: "English, Premium" },
    { id: "a", name: "Samantha", detail: "English, Premium" },
    { id: "b", name: "Thomas", detail: "French" },
  ];
  expect(curateVoices(voices, "english")).toEqual([voices[0]]);
  expect(curateVoices(voices, " ")).toHaveLength(2);
});

it.effect("saves the reading-time opt-in for the signed-in reader", () => {
  const stored: Record<string, unknown> = {
    lyridMeasuringSince: JSON.stringify({ reader: 123 }),
  };
  const settings = {
    getConstants: () => ({ settings: stored }),
    setValues: (values: Record<string, unknown>) =>
      Object.assign(stored, values),
  };
  const device = Layer.effect(
    Native.Device,
    Effect.map(Native.Device, (base): Native.Device =>
      Struct.assign(base, {
        module: (name: string): unknown =>
          name === "SettingsManager" ? settings : base.module(name),
      }),
    ),
  ).pipe(Layer.provideMerge(TestDevice.layer("ios")));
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
    const play = yield* Play.make(SettingsScreen, {
      canGoBack: false,
      active: true,
    });
    yield* play.fire(Locator.testId("row-reading"), "press");
    expect(play.root.get(countReadingSwitch).props?.disabled).toBe(false);
    expect(play.root.get(countReadingSwitch).props?.value).toBe(true);
    yield* play.fire(countReadingSwitch, "change", { checked: false });
    yield* TestHost.settle;
    expect(JSON.parse(String(stored.lyridMeasuringSince))).toEqual({});
    yield* play.fire(countReadingSwitch, "change", { checked: true });
    yield* TestHost.settle;
    const saved = yield* Schema.decodeUnknownEffect(
      Schema.fromJsonString(Schema.Record(Schema.String, Schema.Finite)),
    )(stored.lyridMeasuringSince).pipe(Effect.orDie);
    expect(typeof saved.reader).toBe("number");
  }).pipe(Effect.provide(platform(api, device)), Effect.scoped);
});

it.effect("opens the reading-list page and imports pasted OPML", () => {
  const feeds: Array<Record<string, unknown>> = [];
  const batches: Array<
    ReadonlyArray<{ readonly url: string; readonly title: string }>
  > = [];
  const answers = (): Readonly<Record<string, unknown>> => ({
    "feeds:list": feeds,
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
  });
  const api: typeof AccountApi.Service = {
    start: Effect.succeed("signed_in"),
    account: Effect.succeed("reader"),
    signOut: unused(),
    origin: Effect.succeed("https://lyrid.example.test"),
    query: (path, _args, result) => reply(result, answers()[path]),
    mutation: (path, args, result) => {
      if (path !== "feeds:addBatch") return reply(result, null);
      const input = Schema.decodeUnknownSync(
        Schema.Struct({
          entries: Schema.Array(
            Schema.Struct({ url: Schema.String, title: Schema.String }),
          ),
        }),
      )(args);
      batches.push(input.entries);
      const outcomes = input.entries.map((entry) => ({
        status: "created",
        url: entry.url,
      }));
      for (const entry of input.entries) {
        feeds.push({
          _id: `feed-${feeds.length}`,
          title: entry.title,
          url: entry.url,
          isActive: true,
        });
      }
      return reply(result, outcomes);
    },
    action: unused,
  };
  return Effect.gen(function* () {
    const testDevice = yield* TestDevice.TestDevice;
    const play = yield* Play.make(SourcesScreen, {
      canGoBack: false,
      active: true,
    });
    yield* play.expect(Locator.text("No subscriptions yet.")).toExist();
    yield* play.fire(Locator.testId("row-import-reading-list"), "press");
    yield* TestHost.settle;
    expect(testDevice.log()).toContainEqual({
      _tag: "OpenURL",
      url: "https://lyrid.example.test/feeds?section=reading-lists",
    });
    yield* play.fire(Locator.testId("row-import-opml"), "press");
    yield* play.fire(Locator.tag("input"), "input", {
      value: `<opml><body><outline text="First" xmlUrl="https://one.example/feed"/><outline title="Second" xmlUrl="https://two.example/rss"/></body></opml>`,
    });
    yield* play.fire(Locator.testId("row-import-opml-confirm"), "press");
    yield* TestHost.settle;
    expect(batches).toEqual([
      [
        { url: "https://one.example/feed", title: "First" },
        { url: "https://two.example/rss", title: "Second" },
      ],
    ]);
    yield* play
      .expect(Locator.text("2 added · 0 already subscribed · 0 invalid"))
      .toExist();
    yield* play.expect(Locator.text("First")).toExist();
    yield* play.fire(Locator.testId("row-import-details"), "press");
    yield* TestHost.settle;
    yield* play.expect(Locator.text("https://one.example/feed")).toExist();
  }).pipe(Effect.provide(platform(api)), Effect.scoped);
});
