import { Native, NativeRouter } from "@effect/ui-native";
import { TestDevice } from "@effect/ui-native/testing";
import { describe, expect, it } from "@effect/vitest";
import { Context, Effect, Layer, Option, Schema, Stream } from "effect";
import { Query, Renderer, Router } from "effect/ui";
import { AccountApi, AccountApiError } from "../src/account/AccountApi";
import { AppRoute, DeskMinutes } from "../src/app/Routes";
import { parseDeepLink, securedUrl } from "../src/app/DeepLinks";
import { ApplyEntry, Entry, entrySubscription } from "../src/app/Entrypoints";
import { GuestReadingHost } from "../src/app/GuestReadingHost";
import { DocumentUpload } from "../src/library/DocumentUpload";
import { StoreRevision } from "../src/library/LibraryPersistence";
import { ReadingLibrary } from "../src/library/ReadingLibrary";
import { StoryGeneration } from "../src/library/LibraryModels";
import { StoryId } from "../src/story/SwiftPrimitives";

const FERRY = StoryId.make("9B1DEB4D-3B7D-4BAD-9BDD-2B0D7B3DCB6D");

const link = (raw: string) => {
  const parsed = parseDeepLink(raw);
  if (parsed === null) throw new Error(`Expected link: ${raw}`);
  return { _tag: "Link" as const, link: parsed };
};

describe("DeepLinks", () => {
  it("parses quick actions and share-style deep links", () => {
    expect(parseDeepLink("lyrid-effect://resume")).toEqual({ _tag: "Resume" });
    expect(parseDeepLink("lyrid-effect://listen")).toEqual({
      _tag: "Listen",
    });
    expect(parseDeepLink("lyrid-effect://listen/abc")).toEqual({
      _tag: "Listen",
      articleId: "abc",
    });
    expect(parseDeepLink("lyrid-effect://desk?minutes=10")).toEqual({
      _tag: "Desk",
      minutes: 10,
    });
    expect(parseDeepLink("lyrid-effect://pdf")).toEqual({ _tag: "Pdf" });
    expect(
      parseDeepLink("lyrid-effect://saved?url=https%3A%2F%2Fexample.com%2Fa"),
    ).toEqual({ _tag: "Saved", url: "https://example.com/a" });
    expect(
      parseDeepLink(
        "lyrid-effect://read/book-1?unit=1&p=2&quote=hi&note=n&answer=a",
      ),
    ).toEqual({
      _tag: "Article",
      articleId: "book-1",
      unit: 1,
      paragraph: 2,
      quote: "hi",
      note: "n",
      answer: "a",
    });
  });

  it("rejects invalid links and wrong schemes", () => {
    for (const raw of [
      "lyrid-effect://desk?minutes=7",
      "lyrid-effect://desk?minutes=abc",
      "lyrid-effect://saved?url=javascript:alert(1)",
      "lyrid-effect://saved",
      "lyrid-effect://auth-callback?code=x",
      "lyrid://resume",
      "https://example.com/article",
      "not a url",
    ]) {
      expect(parseDeepLink(raw), raw).toBeNull();
    }
    expect(DeskMinutes.literals).toEqual([5, 10, 20, 30]);
  });

  it("normalizes saved addresses like the Swift library", () => {
    expect(securedUrl("http://example.com:80/a?b=c")).toBe(
      "https://example.com/a?b=c",
    );
    expect(securedUrl("https://example.com/a")).toBe("https://example.com/a");
  });

  it.effect("reads native shortcut and document entries once", () => {
    let reads = 0;
    const baseDevice = Layer.tap(TestDevice.layer("ios"), (context) =>
      Effect.sync(() => {
        Context.get(context, TestDevice.TestDevice).setInitialURL(
          "lyrid-effect://article/routed",
        );
      }),
    );
    const device = Layer.effect(
      Native.Device,
      Effect.map(Native.Device, (base): Native.Device => ({
        os: base.os,
        on: base.on,
        blur: base.blur,
        color: base.color,
        module: (name): unknown =>
          name === "LyridEntrypoints"
            ? {
                initial: async () => {
                  reads += 1;
                  return {
                    entries: [
                      { kind: "url", url: "lyrid-effect://desk?minutes=10" },
                      { kind: "document" },
                    ],
                  };
                },
                addListener() {},
                removeListeners() {},
              }
            : base.module(name),
      })),
    ).pipe(Layer.provideMerge(baseDevice));
    return Effect.gen(function* () {
      const entries = yield* entrySubscription((entry) => entry).stream.pipe(
        Stream.take(2),
        Stream.runCollect,
      );
      expect([...entries]).toEqual([
        { _tag: "Link", link: { _tag: "Desk", minutes: 10 } },
        { _tag: "Document" },
      ]);
      expect(reads).toBe(1);
    }).pipe(Effect.scoped, Effect.provide(device));
  });
});

interface Options {
  readonly status?: "signed_in" | "signed_out" | "no_server" | "offline";
  readonly continued?: boolean;
}

function testLayer(options: Options = {}) {
  const selected: Array<StoryId> = [];
  const chosen: Array<null> = [];
  const api = Layer.succeed(AccountApi, {
    start: Effect.succeed(options.status ?? "signed_in"),
    account: Effect.succeed("1:reader"),
    signOut: Effect.void,
    origin: Effect.succeed("https://server.example.test"),
    query: (path, _args, result) => {
      if (path !== "sessions:getContinue") {
        return Effect.fail(
          new AccountApiError({
            reason: "failed",
            message: "Unexpected query",
          }),
        );
      }
      const reply = {
        ready: true,
        item:
          options.continued === true
            ? {
                article: { _id: "article-1", title: "The ferry" },
                scrollPercent: 20,
                remainingMinutes: 4,
                unitIndex: 2,
              }
            : null,
      };
      return Schema.decodeEffect(result)(reply).pipe(Effect.orDie);
    },
    mutation: () => Effect.die("Unexpected mutation"),
    action: () => Effect.die("Unexpected action"),
  });
  const library = Layer.mock(ReadingLibrary, {
    list: Effect.succeed({
      revision: StoreRevision.make(1),
      stories: [
        {
          id: FERRY,
          rank: 1,
          generation: StoryGeneration.make(1),
          title: "The Ferry at Dawn",
          url: "https://example.com/ferry",
          paragraphCount: 6,
          noteCount: 0,
          position: 0,
          finished: false,
          favorite: false,
          summary: "",
        },
      ],
    }),
  });
  const guest = Layer.succeed(GuestReadingHost, {
    changes: Stream.empty,
    select: (storyId) =>
      Effect.sync(() => {
        selected.push(storyId);
      }),
  });
  const uploads = Layer.succeed(DocumentUpload, {
    changes: Stream.empty,
    choose: Effect.sync(() => {
      chosen.push(null);
    }),
    cancel: Effect.void,
  });
  const router = NativeRouter.layer({
    routes: AppRoute,
    prefixes: ["lyrid-effect://"],
  }).pipe(Layer.provideMerge(TestDevice.layer("ios")));
  const services = Layer.mergeAll(
    api,
    library,
    guest,
    uploads,
    Query.layer(),
    Layer.succeed(Renderer.Refs, {
      lookup: <Node>() => Effect.succeed(Option.none<Node>()),
    }),
  );
  const layer = ApplyEntry.layer.pipe(
    Layer.provideMerge(router),
    Layer.provideMerge(services),
  );
  return { layer, selected, chosen };
}

function apply(entry: Entry, options: Options = {}) {
  const platform = testLayer(options);
  const program = Effect.gen(function* () {
    const run = yield* ApplyEntry;
    const router = yield* Router.Router;
    yield* run({ entry });
    const route = yield* Router.currentRoute(AppRoute);
    return {
      url: router.location().url,
      route,
      selected: platform.selected,
      chosen: platform.chosen.length,
    };
  }).pipe(Effect.provide(platform.layer), Effect.scoped);
  return program;
}

describe("ApplyEntry", () => {
  it.effect("opens the desk with the requested reading time", () =>
    Effect.gen(function* () {
      const result = yield* apply(link("lyrid-effect://desk?minutes=10"));
      expect(result.route).toMatchObject({
        _tag: "Runtime",
        search: { minutes: 10 },
      });
    }),
  );

  it.effect("opens articles, resume, and listen routes", () =>
    Effect.gen(function* () {
      const article = yield* apply(link("lyrid-effect://read/book?p=2&unit=1"));
      expect(article.route).toMatchObject({
        _tag: "Article",
        params: { articleId: "book" },
        search: { paragraph: 2, unit: 1 },
      });
      const resume = yield* apply(link("lyrid-effect://listen"), {
        continued: true,
      });
      expect(resume.route).toMatchObject({
        _tag: "ArticleListen",
        params: { articleId: "article-1" },
      });
      const listen = yield* apply(link("lyrid-effect://listen/other"));
      expect(listen.route).toMatchObject({
        _tag: "ArticleListen",
        params: { articleId: "other" },
      });
    }),
  );

  it.effect(
    "routes PDF quick actions through sign-in or the document picker",
    () =>
      Effect.gen(function* () {
        const signedIn = yield* apply(link("lyrid-effect://pdf"));
        expect(signedIn.chosen).toBe(1);
        const signedOut = yield* apply(link("lyrid-effect://pdf"), {
          status: "signed_out",
        });
        expect(signedOut.route._tag).toBe("SignIn");
        expect(signedOut.chosen).toBe(0);
        const noServer = yield* apply(link("lyrid-effect://pdf"), {
          status: "no_server",
        });
        expect(noServer.route._tag).toBe("Server");
      }),
  );

  it.effect(
    "opens a saved guest story, a local article id, and starts document imports",
    () =>
      Effect.gen(function* () {
        const saved = yield* apply(
          link(
            "lyrid-effect://saved?url=http%3A%2F%2Fexample.com%3A80%2Fferry",
          ),
        );
        expect(saved.route._tag).toBe("GuestReader");
        expect(saved.selected).toEqual([FERRY]);
        const local = yield* apply(link(`lyrid-effect://article/${FERRY}`));
        expect(local.route._tag).toBe("GuestReader");
        expect(local.selected).toEqual([FERRY]);
        const opened = yield* apply({ _tag: "Document" });
        expect(opened.route._tag).toBe("Runtime");
        expect(opened.chosen).toBe(1);
      }),
  );
});
