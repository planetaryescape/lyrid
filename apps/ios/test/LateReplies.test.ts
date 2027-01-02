import { NativeRouter } from "@effect/ui-native";
import { TestDevice } from "@effect/ui-native/testing";
import { expect, it } from "@effect/vitest";
import { Effect, Layer, Schema } from "effect";
import { Locator, Play, TestHost } from "effect/ui/testing";
import { AccountApi } from "../src/account/AccountApi";
import { AppRoute } from "../src/app/Routes";
import {
  editionReading,
  parseWebVerses,
} from "../src/features/bible/BibleData";
import {
  BibleMessage,
  type LoadedPassage,
} from "../src/features/bible/BibleSchemas";
import { BibleScreen } from "../src/features/bible/BibleScreen";
import { IdeasScreen } from "../src/features/notes/IdeasScreen";

const platform = (api: typeof AccountApi.Service) =>
  Layer.mergeAll(
    TestHost.layer(),
    TestDevice.layer("ios"),
    NativeRouter.layer({ routes: AppRoute, prefixes: ["lyrid-effect://"] }),
    Layer.succeed(AccountApi, api),
  );

const reply = <A>(result: Schema.ConstraintDecoder<A>, value: unknown) =>
  Schema.decodeUnknownEffect(result)(value).pipe(Effect.orDie);

const passage = (articleId: string): LoadedPassage => ({
  articleId,
  reference: "John 3",
  bookId: "JHN",
  bookName: "John",
  chapter: 3,
  translationId: 0,
  translationTitle: "World English Bible",
  copyright: "Public domain.",
  sourceHash: "hash",
  verses: [],
  chapterHighlights: [],
  studies: [],
  editionProblem: null,
});

const idle: typeof AccountApi.Service = {
  start: Effect.succeed("signed_out"),
  account: Effect.succeed("reader"),
  signOut: Effect.void,
  origin: Effect.never,
  query: () => Effect.never,
  mutation: () => Effect.never,
  action: () => Effect.never,
};

it.effect("keeps a late chapter or study reply off the next one", () =>
  Effect.gen(function* () {
    const play = yield* Play.make(BibleScreen, { canGoBack: false });
    const { send, model } = play.root;

    send(BibleMessage.PassageLoaded({ passage: passage("second") }));
    send(
      BibleMessage.KeptLoaded({
        currentArticleId: "first",
        keptPassages: [],
        keptVerses: [],
        chapterHighlights: [
          {
            _id: "mark",
            articleId: "first",
            kind: "highlight",
            text: "3:1 words",
            createdAt: 1,
          },
        ],
      }),
    );
    send(BibleMessage.OpenStudy({ studyId: "one" }));
    send(BibleMessage.FollowUpInputChanged({ value: "About the first" }));
    send(BibleMessage.Back());
    send(BibleMessage.OpenStudy({ studyId: "two" }));
    yield* Effect.yieldNow;

    expect(model()?.passage?.chapterHighlights).toEqual([]);
    expect(model()?.followUpInput).toBe("");
    expect(model()?.followUpSending).toBe(false);
  }).pipe(Effect.provide(platform(idle)), Effect.scoped),
);

it("never labels World English Bible text as a licensed edition", () => {
  const web = parseWebVerses("3:1 First.\n\n3:2 Second.", "JHN");
  expect(editionReading(web, [], "Licensed")).toMatchObject({
    complete: false,
    verses: web,
  });

  const partial = editionReading(
    web,
    [{ places: ["3.1"], heading: null, text: "Otro.", notes: [] }],
    "Licensed",
  );
  expect(partial.verses[0]).toMatchObject({
    text: "Otro.",
    webText: "First.",
  });
  expect(partial.problem).toBe(
    `Shown from the World English Bible: ${web[1]?.label}.`,
  );
});

const graph = (centre: string, label: string) => ({
  centre,
  nodes: [{ key: centre, kind: "note", label, hop: 0, createdAt: 1 }],
  edges: [],
});

const byLabel = (label: string) =>
  Locator.make(label, (root) =>
    Locator.elements(root).filter(
      (node) => node.props?.accessibilityLabel === label,
    ),
  );

const save = Locator.make("Save", (root) =>
  Locator.elements(root).filter((node) => node.props?.testID === "sheet-save"),
);

it.effect("never saves an idea's draft under another idea", () => {
  let centre = "note:a";
  const written: Array<unknown> = [];
  const api: typeof AccountApi.Service = {
    ...idle,
    query: (path, _args, result) =>
      reply(
        result,
        path === "ideaGraph:graph"
          ? graph(centre, centre)
          : {
              key: centre,
              kind: "note",
              text: `Body ${centre}`,
              createdAt: 1,
              filePath: null,
              color: null,
              canWrite: true,
              articleId: null,
              articleTitle: null,
            },
      ),
    action: (_path, _args, result) => reply(result, []),
    mutation: (_path, args, result) => {
      written.push(args);
      return reply(result, "note:new");
    },
  };
  return Effect.gen(function* () {
    const play = yield* Play.make(IdeasScreen, {
      canGoBack: false,
      active: true,
    });
    const compose = byLabel("New connected note");
    const draft = byLabel("Your note");

    yield* play.fire(compose, "press");
    yield* play.fire(draft, "input", { value: "abandoned" });
    play.root.setProps({ canGoBack: false, active: false });
    centre = "note:b";
    play.root.setProps({ canGoBack: false, active: true });
    yield* play.expect(Locator.text("Body note:b")).toExist();
    yield* play.fire(save, "activate", { id: "save" });
    yield* Effect.yieldNow;

    expect(written).toMatchObject([
      { from: "note:a", contentPlain: "abandoned" },
    ]);

    yield* play.fire(compose, "press");
    expect(play.root.model()).toMatchObject({ composeDraft: "" });
  }).pipe(Effect.provide(platform(api)), Effect.scoped);
});
