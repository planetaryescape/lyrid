import { NativeRouter } from "@effect/ui-native";
import { TestDevice } from "@effect/ui-native/testing";
import { expect, it } from "@effect/vitest";
import { Effect, Layer, Option, Schema, Stream } from "effect";
import { Locator, Play, TestHost } from "effect/ui/testing";
import { TestClock } from "effect/testing";
import { AccountApi, AccountApiError } from "../src/account/AccountApi";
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
  "companionThreads:listByArticle": [],
  "annotations:listByArticle": [
    {
      _id: "remark",
      type: "question",
      anchorText: "The first paragraph.",
      content: "What shifted?",
    },
  ],
  "readingActivity:furthestPlace": null,
  "reflections:getByArticle": {
    _id: "reflection",
    strongestPoint: "The survey is honest.",
    weakestAssumption: "Paper is wrong.",
    credibleCounterview: "The path moved.",
    questionForYou: "Who corrects the map?",
  },
  "impressions:getByArticle": null,
  "articles:deletionPreview": {
    highlights: 2,
    userNotes: 1,
    companionThreads: 0,
    impressions: 0,
    reflections: 0,
    partial: false,
    fromFeed: false,
    inReader: false,
  },
  "actions/bible:defineEnglishWord": {
    entries: [
      {
        meanings: [{ partOfSpeech: "noun", definitions: ["A first meaning."] }],
      },
    ],
  },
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
      Effect.andThen(Schema.decodeEffect(result)(null)),
      Effect.orDie,
    ),
  action: (path, _args, result) =>
    Schema.decodeUnknownEffect(result)(answers[path]).pipe(Effect.orDie),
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

    yield* play.fire(Locator.testId("sheet-done"), "activate", { id: "done" });

    yield* play.fire(Locator.testId("bar-trailing"), "activate", {
      id: "style",
    });
    yield* play.expect(Locator.testId("reading-appearance-panel")).toExist();
    yield* play.fire(Locator.testId("sheet-done"), "activate", { id: "done" });

    yield* play.fire(Locator.testId("beside-remark"), "press", press);
    yield* play.fire(Locator.testId("passage-define"), "press", press);
    yield* play.fire(Locator.testId("definition-word-1"), "press", press);
    yield* TestHost.settle;
    yield* play.expect(Locator.testId("definition-sentence")).toExist();
    yield* play.expect(Locator.text("A first meaning.")).toExist();
    yield* play.fire(Locator.testId("sheet-done"), "activate", { id: "done" });

    yield* play.fire(Locator.testId("closing-star-4"), "press", press);
    yield* TestHost.settle;
    expect(saved).toContain("impressions:save");
    yield* play.expect(Locator.text("Who corrects the map?")).toExist();

    yield* play.fire(Locator.testId("bar-trailing"), "select", {
      id: "delete",
    });
    yield* TestHost.settle;
    yield* play
      .expect(Locator.text(/This also deletes 2 highlights and 1 note\./))
      .toExist();
    yield* play.fire(Locator.testId("sheet-done"), "activate", { id: "done" });

    yield* play.fire(Locator.testId("bar-trailing"), "select", { id: "save" });
    yield* TestHost.settle;
    expect(saved).toContain("savedArticles:unsave");
    expect(play.root.model()?.article?.saved).toBe(false);
  }).pipe(Effect.provide(platform), Effect.scoped),
);

it.effect(
  "marks, recolours and removes a selected passage in an account article",
  () =>
    Effect.gen(function* () {
      const calls: Array<{
        readonly path: string;
        readonly args: Readonly<Record<string, unknown>>;
      }> = [];
      let marks: ReadonlyArray<{
        readonly _id: string;
        readonly text: string;
        readonly kind: "highlight" | "underline";
        readonly paragraphIndex: number;
        readonly occurrence: number;
        readonly color: string;
      }> = [];
      let nextId = 0;
      const textArg = (args: Readonly<Record<string, unknown>>, key: string) =>
        typeof args[key] === "string" ? args[key] : undefined;
      const numberArg = (
        args: Readonly<Record<string, unknown>>,
        key: string,
      ) => (typeof args[key] === "number" ? args[key] : undefined);
      const selectionApi: typeof AccountApi.Service = {
        ...api,
        query: (path, args, result) =>
          path === "highlights:listByArticle"
            ? Effect.suspend(() =>
                Schema.decodeEffect(result)(marks).pipe(Effect.orDie),
              )
            : api.query(path, args, result),
        mutation: (path, args, result) =>
          Effect.sync(() => {
            calls.push({ path, args });
            if (path === "highlights:create") {
              const kind = textArg(args, "kind");
              const text = textArg(args, "text");
              const color = textArg(args, "color");
              const paragraphIndex = numberArg(args, "paragraphIndex");
              const occurrence = numberArg(args, "occurrence");
              if (
                (kind === "highlight" || kind === "underline") &&
                text !== undefined &&
                color !== undefined &&
                paragraphIndex !== undefined &&
                occurrence !== undefined
              ) {
                nextId += 1;
                marks = [
                  ...marks,
                  {
                    _id: `h${nextId}`,
                    text,
                    kind,
                    paragraphIndex,
                    occurrence,
                    color,
                  },
                ];
              }
            } else if (path === "highlights:setColor") {
              const id = textArg(args, "highlightId");
              const color = textArg(args, "color");
              marks = marks.map((mark) =>
                mark._id === id && color !== undefined
                  ? { ...mark, color }
                  : mark,
              );
            } else if (path === "highlights:remove") {
              const id = textArg(args, "highlightId");
              marks = marks.filter((mark) => mark._id !== id);
            }
            return null;
          }).pipe(
            Effect.andThen(Schema.decodeEffect(result)(null)),
            Effect.orDie,
          ),
      };

      yield* Effect.gen(function* () {
        const play = yield* Play.make(ArticleScreen, {
          articleId: "article",
          canGoBack: true,
          active: true,
        });
        yield* TestHost.settle;
        const paragraph = Locator.testId("article-paragraph-0");
        const storyId = play.root.get(paragraph).props?.storyId;
        const select = (start: number, length: number) =>
          play.fire(paragraph, "selectionChanged", {
            version: 1,
            storyId: typeof storyId === "string" ? storyId : "",
            textVersion: 0,
            paragraphIndex: 0,
            start,
            length,
          });
        yield* select(4, 5);
        yield* play
          .expect(Locator.testId("article-selection-excerpt"))
          .toHaveText("first");
        yield* play.fire(
          Locator.testId("article-selection-highlight-green"),
          "activate",
          {},
        );
        yield* TestHost.settle;
        const created = calls.find((call) => call.path === "highlights:create");
        expect(created?.args).toMatchObject({
          kind: "highlight",
          color: "green",
          text: "first",
          paragraphIndex: 0,
          occurrence: 0,
        });
        expect(play.root.get(paragraph).props?.marks).toEqual([
          { start: 4, length: 5, kind: "highlight", color: "green" },
        ]);

        yield* select(4, 5);
        yield* play
          .expect(Locator.testId("article-selection-remove-highlight"))
          .toExist();
        yield* play.fire(
          Locator.testId("article-selection-highlight-blue"),
          "activate",
          {},
        );
        yield* TestHost.settle;
        expect(calls.some((call) => call.path === "highlights:setColor")).toBe(
          true,
        );
        expect(play.root.get(paragraph).props?.marks).toEqual([
          { start: 4, length: 5, kind: "highlight", color: "blue" },
        ]);

        yield* select(4, 5);
        yield* play.fire(
          Locator.testId("article-selection-remove-highlight"),
          "activate",
          {},
        );
        yield* TestHost.settle;
        expect(calls.some((call) => call.path === "highlights:remove")).toBe(
          true,
        );
        expect(play.root.get(paragraph).props?.marks).toEqual([]);
        expect(play.root.model()?.selection).toBeNull();
      }).pipe(
        Effect.provideService(AccountApi, selectionApi),
        Effect.provide(platform),
        Effect.scoped,
      );
    }),
);

it.effect("arrives at a passage, marks it briefly and opens its note", () =>
  Effect.gen(function* () {
    const play = yield* Play.make(ArticleScreen, {
      articleId: "article",
      canGoBack: true,
      active: true,
      quote: "The second paragraph.",
      note: "note",
    });
    yield* TestHost.settle;
    expect(play.root.model()?.open).toBe(1);
    expect(play.root.model()?.jump?.row).toBe(2);
    yield* play.expect(Locator.testId("arrival")).toExist();
    yield* TestClock.adjust("2 seconds");
    expect(play.root.model()?.arrival).toBeNull();
  }).pipe(Effect.provide(platform), Effect.scoped),
);

it.effect("opens the article normally when the passage is gone", () =>
  Effect.gen(function* () {
    const play = yield* Play.make(ArticleScreen, {
      articleId: "article",
      canGoBack: true,
      active: true,
      quote: "Words that were removed.",
      paragraph: 1,
    });
    yield* TestHost.settle;
    expect(play.root.model()?.article).not.toBeNull();
    expect(play.root.model()?.jump).toBeNull();
    expect(play.root.model()?.open).toBeNull();
  }).pipe(Effect.provide(platform), Effect.scoped),
);

const chapter: typeof AccountApi.Service = {
  ...api,
  query: (path, args, result) => {
    if (path === "readerBootstrap:get") {
      return Schema.decodeEffect(result)({
        article: { title: "Chapter", content: "One paragraph." },
        feed: null,
        isBook: true,
        unitIndex: 0,
        unitTitle: "One",
      }).pipe(Effect.orDie);
    }
    return path === "books:get" || path === "readerBootstrap:progress"
      ? Schema.decodeEffect(result)(null).pipe(Effect.orDie)
      : api.query(path, args, result);
  },
};

const opened = (articleId: string) =>
  Play.make(ArticleScreen, { articleId, canGoBack: true, active: true }).pipe(
    Effect.tap(() => TestHost.settle),
  );

it.effect("asks before Done archives a whole book", () =>
  Effect.gen(function* () {
    const device = yield* TestDevice.TestDevice;
    const play = yield* opened("book");
    saved.length = 0;
    yield* play.fire(Locator.testId("bar-trailing"), "select", { id: "done" });
    yield* TestHost.settle;
    expect(saved).not.toContain("articles:archive");
    device.answerAlert("Archive book");
    yield* TestHost.settle;
    expect(saved).toContain("articles:archive");
  }).pipe(
    Effect.provideService(AccountApi, chapter),
    Effect.provide(platform),
    Effect.scoped,
  ),
);

it.effect("keeps a failed answer when a later rating saves", () =>
  Effect.gen(function* () {
    const play = yield* opened("article");
    yield* play.fire(Locator.testId("closing-answer"), "input", {
      value: "The council",
    });
    yield* TestClock.adjust("1 second");
    yield* play.fire(Locator.testId("closing-star-4"), "press", press);
    yield* TestHost.settle;
    expect(play.root.model()?.closing).toMatchObject({
      answerUnsaved: true,
      answerProblem: "No signal",
      ratingUnsaved: false,
    });
  }).pipe(
    Effect.provideService(AccountApi, {
      ...api,
      mutation: (path, args, result) =>
        path === "reflections:saveResponse"
          ? Effect.fail(
              new AccountApiError({ reason: "offline", message: "No signal" }),
            )
          : api.mutation(path, args, result),
    }),
    Effect.provide(platform),
    Effect.scoped,
  ),
);

it.effect("saves a reflection after the reader is left", () =>
  Effect.gen(function* () {
    saved.length = 0;
    yield* Effect.scoped(
      Effect.gen(function* () {
        const play = yield* opened("article");
        yield* play.fire(Locator.testId("closing-answer"), "input", {
          value: "The council",
        });
      }),
    );
    expect(saved).not.toContain("reflections:saveResponse");
    yield* TestClock.adjust("1 second");
    expect(saved).toContain("reflections:saveResponse");
  }).pipe(Effect.provide(platform), Effect.scoped),
);

it.effect(
  "extends a passage selection into another paragraph and marks both parts",
  () =>
    Effect.gen(function* () {
      const calls: Array<{
        readonly path: string;
        readonly args: Readonly<Record<string, unknown>>;
      }> = [];
      const marks: Array<{
        readonly _id: string;
        readonly text: string;
        readonly kind: "highlight" | "underline";
        readonly paragraphIndex: number;
        readonly occurrence: number;
        readonly color: string;
      }> = [];
      let nextId = 0;
      const spanApi: typeof AccountApi.Service = {
        ...api,
        query: (path, args, result) =>
          path === "highlights:listByArticle"
            ? Effect.suspend(() =>
                Schema.decodeEffect(result)([...marks]).pipe(Effect.orDie),
              )
            : api.query(path, args, result),
        mutation: (path, args, result) =>
          Effect.sync(() => {
            calls.push({ path, args });
            if (path === "highlights:create") {
              const text = args.text;
              const kind = args.kind;
              const color = args.color;
              const paragraphIndex = args.paragraphIndex;
              const occurrence = args.occurrence;
              if (
                typeof text === "string" &&
                (kind === "highlight" || kind === "underline") &&
                typeof color === "string" &&
                typeof paragraphIndex === "number" &&
                typeof occurrence === "number"
              ) {
                nextId += 1;
                marks.push({
                  _id: `h${nextId}`,
                  text,
                  kind,
                  color,
                  paragraphIndex,
                  occurrence,
                });
              }
            }
            return null;
          }).pipe(
            Effect.andThen(Schema.decodeEffect(result)(null)),
            Effect.orDie,
          ),
      };
      yield* Effect.gen(function* () {
        const play = yield* Play.make(ArticleScreen, {
          articleId: "article",
          canGoBack: true,
          active: true,
        });
        yield* TestHost.settle;
        const first = Locator.testId("article-paragraph-0");
        const second = Locator.testId("article-paragraph-1");
        const storyId = play.root.get(first).props?.storyId;
        const select = (
          target: typeof first,
          paragraphIndex: number,
          start: number,
          length: number,
        ) =>
          play.fire(target, "selectionChanged", {
            version: 1,
            storyId: typeof storyId === "string" ? storyId : "",
            textVersion: 0,
            paragraphIndex,
            start,
            length,
          });
        yield* select(first, 0, 4, 5);
        yield* play
          .expect(Locator.testId("article-selection-excerpt"))
          .toHaveText("first");
        yield* play.fire(
          Locator.testId("article-selection-extend"),
          "activate",
          {},
        );
        yield* play
          .expect(Locator.testId("article-selection-hint"))
          .toHaveText("Select text in another paragraph");
        expect(play.root.get(first).props?.marks).toEqual([
          { start: 4, length: 5, kind: "underline", color: "graphite" },
        ]);
        yield* select(second, 1, 4, 6);
        yield* play
          .expect(Locator.testId("article-selection-excerpt"))
          .toHaveText(/first paragraph\.\s+The second/);
        yield* play.fire(
          Locator.testId("article-selection-highlight-green"),
          "activate",
          {},
        );
        yield* TestHost.settle;
        const created = calls.filter(
          (call) => call.path === "highlights:create",
        );
        expect(created.map((call) => call.args)).toMatchObject([
          {
            kind: "highlight",
            color: "green",
            text: "first paragraph.",
            paragraphIndex: 0,
            occurrence: 0,
          },
          {
            kind: "highlight",
            color: "green",
            text: "The second",
            paragraphIndex: 1,
            occurrence: 0,
          },
        ]);
        expect(play.root.model()?.selection).toBeNull();
        expect(play.root.model()?.anchor).toBeNull();
        expect(play.root.get(first).props?.marks).toEqual([
          { start: 4, length: 16, kind: "highlight", color: "green" },
        ]);
        expect(play.root.get(second).props?.marks).toEqual([
          { start: 0, length: 10, kind: "highlight", color: "green" },
        ]);
      }).pipe(
        Effect.provideService(AccountApi, spanApi),
        Effect.provide(platform),
        Effect.scoped,
      );
    }),
);

it.effect(
  "moves through paragraphs and runs reader actions from hardware keys",
  () =>
    Effect.gen(function* () {
      const play = yield* opened("article");
      const keys = Locator.testId("article-keys");
      yield* play.fire(keys, "keyPress", { key: "j" });
      yield* TestHost.settle;
      expect(play.root.model()?.line).toBe(1);
      expect(play.root.model()?.jump?.row).toBe(2);
      yield* play.fire(keys, "keyPress", { key: "k" });
      yield* TestHost.settle;
      expect(play.root.model()?.line).toBe(0);
      yield* play.fire(keys, "keyPress", { key: "Enter" });
      yield* play.expect(Locator.testId("passage-highlight")).toExist();
      expect(play.root.model()?.open).toBe(0);
      yield* play.fire(Locator.testId("sheet-done"), "activate", {
        id: "done",
      });
      yield* TestHost.settle;
      saved.length = 0;
      yield* play.fire(Locator.testId("article-keys"), "keyPress", {
        key: "v",
      });
      yield* TestHost.settle;
      expect(saved).toContain("lovedArticles:love");
      yield* play.fire(Locator.testId("article-keys"), "keyPress", {
        key: ",",
      });
      yield* play.expect(Locator.testId("reading-appearance-panel")).toExist();
      yield* play.fire(Locator.testId("sheet-done"), "activate", {
        id: "done",
      });
      yield* TestHost.settle;
      yield* play.fire(Locator.testId("article-keys"), "keyPress", {
        key: "?",
      });
      yield* play.expect(Locator.text("Keyboard shortcuts")).toExist();
    }).pipe(Effect.provide(platform), Effect.scoped),
);
