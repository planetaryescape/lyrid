import { NativeRouter } from "@effect/ui-native";
import { TestDevice } from "@effect/ui-native/testing";
import { expect, it } from "@effect/vitest";
import { Effect, Layer, Schema, Stream } from "effect";
import { Locator, Play, TestHost } from "effect/ui/testing";
import { AccountApi } from "../src/account/AccountApi";
import { AppRoute } from "../src/app/Routes";
import {
  DownloadError,
  Downloads,
  type DownloadListing,
} from "../src/downloads/Downloads";
import { StoryId } from "../src/story/SwiftPrimitives";
import { downloadedOffers, findOffers } from "../src/features/desk/deskData";
import { AddLinkScreen } from "../src/features/library/AddLinkScreen";
import { ShelvesScreen } from "../src/features/library/ShelvesScreen";
import { SaveGuestText } from "../src/intake/AddTextCommand";
import { DocumentUpload, UploadStage } from "../src/library/DocumentUpload";

const labelled = (label: string) =>
  Locator.make(label, (root) =>
    Locator.elements(root).filter(
      (node) => node.props?.accessibilityLabel === label,
    ),
  );

const press = { x: 0, y: 0, pageX: 0, pageY: 0 };

function account(
  answers: Readonly<Record<string, unknown>>,
  calls: Array<string>,
): typeof AccountApi.Service {
  const answer = (path: string) => {
    calls.push(path);
    return path in answers ? answers[path] : null;
  };
  return {
    start: Effect.succeed("signed_in"),
    account: Effect.succeed("reader"),
    signOut: Effect.void,
    origin: Effect.succeed("https://server.example.test"),
    query: (path, _args, result) =>
      Schema.decodeUnknownEffect(result)(answer(path)).pipe(Effect.orDie),
    mutation: (path, _args, result) =>
      Schema.decodeUnknownEffect(result)(answer(path)).pipe(Effect.orDie),
    action: (path, _args, result) =>
      Schema.decodeUnknownEffect(result)(answer(path)).pipe(Effect.orDie),
  };
}

const router = NativeRouter.layer({ routes: AppRoute, prefixes: [] }).pipe(
  Layer.provideMerge(TestDevice.layer("ios")),
);

const adding = (api: typeof AccountApi.Service) =>
  Layer.mergeAll(
    Layer.succeed(AccountApi, api),
    Layer.mock(SaveGuestText, {}),
    router,
    TestHost.layer(),
  );

it.effect("pasted text is not attached to a link that was replaced", () => {
  const calls: Array<string> = [];
  const api = account(
    {
      "actions/addArticleByUrl:add": { articleId: "old", needsText: true },
      "actions/addText:add": { articleId: "new" },
    },
    calls,
  );
  return Effect.gen(function* () {
    const play = yield* Play.make(AddLinkScreen, { canGoBack: false });
    const address = Locator.testId("add-source");
    yield* play.fire(labelled("Web address"), "input", {
      value: "https://example.test/old",
    });
    yield* play.fire(Locator.testId("add-save"), "activate", {
      id: "add-save",
    });
    expect(play.root.model()?.linkedId).toBe("old");
    yield* play.fire(address, "change", { index: 0 });
    yield* play.fire(labelled("Web address"), "input", {
      value: "https://example.test/new",
    });
    yield* play.fire(address, "change", { index: 1 });
    yield* play.fire(labelled("Article text"), "input", {
      value: "Other words.",
    });
    yield* play.fire(Locator.testId("add-save"), "activate", {
      id: "add-save",
    });
    expect(calls).toContain("actions/addText:add");
    expect(calls).not.toContain("articleExtraction:saveText");
  }).pipe(Effect.scoped, Effect.provide(adding(api)));
});

it.effect("attaches pasted text to the article it was opened for", () => {
  const saved: Array<unknown> = [];
  const base = account({ "actions/addText:add": { articleId: "new" } }, []);
  const api: typeof AccountApi.Service = {
    ...base,
    mutation: (path, args, result) => {
      if (path === "articleExtraction:saveText") saved.push(args.articleId);
      return base.mutation(path, args, result);
    },
  };
  return Effect.gen(function* () {
    const first = yield* Play.make(AddLinkScreen, {
      canGoBack: false,
      articleId: "unread",
    });
    yield* first.fire(labelled("Article text"), "input", {
      value: "The words.",
    });
    yield* first.fire(Locator.testId("add-save"), "activate", {
      id: "add-save",
    });
    expect(saved).toEqual(["unread"]);
  }).pipe(Effect.scoped, Effect.provide(adding(api)));
});

it.effect("drops the opened article's ID when the link is changed", () => {
  const calls: Array<string> = [];
  const api = account({ "actions/addText:add": { articleId: "new" } }, calls);
  return Effect.gen(function* () {
    const play = yield* Play.make(AddLinkScreen, {
      canGoBack: false,
      articleId: "unread",
    });
    const address = Locator.testId("add-source");
    yield* play.fire(address, "change", { index: 0 });
    yield* play.fire(labelled("Web address"), "input", {
      value: "https://example.test/other",
    });
    yield* play.fire(address, "change", { index: 1 });
    yield* play.fire(labelled("Article text"), "input", {
      value: "Other words.",
    });
    yield* play.fire(Locator.testId("add-save"), "activate", {
      id: "add-save",
    });
    expect(calls).toContain("actions/addText:add");
    expect(calls).not.toContain("articleExtraction:saveText");
  }).pipe(Effect.scoped, Effect.provide(adding(api)));
});

const shelf = (answers: Readonly<Record<string, unknown>>) => ({
  "home:upNextPage": {
    page: [{ _id: "book", title: "Long book", kind: "book" }],
    isDone: true,
    continueCursor: "",
  },
  "home:counts": { waiting: null },
  "articleMetadata:counts": { saved: null, loved: null },
  "impressions:recentCount": 0,
  "scriptureKeeps:count": 0,
  "savedArticles:isSaved": false,
  "lovedArticles:isLoved": false,
  "readerBootstrap:get": { article: { bookUnitCount: 3 } },
  ...answers,
});

const shelves = (
  api: typeof AccountApi.Service,
  remove: () => Effect.Effect<void, DownloadError>,
) =>
  Layer.mergeAll(
    Layer.succeed(AccountApi, api),
    Layer.mock(Downloads, {
      listing: Effect.succeed<DownloadListing>({ _tag: "NoAccount" }),
      drafts: () => Effect.succeed({}),
      remove,
    }),
    Layer.succeed(DocumentUpload, {
      changes: Stream.make(UploadStage.Idle()),
      choose: Effect.void,
      cancel: Effect.void,
    }),
    router,
    TestHost.layer(),
  );

it.effect("finishing a book archives the book record too", () => {
  const calls: Array<string> = [];
  const api = account(
    shelf({ "articles:archive": { changed: true, finishedAt: 5 } }),
    calls,
  );
  return Effect.gen(function* () {
    const play = yield* Play.make(ShelvesScreen, {
      canGoBack: false,
      active: true,
    });
    yield* play.fire(labelled("Options for Long book"), "press", press);
    yield* play.fire(labelled("Finish"), "press", press);
    yield* play.fire(labelled("Finish book"), "press", press);
    expect(calls).toContain("articles:archive");
    expect(calls).not.toContain("sessions:recordInteraction");
  }).pipe(Effect.scoped, Effect.provide(shelves(api, () => Effect.void)));
});

it.effect("says when a deleted article's local copy stays", () => {
  const api = account(shelf({}), []);
  return Effect.gen(function* () {
    const play = yield* Play.make(ShelvesScreen, {
      canGoBack: false,
      active: true,
    });
    yield* play.fire(labelled("Options for Long book"), "press", press);
    yield* play.fire(labelled("Delete"), "press", press);
    yield* play.fire(labelled("Delete book"), "press", press);
    yield* play.expect(Locator.text(/couldn’t remove its copy/)).toExist();
  }).pipe(
    Effect.scoped,
    Effect.provide(
      shelves(api, () =>
        Effect.fail(new DownloadError({ message: "storage" })),
      ),
    ),
  );
});

it.effect("keeps the book part on a resume offer", () => {
  const api = account(
    {
      "sessions:getContinue": {
        ready: true,
        item: {
          article: { _id: "book", title: "Long book" },
          scrollPercent: 20,
          unitIndex: 4,
        },
      },
    },
    [],
  );
  return Effect.gen(function* () {
    const offers = yield* findOffers({
      time: null,
      topic: "",
      scope: "articles",
    });
    expect(offers[0]?.unit).toBe(4);
  }).pipe(Effect.provideService(AccountApi, api));
});

it.effect("finds words in a later downloaded book part", () =>
  Effect.gen(function* () {
    const found = yield* downloadedOffers({
      time: null,
      topic: "lighthouse",
      scope: "articles",
    });
    expect(found.offers.map((offer) => offer.unit)).toEqual([1]);
  }).pipe(
    Effect.provide(
      Layer.mock(Downloads, {
        listing: Effect.succeed<DownloadListing>({
          _tag: "Ready",
          items: [
            {
              articleId: "book",
              title: "Long book",
              author: null,
              unsent: false,
              parts: ["The harbour.", "The lighthouse."].map(
                (words, unitIndex) => ({
                  unitIndex,
                  copy: {
                    id: StoryId.make("B1234567-89AB-4CDE-8F01-23456789ABCD"),
                    remoteID: `book?unit=${unitIndex}`,
                    title: "Long book",
                    paragraphs: [words],
                    notes: {},
                    noteKeys: {},
                    looks: {},
                  },
                }),
              ),
            },
          ],
        }),
      }),
    ),
  ),
);
