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
import { LocalAnswersPanel } from "../src/features/settings/LocalAnswersPanel";
import { LocalAccountKey } from "../src/library/AccountKey";
import { ReadingLibrary } from "../src/library/ReadingLibrary";
import { StoryId } from "../src/story/SwiftPrimitives";

const unused = () => Effect.die("Unexpected account call");

const reply = <A>(result: Schema.ConstraintDecoder<A>, value: unknown) =>
  Schema.decodeUnknownEffect(result)(value).pipe(Effect.orDie);

const sessionHost = Layer.succeed(AccountSessionHost, {
  currentBinding: Effect.succeedNone,
  changes: Stream.empty,
  selectServer: unused,
  sessionFor: unused,
});

const statusReply = (
  overrides: Readonly<Record<string, unknown>> = {},
): Readonly<Record<string, unknown>> => ({
  version: 1,
  kind: "status",
  state: "absent",
  percent: 0,
  canResume: false,
  problem: null,
  gemmaAvailable: false,
  appleAvailable: false,
  appleState: "Unavailable",
  appleNeedsSettings: false,
  available: false,
  ...overrides,
});

const deviceWith = (
  stored: Readonly<Record<string, unknown>>,
  modules: Readonly<Record<string, unknown>>,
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

const localModule = (
  answer: (request: Readonly<Record<string, unknown>>) => Promise<unknown>,
) => {
  const requests: Array<Readonly<Record<string, unknown>>> = [];
  return {
    requests,
    module: {
      localModelStatus: () =>
        Promise.resolve(
          statusReply({
            state: "ready",
            percent: 100,
            gemmaAvailable: true,
            available: true,
          }),
        ),
      startDownload: () => Promise.resolve(statusReply()),
      cancelDownload: () => Promise.resolve(statusReply()),
      testDownloaded: () => Promise.resolve(statusReply()),
      testBuiltIn: () =>
        Promise.resolve({ version: 1, kind: "builtIn", ok: true }),
      removeDownloaded: () => Promise.resolve(statusReply()),
      answer: (request: Readonly<Record<string, unknown>>) => {
        requests.push(request);
        return answer(request);
      },
    },
  };
};

const settingsApi = (
  query: (path: string) => unknown,
  mutation: (path: string) => unknown = unused,
): typeof AccountApi.Service => ({
  start: Effect.succeed("signed_in"),
  account: Effect.succeed("reader"),
  signOut: unused(),
  origin: Effect.succeed("https://server.example.test"),
  query: (path, _args, result) => reply(result, query(path)),
  mutation: (path, _args, result) => reply(result, mutation(path)),
  action: unused,
});

const button = (label: string) =>
  Locator.make(`button "${label}"`, (root) =>
    Locator.elements(root).filter(
      (node) =>
        node.props?.label === label || node.props?.accessibilityLabel === label,
    ),
  );

it.effect("downloads, pauses and checks the on-device answer model", () => {
  const calls: Array<unknown> = [];
  let status = statusReply({ canResume: true });
  const localModels = {
    localModelStatus: () => Promise.resolve(status),
    startDownload: (startOver: boolean) => {
      calls.push(["startDownload", startOver]);
      status = statusReply({ state: "downloading", percent: 12 });
      return Promise.resolve(status);
    },
    cancelDownload: () => {
      calls.push(["cancelDownload"]);
      status = statusReply({ canResume: true });
      return Promise.resolve(status);
    },
    testDownloaded: () => {
      calls.push(["testDownloaded"]);
      return Promise.resolve(statusReply({ state: "ready", available: true }));
    },
    testBuiltIn: () => {
      calls.push(["testBuiltIn"]);
      return Promise.resolve({ version: 1, kind: "builtIn", ok: true });
    },
    removeDownloaded: () => {
      calls.push(["removeDownloaded"]);
      return Promise.resolve(statusReply());
    },
    answer: () =>
      Promise.resolve({ version: 1, kind: "error", code: "unavailable" }),
  };
  const device = deviceWith({}, { LyridLocalModels: localModels });
  return Effect.gen(function* () {
    const play = yield* Play.make(LocalAnswersPanel, {});
    yield* TestHost.settle;
    yield* play.expect(Locator.text("Resume download")).toExist();

    yield* play.fire(Locator.testId("row-download-local-model"), "press");
    yield* TestHost.settle;
    expect(calls).toContainEqual(["startDownload", false]);
    yield* play.expect(Locator.text("Downloading 12%")).toExist();

    yield* play.fire(Locator.testId("row-pause-local-model"), "press");
    yield* TestHost.settle;
    expect(calls).toContainEqual(["cancelDownload"]);
    yield* play.expect(Locator.text("Resume download")).toExist();
  }).pipe(
    Effect.provide(Layer.mergeAll(TestHost.layer(), device)),
    Effect.scoped,
  );
});

it.effect("checks built-in answers and removes a ready download", () => {
  const calls: Array<string> = [];
  let status = statusReply({
    state: "ready",
    percent: 100,
    gemmaAvailable: true,
    available: true,
    appleAvailable: true,
    appleState: "Available",
  });
  const localModels = {
    localModelStatus: () => Promise.resolve(status),
    startDownload: () => Promise.resolve(status),
    cancelDownload: () => Promise.resolve(status),
    testDownloaded: () => {
      calls.push("testDownloaded");
      return Promise.resolve(status);
    },
    testBuiltIn: () => {
      calls.push("testBuiltIn");
      return Promise.resolve({ version: 1, kind: "builtIn", ok: true });
    },
    removeDownloaded: () => {
      calls.push("removeDownloaded");
      status = statusReply();
      return Promise.resolve(status);
    },
    answer: () =>
      Promise.resolve({ version: 1, kind: "error", code: "unavailable" }),
  };
  const device = deviceWith({}, { LyridLocalModels: localModels });
  return Effect.gen(function* () {
    const testDevice = yield* TestDevice.TestDevice;
    const play = yield* Play.make(LocalAnswersPanel, {});
    yield* TestHost.settle;
    yield* play.fire(Locator.testId("row-check-built-in"), "press");
    yield* TestHost.settle;
    expect(calls).toEqual(["testBuiltIn"]);
    yield* play.expect(Locator.text("Ready for offline reading")).toExist();

    yield* play.fire(Locator.testId("row-test-local-model"), "press");
    yield* TestHost.settle;
    expect(calls).toEqual(["testBuiltIn", "testDownloaded"]);

    yield* play.fire(Locator.testId("row-remove-local-model"), "press");
    testDevice.answerAlert("Remove 2.59 GB download");
    yield* TestHost.settle;
    expect(calls).toEqual([
      "testBuiltIn",
      "testDownloaded",
      "removeDownloaded",
    ]);
    yield* play.expect(Locator.text("Download for offline reading")).toExist();
  }).pipe(
    Effect.provide(Layer.mergeAll(TestHost.layer(), device)),
    Effect.scoped,
  );
});

it.effect("answers a device-only article question and summary locally", () => {
  let answers = 0;
  const local = localModule(() => {
    answers += 1;
    return Promise.resolve({
      version: 1,
      kind: "answer",
      text: answers === 1 ? "Local answer." : "Local summary.",
      source: "Gemma 4 · On this device",
    });
  });
  const stored = { answersOnDeviceOnly: true };
  const api = settingsApi(
    (path) => {
      if (path === "articles:getById") {
        return {
          _id: "a",
          title: "Title",
          content: "Stars burn brightly.\n\nThey are far away.",
        };
      }
      if (path === "companionThreads:listByArticle") return [];
      if (path === "summaries:getByArticle") return null;
      return null;
    },
    () => {
      throw new Error("Device-only answers must not save to the account");
    },
  );
  const device = deviceWith(stored, { LyridLocalModels: local.module });
  return Effect.gen(function* () {
    const play = yield* Play.make(ArticleAskScreen, {
      articleId: "a",
      canGoBack: false,
    });
    yield* TestHost.settle;
    yield* play.expect(Locator.testId("article-ask-input")).toExist();
    yield* play.fire(Locator.testId("article-ask-input"), "input", {
      value: "Why do stars shine?",
    });
    yield* play.fire(button("Ask"), "press");
    yield* TestHost.settle;
    expect(local.requests).toHaveLength(1);
    expect(local.requests[0]?.input).toContain("Stars burn brightly.");
    expect(local.requests[0]?.input).toContain("Why do stars shine?");
    expect(play.root.model()?.threads[0]?.turns[0]?.content).toBe(
      "Local answer.",
    );

    yield* play.fire(button("Summarise"), "press");
    yield* TestHost.settle;
    expect(local.requests).toHaveLength(2);
    expect(play.root.model()?.summaryGist).toBe("Local summary.");
  }).pipe(
    Effect.provide(
      Layer.mergeAll(
        TestHost.layer(),
        device,
        sessionHost,
        NativeRouter.layer({ routes: AppRoute, prefixes: ["lyrid-effect://"] }),
        Layer.succeed(AccountApi, api),
      ),
    ),
    Effect.scoped,
  );
});

it.effect("answers a device-only library question from local downloads", () => {
  const local = localModule(() =>
    Promise.resolve({
      version: 1,
      kind: "answer",
      text: "Pluto is a dwarf planet.",
      source: "Apple Intelligence · On this device",
    }),
  );
  const api = settingsApi((path) =>
    path === "companionThreads:listKeptPreviews"
      ? { page: [], isDone: true, continueCursor: "" }
      : null,
  );
  const device = deviceWith(
    { answersOnDeviceOnly: true },
    { LyridLocalModels: local.module },
  );
  const downloads = Layer.mock(Downloads, {
    owner: Effect.succeedSome(LocalAccountKey.make("reader")),
  });
  const library = Layer.mock(ReadingLibrary, {
    accountCopies: () =>
      Effect.succeed([
        {
          id: StoryId.make("9B1DEB4D-3B7D-4BAD-9BDD-2B0D7B3DCB6D"),
          remoteID: "article-one",
          title: "Pluto Notes",
          paragraphs: ["Pluto is a small world beyond Neptune."],
          looks: {},
          notes: {},
          noteKeys: {},
        },
      ]),
  });
  return Effect.gen(function* () {
    const play = yield* Play.make(AskScreen, { canGoBack: false });
    yield* TestHost.settle;
    yield* play.fire(Locator.testId("ask-library-input"), "input", {
      value: "Tell me about Pluto",
    });
    yield* play.fire(button("Ask"), "press");
    yield* TestHost.settle;
    expect(local.requests).toHaveLength(1);
    expect(local.requests[0]?.input).toContain("Pluto is a small world");
    expect(play.root.model()?.exchanges[0]?.answer).toBe(
      "Pluto is a dwarf planet.",
    );
    expect(play.root.model()?.exchanges[0]?.articles[0]?.articleId).toBe(
      "article-one",
    );
  }).pipe(
    Effect.provide(
      Layer.mergeAll(
        TestHost.layer(),
        device,
        sessionHost,
        downloads,
        library,
        NativeRouter.layer({ routes: AppRoute, prefixes: ["lyrid-effect://"] }),
        Layer.succeed(AccountApi, api),
      ),
    ),
    Effect.scoped,
  );
});
