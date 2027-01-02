import { NativeRouter } from "@effect/ui-native";
import { TestDevice } from "@effect/ui-native/testing";
import { expect, it } from "@effect/vitest";
import { Effect, Layer, Option, Schema, Stream } from "effect";
import { Locator, Play, TestHost } from "effect/ui/testing";
import { AccountApi } from "../src/account/AccountApi";
import { AccountSessionHost } from "../src/app/AccountSessionHost";
import { AppRoute } from "../src/app/Routes";
import { Downloads } from "../src/downloads/Downloads";
import { ArticleScreen } from "../src/features/article/ArticleScreen";

const unused = () => Effect.die("Unexpected account call");

const answers: Readonly<Record<string, unknown>> = {
  "readerBootstrap:get": {
    article: {
      title: "The unmarked bridge",
      url: "https://www.example.test/bridge",
      content: "The first paragraph.\n\nThe second paragraph.",
    },
    feed: null,
    isBook: false,
    unitIndex: null,
    unitTitle: null,
  },
  "lovedArticles:isLoved": false,
  "savedArticles:isSaved": true,
  "highlights:listByArticle": [],
  "userNotes:listByArticle": [
    {
      _id: "note",
      selectedText: "The second paragraph.",
      contentPlain: "Correct the paper",
    },
  ],
  "annotations:listByArticle": [
    {
      _id: "remark",
      type: "question",
      anchorText: "The first paragraph.",
      content: "What shifted?",
    },
  ],
  "readingActivity:furthestPlace": null,
};

const saved: Array<string> = [];

const api: typeof AccountApi.Service = {
  start: Effect.succeed("signed_in"),
  account: Effect.succeed("reader"),
  signOut: Effect.void,
  origin: Effect.succeed("https://server.example.test"),
  query: (path, _args, result) =>
    Schema.decodeUnknownEffect(result)(answers[path]).pipe(Effect.orDie),
  mutation: (path, _args, result) =>
    Effect.sync(() => saved.push(path)).pipe(
      Effect.andThen(Schema.decodeUnknownEffect(result)(null)),
      Effect.orDie,
    ),
  action: unused,
};

const platform = Layer.mergeAll(
  TestHost.layer(),
  TestDevice.layer("ios"),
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

const press = {
  locationX: 0,
  locationY: 0,
  pageX: 0,
  pageY: 0,
  timestamp: 0,
};

it.effect("shows the reader with its map, margin, style and menu", () =>
  Effect.gen(function* () {
    const play = yield* Play.make(ArticleScreen, {
      articleId: "article",
      canGoBack: true,
      active: true,
    });
    yield* TestHost.settle;
    yield* play.expect(Locator.testId("article-place")).toExist();
    yield* play.expect(Locator.testId("beside-note")).toExist();
    yield* play.expect(Locator.testId("beside-remark")).toExist();

    yield* play.fire(Locator.testId("article-place"), "press", press);
    yield* play.expect(Locator.testId("map-row-1")).toExist();
    yield* play.fire(Locator.testId("map-row-1"), "press", press);
    expect(play.root.model()?.line).toBe(1);

    yield* play.fire(Locator.testId("beside-note"), "press", press);
    yield* play.expect(Locator.testId("passage-highlight")).toExist();
    expect(play.root.model()?.open).toBe(1);

    yield* play.fire(Locator.testId("bar-trailing"), "activate", {
      id: "style",
    });
    yield* play.expect(Locator.testId("reading-appearance-panel")).toExist();

    yield* play.fire(Locator.testId("bar-trailing"), "select", { id: "save" });
    yield* TestHost.settle;
    expect(saved).toContain("savedArticles:unsave");
    expect(play.root.model()?.article?.saved).toBe(false);
  }).pipe(Effect.provide(platform), Effect.scoped),
);
