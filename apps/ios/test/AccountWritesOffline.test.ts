import { NativeRouter } from "@effect/ui-native";
import { TestDevice } from "@effect/ui-native/testing";
import { expect, it } from "@effect/vitest";
import { Effect, Layer, Option, Schema, Stream } from "effect";
import { TestClock } from "effect/testing";
import { Locator, Play, TestHost } from "effect/ui/testing";
import { AccountApi, AccountApiError } from "../src/account/AccountApi";
import { AccountSessionHost } from "../src/app/AccountSessionHost";
import { AppRoute } from "../src/app/Routes";
import { Downloads } from "../src/downloads/Downloads";
import { ArticleReflectScreen } from "../src/features/article/ArticleReflectScreen";
import { ArticleScreen } from "../src/features/article/ArticleScreen";
import { NoteScreen } from "../src/features/notes/NoteScreen";
import {
  enqueueOperations,
  flushAccountWrites,
  queuedOperations,
} from "../src/sync/AccountWriteQueue";

type Args = Readonly<Record<string, unknown>>;

const unused = () => Effect.die("Unexpected account call");
const offlineError = () =>
  new AccountApiError({ reason: "offline", message: "No signal" });
const textArg = (args: Args, key: string) =>
  typeof args[key] === "string" ? args[key] : "";

const basePlatform = (api: typeof AccountApi.Service) =>
  Layer.mergeAll(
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
      drafts: () =>
        Effect.succeed({ "0:0": { words: "draft", clientKey: "key" } }),
      keepDraft: () => Effect.void,
    }),
  );

it.effect(
  "queues offline article marks, notes and state with optimistic UI",
  () => {
    let online = true;
    let saved = false;
    let loved = false;
    let finished = false;
    let notes: Array<Record<string, unknown>> = [];
    const sent: Array<{ readonly path: string; readonly args: Args }> = [];
    const answers: Readonly<Record<string, unknown>> = {
      "readerBootstrap:get": {
        article: {
          title: "The offline bridge",
          url: "https://www.example.test/bridge",
          content: "The first paragraph.\n\nThe second paragraph.",
        },
        feed: null,
        isBook: false,
        unitIndex: null,
        unitTitle: null,
      },
      "reflections:getByArticle": null,
      "impressions:getByArticle": null,
      "readingActivity:furthestPlace": null,
      "annotations:listByArticle": [],
      "companionThreads:listByArticle": [],
    };
    const reply = <A>(result: Schema.ConstraintDecoder<A>, value: unknown) =>
      Schema.decodeEffect(result)(value).pipe(Effect.orDie);
    const api: typeof AccountApi.Service = {
      start: Effect.succeed("signed_in"),
      account: Effect.succeed("reader"),
      signOut: Effect.void,
      origin: Effect.succeed("https://server.example.test"),
      query: (path, _args, result) => {
        if (path === "lovedArticles:isLoved") return reply(result, loved);
        if (path === "savedArticles:isSaved") return reply(result, saved);
        if (path === "highlights:listByArticle") return reply(result, []);
        if (path === "userNotes:listByArticle") return reply(result, notes);
        return reply(result, answers[path]);
      },
      mutation: (path, args, result) => {
        if (!online) return Effect.fail(offlineError());
        sent.push({ path, args });
        if (path === "savedArticles:save" || path === "savedArticles:unsave") {
          saved = args.saved !== false && path === "savedArticles:save";
          return reply(result, null);
        }
        if (path === "lovedArticles:love" || path === "lovedArticles:unlove") {
          loved = path === "lovedArticles:love";
          return reply(result, null);
        }
        if (
          path === "readingActivity:checkpoint" ||
          path === "articles:archive"
        ) {
          finished = true;
          return reply(result, null);
        }
        if (path === "highlights:create") {
          return reply(result, "h1");
        }
        if (path === "userNotes:create") {
          notes = [
            ...notes,
            {
              _id: "n1",
              selectedText: textArg(args, "selectedText"),
              contentPlain: textArg(args, "contentPlain"),
            },
          ];
          return reply(result, "n1");
        }
        return reply(result, null);
      },
      action: unused,
    };

    return Effect.gen(function* () {
      const play = yield* Play.make(ArticleScreen, {
        articleId: "article",
        canGoBack: true,
        active: true,
      });
      yield* TestHost.settle;
      online = false;

      yield* play.fire(Locator.testId("bar-trailing"), "select", {
        id: "save",
      });
      yield* TestHost.settle;
      expect(play.root.model()?.article?.saved).toBe(true);
      expect(play.root.model()?.problem).toBeNull();

      yield* play.fire(Locator.testId("bar-trailing"), "select", {
        id: "love",
      });
      yield* TestHost.settle;
      expect(play.root.model()?.article?.loved).toBe(true);

      yield* play.fire(Locator.testId("bar-trailing"), "select", {
        id: "done",
      });
      yield* TestHost.settle;
      expect(play.root.model()?.article?.finished).toBe(true);

      const paragraph = Locator.testId("article-paragraph-0");
      const storyId = play.root.get(paragraph).props?.storyId;
      const select = () =>
        play.fire(paragraph, "selectionChanged", {
          version: 1,
          storyId: typeof storyId === "string" ? storyId : "",
          textVersion: 0,
          paragraphIndex: 0,
          start: 4,
          length: 5,
        });
      yield* select();
      yield* play.fire(
        Locator.testId("article-selection-open-margin"),
        "activate",
        {},
      );
      const noteInput = Locator.make("margin note input", (root) =>
        Locator.elements(root).filter((node) => node.props?.testID === "note"),
      );
      yield* play.fire(noteInput, "input", { value: "Remember this" });
      yield* play.fire(Locator.testId("passage-save-note"), "press");
      yield* TestHost.settle;
      expect(play.root.model()?.problem).toBeNull();
      expect(play.root.model()?.drafts["0:0"]).toBe("Remember this");
      expect(
        (play.root.model()?.article?.notes ?? []).some(
          (note) => note.contentPlain === "Remember this",
        ),
      ).toBe(true);
      yield* play.fire(Locator.testId("sheet-done"), "activate", {
        id: "done",
      });

      yield* select();
      yield* play.fire(
        Locator.testId("article-selection-highlight-green"),
        "activate",
        {},
      );
      yield* TestHost.settle;
      const marks = play.root.model()?.article?.marks ?? [];
      expect(marks).toHaveLength(1);
      expect(marks[0]?._id).toMatch(/^queued-mark:/);
      expect(marks[0]?.color).toBe("green");

      online = true;
      yield* TestClock.adjust("1 second");
      yield* TestHost.settle;

      expect(sent.map((call) => call.path)).toEqual(
        expect.arrayContaining([
          "savedArticles:save",
          "lovedArticles:love",
          "readingActivity:checkpoint",
          "highlights:create",
          "userNotes:create",
        ]),
      );
      const created = sent.find((call) => call.path === "highlights:create");
      expect(created?.args.clientKey).toEqual(expect.any(String));
      expect(created?.args.color).toBe("green");
      expect(loved).toBe(true);
      expect(saved).toBe(true);
      expect(finished).toBe(true);
    }).pipe(Effect.provide(basePlatform(api)), Effect.scoped);
  },
);

it.effect(
  "keeps queued writes with their account until that account returns",
  () =>
    Effect.gen(function* () {
      let account = "first";
      const sent: Array<string> = [];
      const api: typeof AccountApi.Service = {
        start: Effect.succeed("signed_in"),
        account: Effect.sync(() => account),
        signOut: Effect.void,
        origin: Effect.succeed("https://server.example.test"),
        query: (_path, _args, result) =>
          Schema.decodeEffect(result)(null).pipe(Effect.orDie),
        mutation: (path, _args, result) => {
          sent.push(path);
          return Schema.decodeEffect(result)(null).pipe(Effect.orDie);
        },
        action: unused,
      };
      yield* enqueueOperations(api, [
        {
          _tag: "Save",
          id: "save:article",
          articleId: "article",
          saved: true,
        },
      ]);
      account = "second";
      expect(yield* flushAccountWrites(api)).toBe(false);
      expect(sent).toEqual([]);
      account = "first";
      expect(yield* flushAccountWrites(api)).toBe(false);
      expect(sent).toEqual(["savedArticles:save"]);
      expect(yield* queuedOperations(api)).toEqual([]);
    }),
);

it.effect("queues offline reflection Done and restores it on reconnect", () => {
  let online = true;
  const sent: Array<{ readonly path: string; readonly args: Args }> = [];
  const api: typeof AccountApi.Service = {
    start: Effect.succeed("signed_in"),
    account: Effect.succeed("reader"),
    signOut: Effect.void,
    origin: Effect.succeed("https://server.example.test"),
    query: (path, _args, result) => {
      let value: unknown = null;
      if (path === "articles:getById")
        value = { _id: "article", title: "Title" };
      if (path === "reflections:getByArticle") {
        value = {
          _id: "r",
          strongestPoint: "s",
          weakestAssumption: "w",
          credibleCounterview: "c",
          questionForYou: "q",
        };
      }
      return Schema.decodeEffect(result)(value).pipe(Effect.orDie);
    },
    mutation: (path, args, result) => {
      if (!online) return Effect.fail(offlineError());
      sent.push({ path, args });
      return Schema.decodeEffect(result)(
        path === "articles:archive" ? { changed: true, finishedAt: 1 } : null,
      ).pipe(Effect.orDie);
    },
    action: unused,
  };
  return Effect.gen(function* () {
    const play = yield* Play.make(ArticleReflectScreen, {
      articleId: "article",
      canGoBack: true,
    });
    yield* TestHost.settle;
    online = false;
    const done = Locator.make("Done", (root) =>
      Locator.elements(root).filter(
        (node) =>
          node.props?.label === "Done" ||
          node.props?.accessibilityLabel === "Done",
      ),
    );
    yield* play.fire(done, "press");
    yield* TestHost.settle;
    expect(play.root.model()?.finishedAt).not.toBeNull();
    expect(play.root.model()?.finishProblem).toBeNull();
    online = true;
    yield* TestClock.adjust("1 second");
    yield* TestHost.settle;
    expect(sent).toContainEqual({
      path: "articles:archive",
      args: { articleId: "article" },
    });
  }).pipe(Effect.provide(basePlatform(api)), Effect.scoped);
});

it.effect("queues an offline note edit without losing the draft", () => {
  let online = true;
  const saved: Array<{
    readonly content: string;
    readonly contentPlain: string;
  }> = [];
  const api: typeof AccountApi.Service = {
    start: Effect.succeed("signed_in"),
    account: Effect.succeed("reader"),
    signOut: Effect.void,
    origin: Effect.succeed("https://server.example.test"),
    query: (path, _args, result) => {
      if (path === "userNotes:getBody") {
        if (!online) return Effect.fail(offlineError());
        return Schema.decodeEffect(result)({
          content: "<p>Before</p>",
        }).pipe(Effect.orDie);
      }
      let value: unknown = null;
      if (path === "userNotes:getById") {
        value = {
          _id: "note",
          articleId: "article",
          selectedText: "passage",
          contentPlain: "Before",
          content: "<p>Before</p>",
          createdAt: 1,
          updatedAt: 1,
        };
      }
      if (path === "articleMetadata:headers") {
        value = [
          {
            articleId: "article",
            article: { title: "Title", url: "https://example.test" },
          },
        ];
      }
      return Schema.decodeEffect(result)(value).pipe(Effect.orDie);
    },
    mutation: (path, args, result) => {
      if (!online) return Effect.fail(offlineError());
      saved.push({
        content: textArg(args, "content"),
        contentPlain: textArg(args, "contentPlain"),
      });
      return Schema.decodeEffect(result)(null).pipe(Effect.orDie);
    },
    action: unused,
  };
  return Effect.gen(function* () {
    const play = yield* Play.make(NoteScreen, {
      noteId: "note",
      canGoBack: true,
    });
    yield* TestHost.settle;
    online = false;
    const input = Locator.make("Your note", (root) =>
      Locator.elements(root).filter(
        (node) => node.props?.accessibilityLabel === "Your note",
      ),
    );
    yield* play.fire(input, "input", { value: "After" });
    yield* play.fire(Locator.testId("bar-trailing"), "activate", {
      id: "save",
    });
    yield* TestHost.settle;
    expect(play.root.model()?.actionProblem).toBeNull();
    expect(play.root.model()?.draft).toBe("After");
    online = true;
    yield* TestClock.adjust("1 second");
    yield* TestHost.settle;
    expect(saved).toEqual([{ content: "<p>After</p>", contentPlain: "After" }]);
  }).pipe(Effect.provide(basePlatform(api)), Effect.scoped);
});
