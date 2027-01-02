import { Native } from "@effect/ui-native";
import { NativeRouter } from "@effect/ui-native";
import { TestDevice } from "@effect/ui-native/testing";
import { expect, it } from "@effect/vitest";
import { Effect, Layer, Option, Schema, Stream, Struct } from "effect";
import { TestClock } from "effect/testing";
import { Play, TestHost } from "effect/ui/testing";
import { AccountApi, AccountApiError } from "../src/account/AccountApi";
import { AccountSessionHost } from "../src/app/AccountSessionHost";
import { AppRoute } from "../src/app/Routes";
import { Downloads } from "../src/downloads/Downloads";
import { ArticleScreen } from "../src/features/article/ArticleScreen";
import { Message } from "../src/features/article/ArticleMessage";

type Args = Readonly<Record<string, unknown>>;

const answers: Readonly<Record<string, unknown>> = {
  "readerBootstrap:get": {
    article: {
      title: "The measured bridge",
      url: "https://www.example.test/bridge",
      content: "The first paragraph.\n\nThe second paragraph.",
    },
    feed: null,
    isBook: false,
    unitIndex: null,
    unitTitle: null,
  },
  "lovedArticles:isLoved": false,
  "savedArticles:isSaved": false,
  "highlights:listByArticle": [],
  "userNotes:listByArticle": [],
  "companionThreads:listByArticle": [],
  "annotations:listByArticle": [],
  "readingActivity:furthestPlace": null,
  "reflections:getByArticle": null,
  "impressions:getByArticle": null,
};

const reply = <A>(result: Schema.ConstraintDecoder<A>, value: unknown) =>
  Schema.decodeUnknownEffect(result)(value).pipe(Effect.orDie);

const unused = () => Effect.die("Unexpected account call");

const settingsDevice = (stored: Record<string, unknown>) => {
  const settings = {
    getConstants: () => ({ settings: stored }),
    setValues: (values: Record<string, unknown>) =>
      Object.assign(stored, values),
  };
  return Layer.effect(
    Native.Device,
    Effect.map(Native.Device, (base): Native.Device =>
      Struct.assign(base, {
        module: (name: string): unknown =>
          name === "SettingsManager" ? settings : base.module(name),
      }),
    ),
  ).pipe(Layer.provideMerge(TestDevice.layer("ios")));
};

const platform = (
  api: typeof AccountApi.Service,
  device: Layer.Layer<TestDevice.TestDevice | Native.Host>,
) =>
  Layer.mergeAll(
    TestHost.layer(),
    device,
    NativeRouter.layer({ routes: AppRoute, prefixes: ["lyrid-effect://"] }),
    Layer.succeed(AccountApi, api),
    Layer.succeed(AccountSessionHost, {
      currentBinding: Effect.succeedNone,
      changes: Stream.make(Option.none()),
      selectServer: unused,
      sessionFor: unused,
    }),
    Layer.mock(Downloads, {
      read: () => Effect.succeed({ _tag: "None" as const }),
      drafts: () => Effect.succeed({}),
    }),
  );

const measuredApi = (options: { readonly book?: boolean } = {}) => {
  let online = true;
  let account = "reader";
  const sent: Array<{ readonly path: string; readonly args: Args }> = [];
  const api: typeof AccountApi.Service = {
    start: Effect.succeed("signed_in"),
    account: Effect.sync(() => account),
    signOut: Effect.void,
    origin: Effect.succeed("https://server.example.test"),
    query: (path, _args, result) => {
      if (path === "readerBootstrap:get" && options.book === true) {
        return reply(result, {
          article: { title: "Chapter", content: "One paragraph." },
          feed: null,
          isBook: true,
          unitIndex: 0,
          unitTitle: "One",
        });
      }
      if (path === "books:get" || path === "readerBootstrap:progress") {
        return reply(result, null);
      }
      return reply(result, answers[path]);
    },
    mutation: (path, args, result) => {
      if (!online) {
        return Effect.fail(
          new AccountApiError({ reason: "offline", message: "No signal" }),
        );
      }
      sent.push({ path, args });
      if (path === "readingPages:prepareSource") {
        return reply(result, {
          sourceId: "page",
          coverage: "0",
          paragraphWords: args.paragraphWords,
          timeZone: "UTC",
          goalWords: 300,
          pendingGoalDay: null,
          pendingGoalWords: null,
        });
      }
      return reply(result, null);
    },
    action: unused,
  };
  return {
    api,
    sent,
    offline: () => {
      online = false;
    },
    online: () => {
      online = true;
    },
    setAccount: (next: string) => {
      account = next;
    },
  };
};

const open = (articleId = "article") =>
  Play.make(ArticleScreen, {
    articleId,
    canGoBack: true,
    active: true,
  });

const enabled = () =>
  settingsDevice({ lyridMeasuringSince: JSON.stringify({ reader: 1 }) });

it.effect(
  "measures reading time and page credit for a reader who opted in",
  () => {
    const fake = measuredApi();
    return Effect.gen(function* () {
      const play = yield* open();
      yield* TestHost.settle;
      const prepared = fake.sent.find(
        (call) => call.path === "readingPages:prepareSource",
      );
      expect(prepared?.args).toMatchObject({
        articleId: "article",
        paragraphWords: [3, 3],
      });
      expect(typeof prepared?.args.sourceKey).toBe("string");
      expect(typeof prepared?.args.timeZone).toBe("string");

      play.root.send(
        Message.Scrolled({ first: 1, last: 2, atEnd: false, scrolling: true }),
      );
      play.root.send(
        Message.Scrolled({ first: 1, last: 2, atEnd: false, scrolling: false }),
      );
      yield* TestHost.settle;
      yield* TestClock.adjust("30 seconds");
      yield* TestHost.settle;
      const checkpoints = fake.sent.filter(
        (call) => call.path === "readingActivity:checkpoint",
      );
      expect(checkpoints.length).toBeGreaterThan(0);
      const args = checkpoints.at(-1)?.args;
      expect(args).toMatchObject({
        articleId: "article",
        activeTimeMs: 30_000,
        visibleTimeMs: 30_000,
        timeSpentMs: 30_000,
        maxScrollPercent: 99,
        paragraphIndex: 0,
        finished: false,
        pageCredit: {
          sourceId: "page",
          coverage: "3",
          visualTimeMs: 30_000,
          timeZone: "UTC",
          goalWords: 300,
        },
      });
      expect(args?.visitId).toEqual(expect.any(String));
      expect(args?.day).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(
        typeof args?.updatedAt === "number" && args.updatedAt,
      ).toBeGreaterThanOrEqual(
        (typeof args?.startedAt === "number" ? args.startedAt : 0) + 30_000,
      );
      expect(play.root.model()?.article?.title).toBe("The measured bridge");
    }).pipe(Effect.provide(platform(fake.api, enabled())), Effect.scoped);
  },
);

it.effect(
  "queues an offline checkpoint for its own account and flushes when it returns",
  () => {
    const fake = measuredApi();
    return Effect.gen(function* () {
      yield* open();
      yield* TestHost.settle;
      fake.sent.length = 0;
      fake.offline();
      yield* TestClock.adjust("30 seconds");
      yield* TestHost.settle;
      expect(
        fake.sent.filter((call) => call.path === "readingActivity:checkpoint"),
      ).toHaveLength(0);

      fake.online();
      fake.setAccount("other");
      yield* TestClock.adjust("1 second");
      yield* TestHost.settle;
      expect(
        fake.sent.filter((call) => call.path === "readingActivity:checkpoint"),
      ).toHaveLength(0);

      fake.setAccount("reader");
      yield* TestClock.adjust("1 second");
      yield* TestHost.settle;
      const checkpoints = fake.sent.filter(
        (call) => call.path === "readingActivity:checkpoint",
      );
      expect(checkpoints).toHaveLength(1);
      expect(checkpoints[0]?.args).toMatchObject({
        articleId: "article",
        activeTimeMs: 30_000,
        visibleTimeMs: 30_000,
        pageCredit: {
          sourceId: "page",
          coverage: "1",
          visualTimeMs: 30_000,
          timeZone: "UTC",
          goalWords: 300,
        },
      });
    }).pipe(Effect.provide(platform(fake.api, enabled())), Effect.scoped);
  },
);

it.effect("leaves reading unmeasured unless the reader opted in", () => {
  const fake = measuredApi();
  return Effect.gen(function* () {
    yield* open();
    yield* TestHost.settle;
    yield* TestClock.adjust("30 seconds");
    yield* TestHost.settle;
    expect(fake.sent).toEqual([]);
  }).pipe(
    Effect.provide(platform(fake.api, TestDevice.layer("ios"))),
    Effect.scoped,
  );
});

it.effect("does not measure a book unit", () => {
  const fake = measuredApi({ book: true });
  return Effect.gen(function* () {
    yield* open("book");
    yield* TestHost.settle;
    yield* TestClock.adjust("30 seconds");
    yield* TestHost.settle;
    expect(fake.sent).toEqual([]);
  }).pipe(Effect.provide(platform(fake.api, enabled())), Effect.scoped);
});
