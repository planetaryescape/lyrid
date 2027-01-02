import { expect, it } from "@effect/vitest";
import { Effect, Layer, Option, Schema, Stream } from "effect";
import { NativeRouter } from "@effect/ui-native";
import { TestDevice } from "@effect/ui-native/testing";
import { Locator, Play, TestHost } from "effect/ui/testing";
import { AccountApi } from "../src/account/AccountApi";
import { AccountSessionHost } from "../src/app/AccountSessionHost";
import { AppRoute } from "../src/app/Routes";
import { Downloads, DownloadError } from "../src/downloads/Downloads";
import { articleBlocks } from "../src/features/article/ArticleContent";
import {
  definitionContext,
  passageWords,
} from "../src/features/article/ArticleDefinition";
import { ArticleDeletion } from "../src/features/article/ArticleDeletion";
import { Message } from "../src/features/article/ArticleMessage";
import type { LoadedArticle } from "../src/features/article/ArticleData";
import { markedPassages, notesOn } from "../src/features/article/ArticlePlace";
import { ArticleScreen } from "../src/features/article/ArticleScreen";

const unused = () => Effect.die("Unexpected account call");
const written: Array<{ path: string; args: unknown }> = [];

const answers: Readonly<Record<string, unknown>> = {
  "readerBootstrap:get": {
    article: { title: "Book", content: "One.\n\nTwo.", bookUnitCount: 2 },
    feed: null,
    isBook: true,
    unitIndex: 1,
    unitKey: "unit-two",
    unitTitle: "Two",
  },
  "articles:deletionPreview": {
    highlights: 0,
    userNotes: 0,
    companionThreads: 0,
    impressions: 0,
    reflections: 0,
    partial: false,
    fromFeed: false,
    inReader: false,
  },
  "lovedArticles:isLoved": false,
  "savedArticles:isSaved": false,
  "highlights:listByArticle": [],
  "userNotes:listByArticle": [],
  "companionThreads:listByArticle": [],
  "annotations:listByArticle": [],
  "books:get": null,
  "readerBootstrap:progress": null,
  "reflections:getByArticle": null,
  "impressions:getByArticle": null,
};

const api: typeof AccountApi.Service = {
  start: Effect.succeed("signed_in"),
  account: Effect.succeed("reader"),
  signOut: Effect.void,
  origin: Effect.succeed("https://server.example.test"),
  query: (path, _args, result) =>
    Schema.decodeUnknownEffect(result)(answers[path]).pipe(Effect.orDie),
  mutation: (path, args, result) =>
    Effect.sync(() => written.push({ path, args })).pipe(
      Effect.andThen(Schema.decodeEffect(result)(null)),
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
    remove: () => Effect.fail(new DownloadError({ message: "No room" })),
  }),
);

it.effect("saves book progress against the part that was read", () =>
  Effect.gen(function* () {
    written.length = 0;
    const play = yield* Play.make(ArticleScreen, {
      articleId: "book",
      canGoBack: true,
      active: true,
    });
    yield* TestHost.settle;
    play.root.send(
      Message.Scrolled({ first: 1, last: 2, atEnd: false, scrolling: true }),
    );
    play.root.send(
      Message.Scrolled({ first: 1, last: 2, atEnd: false, scrolling: false }),
    );
    yield* TestHost.settle;
    expect(
      written.find((call) => call.path === "books:recordProgress")?.args,
    ).toMatchObject({ unitIndex: 1, unitKey: "unit-two" });
  }).pipe(Effect.provide(platform), Effect.scoped),
);

const deleteButton = Locator.make("Delete book", (root) =>
  Locator.elements(root).filter(
    (node) => node.props?.accessibilityLabel === "Delete book",
  ),
);

it.effect("says when the device copy outlives a deletion", () =>
  Effect.gen(function* () {
    const device = yield* TestDevice.TestDevice;
    const play = yield* Play.make(ArticleDeletion, {
      articleId: "book",
      title: "Book",
      kind: "book",
      unsent: 0,
    });
    yield* TestHost.settle;
    yield* play.fire(deleteButton, "press", {
      locationX: 0,
      locationY: 0,
      pageX: 0,
      pageY: 0,
      timestamp: 0,
    });
    yield* TestHost.settle;
    device.answerAlert("OK");
    yield* TestHost.settle;
    expect(written.at(-1)?.path).toBe("articles:remove");
  }).pipe(Effect.provide(platform), Effect.scoped),
);

it("defines the copy of a word that was tapped", () => {
  const passage = "The bank was steep. We went to the bank.";
  const tapped = passageWords(passage).at(-1);
  expect(
    definitionContext(passage, tapped?.word ?? "", tapped?.offset),
  ).toMatchObject({ sentence: "We went to the bank.", occurrence: 1 });
});

it("keeps line breaks, list numbers and ignores page anchors", () => {
  const blocks = articleBlocks(
    '<p>One<br>Two <a href="#x">here</a></p><ol start="4"><li>Four</li></ol>',
    undefined,
    "https://example.test/a",
  );
  expect(blocks[0]).toMatchObject({
    text: "One\nTwo here",
    look: { spans: [{ start: 8, length: 4 }] },
  });
  expect(JSON.stringify(blocks[0])).not.toContain("#x");
  expect(blocks[1]).toMatchObject({ look: { block: { marker: "4." } } });
});

it("shows a note on several paragraphs beside the first", () => {
  const blocks = articleBlocks(undefined, "One.\n\nTwo.", "").filter(
    (block) => block.kind === "text",
  );
  const note = { _id: "n", selectedText: "One.\nTwo.", contentPlain: "Both" };
  expect(blocks.map((block) => notesOn(block, [note]).length)).toEqual([1, 0]);
});

const marked: LoadedArticle = {
  title: "Marked",
  author: null,
  url: null,
  source: null,
  minutes: null,
  blocks: articleBlocks(
    undefined,
    "## Heading\n\nLine 0.\n\nLine 1.\n\nLine 2.\n\nLine 3.\n\nLine 4.\n\nLine 5.\n\nLine 6.",
    "",
  ),
  unitIndex: null,
  unitKey: null,
  unitCount: 0,
  unitTitle: null,
  chapters: [],
  finished: false,
  loved: false,
  saved: false,
  marks: [],
  notes: [],
  threads: [],
  remarks: [],
  resumeAt: 0,
  percent: 0,
  visitId: "visit",
  startedAt: 0,
  offline: false,
  scripture: false,
};

it("lists the first five marked passages in reading order", () => {
  expect(markedPassages(marked)).toEqual([]);
  expect(
    markedPassages({
      ...marked,
      marks: [
        { _id: "m", text: "Line 6.", paragraphIndex: 7 },
        { _id: "n", text: "Line 5.", paragraphIndex: 6 },
        { _id: "o", text: "Line 4.", paragraphIndex: 5 },
        { _id: "p", text: "Line 3.", paragraphIndex: 4 },
      ],
      notes: [{ _id: "q", selectedText: "Line 2.", contentPlain: "Why" }],
      threads: [
        { selection: "Line 0.", paragraphIndex: 1, keptAt: 1 },
        { selection: "Line 1.", paragraphIndex: 2 },
      ],
    }).map((passage) => passage.title),
  ).toEqual([
    "¶ 2  Line 0.",
    "¶ 4  Line 2.",
    "¶ 5  Line 3.",
    "¶ 6  Line 4.",
    "¶ 7  Line 5.",
  ]);
});
