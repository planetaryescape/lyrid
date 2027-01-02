import { Native, NativeRouter } from "@effect/ui-native";
import { TestDevice } from "@effect/ui-native/testing";
import { expect, it } from "@effect/vitest";
import { Effect, Layer, Redacted, Schema, Stream } from "effect";
import { Locator, Play, TestHost } from "effect/ui/testing";
import { AccountApi } from "../src/account/AccountApi";
import { AccountSessionHost } from "../src/app/AccountSessionHost";
import { AppRoute } from "../src/app/Routes";
import { AccountScope, type AuthState } from "../src/auth/AuthModels";
import { AuthSession } from "../src/auth/AuthSession";
import { parseMobileServerConfig } from "../src/discovery/MobileServerConfig";
import { parseServerOrigin } from "../src/discovery/ServerOrigin";
import { ArticleAskScreen } from "../src/features/article/ArticleAskScreen";
import { ArticleMarginScreen } from "../src/features/article/ArticleMarginScreen";
import { ArticleReflectScreen } from "../src/features/article/ArticleReflectScreen";
import { postSiteEndpoint } from "../src/features/ask/AskTransport";

type Args = Readonly<Record<string, unknown>>;

const unused = () => Effect.die("Unexpected account call");

const reply = <A>(result: Schema.ConstraintDecoder<A>, value: unknown) =>
  Schema.decodeUnknownEffect(result)(value).pipe(Effect.orDie);

const platform = (api: typeof AccountApi.Service) =>
  Layer.mergeAll(
    TestHost.layer(),
    TestDevice.layer("ios"),
    NativeRouter.layer({ routes: AppRoute, prefixes: ["lyrid-effect://"] }),
    Layer.succeed(AccountApi, api),
  );

const api = (
  query: (path: string, args: Args) => unknown,
  mutation: (path: string, args: Args) => unknown,
): typeof AccountApi.Service => ({
  start: Effect.succeed("signed_in"),
  account: Effect.succeed("reader"),
  signOut: unused(),
  origin: unused(),
  query: (path, args, result) => reply(result, query(path, args)),
  mutation: (path, args, result) => reply(result, mutation(path, args)),
  action: unused,
});

const button = (label: string) =>
  Locator.make(`button "${label}"`, (root) =>
    Locator.elements(root).filter(
      (node) =>
        node.props?.label === label || node.props?.accessibilityLabel === label,
    ),
  );

const newNote = Locator.make("new note text", (root) =>
  Locator.elements(root).filter(
    (node) => node.props?.accessibilityLabel === "New note text",
  ),
);

it.effect("keeps a book's margin and note drafts to their own passage", () => {
  const asked: Array<Args> = [];
  const highlight = (id: string) => ({
    _id: id,
    kind: "highlight",
    text: `passage ${id}`,
    createdAt: 1,
    unitIndex: 4,
  });
  const margin = api(
    (path, args) => {
      if (path.endsWith(":listByArticle")) asked.push({ path, ...args });
      if (path === "highlights:listByArticle") {
        return [highlight("one"), highlight("two")];
      }
      return path === "articleMetadata:headers" ? [] : [];
    },
    () => null,
  );

  return Effect.gen(function* () {
    const play = yield* Play.make(ArticleMarginScreen, {
      articleId: "book",
      unit: 4,
      canGoBack: false,
      active: true,
    });
    yield* TestHost.settle;
    expect(asked.map((args) => args.unitIndex)).toEqual([4, 4, 4]);

    const addNote = (at: number) =>
      Locator.make(`add note ${at}`, (root) =>
        Locator.elements(root)
          .filter((node) => node.props?.accessibilityLabel === "Add note")
          .slice(at, at + 1),
      );
    const draft = () => play.root.get(newNote).props?.value;
    yield* play.fire(addNote(0), "press");
    yield* play.fire(newNote, "input", { value: "about one" });
    yield* play.fire(addNote(1), "press");
    expect(draft()).toBe("");
    yield* play.fire(addNote(0), "press");
    expect(draft()).toBe("about one");
  }).pipe(Effect.provide(platform(margin)), Effect.scoped);
});

it.effect("merges reflection writing saved elsewhere", () => {
  const sent: Array<Args> = [];
  let answer = "Old answer";
  let impression = { _id: "i", tags: ["Useful"], note: "Old note" };
  const reflect = api(
    (path) => {
      if (path === "articles:getById") return { _id: "a", title: "Title" };
      if (path === "impressions:getByArticle") return impression;
      return {
        _id: "r",
        strongestPoint: "s",
        weakestAssumption: "w",
        credibleCounterview: "c",
        questionForYou: "q",
        userResponse: answer,
      };
    },
    (path, args) => {
      sent.push({ path, ...args });
      return null;
    },
  );

  return Effect.gen(function* () {
    const play = yield* Play.make(ArticleReflectScreen, {
      articleId: "a",
      canGoBack: false,
    });
    yield* TestHost.settle;
    answer = "From the web";
    impression = { _id: "i", tags: ["Too long"], note: "Web note" };

    yield* play.fire(Locator.testId("reflection-answer-input"), "input", {
      value: "From the phone",
    });
    yield* play.fire(button("Save answer"), "press");
    yield* play.fire(button("Disagree"), "press");
    yield* TestHost.settle;

    expect(sent).toEqual([
      {
        path: "reflections:saveResponse",
        reflectionId: "r",
        userResponse: "From the web\n\nFrom the phone",
      },
      {
        path: "impressions:save",
        articleId: "a",
        tags: ["Too long", "Disagree"],
      },
    ]);
  }).pipe(Effect.provide(platform(reflect)), Effect.scoped);
});

const posting = (send: () => Promise<unknown>, cancel: () => void = () => {}) =>
  Layer.succeed(Native.Device, {
    os: "ios",
    module: (name) => (name === "LyridPost" ? { send, cancel } : undefined),
    on: () => () => {},
    blur() {},
    color: (value) => value,
  });

const signedInHost = Effect.gen(function* () {
  const origin = yield* parseServerOrigin("https://server.example.test");
  const server = yield* parseMobileServerConfig(origin, {
    version: 1,
    authBaseUrl: `${origin}/api/auth`,
    convexUrl: "https://synthetic.convex.cloud",
    convexSiteUrl: "https://synthetic.convex.site",
    capabilities: {
      password: true,
      passkey: true,
      twoFactor: true,
      browserPasskeySignIn: false,
      convexJwt: true,
      mobileProtocolVersions: [1],
    },
  });
  const scope = yield* Schema.decodeEffect(AccountScope)({
    serverOrigin: origin,
    sessionHandle: "handle",
    authUserId: "user",
    readerId: "reader",
    sessionId: "session",
    isOwner: false,
    epoch: 1,
  });
  const state: AuthState = {
    _tag: "SignedOut",
    server,
    epoch: scope.epoch,
    reason: "initial",
  };
  const session = yield* AuthSession.pipe(
    Effect.provide(
      Layer.mock(AuthSession, {
        acquireToken: () =>
          Effect.succeed({
            token: Redacted.make("t"),
            scope,
            expiresAtMs: 0,
          }),
        currentState: Effect.succeed(state),
        invalidateToken: () => Effect.die("Signed the reader out"),
      }),
    ),
  );
  const host = Layer.mock(AccountSessionHost, {
    currentBinding: Effect.succeedSome({
      id: 1,
      serverOrigin: Redacted.make(origin),
      isDefaultServer: false,
    }),
    sessionFor: () => Effect.succeed(session),
    changes: Stream.empty,
  });
  return host;
});

it.effect("does not repeat paid work after a provider's 401", () => {
  let posts = 0;
  const device = posting(() => {
    posts += 1;
    return Promise.resolve({
      status: 401,
      headers: {},
      body: "Your key was rejected.",
    });
  });
  return Effect.gen(function* () {
    const host = yield* signedInHost;
    const error = yield* postSiteEndpoint("/api/library", {}).pipe(
      Effect.provide(Layer.merge(device, host)),
      Effect.flip,
    );
    expect(error.message).toBe("Your key was rejected.");
    expect(posts).toBe(1);
  });
});

const turns = (count: number) =>
  Array.from({ length: count }, (_, at) => ({
    role: at % 2 === 0 ? "user" : "assistant",
    content: `turn ${at}`,
  }));

const conversations = (kept: Array<string>) =>
  api(
    (path) => {
      if (path === "articles:getById") return { _id: "a", title: "Title" };
      if (path === "summaries:getByArticle") return null;
      return [62, 64].map((count) => ({
        _id: `held-${count}`,
        mode: "ask",
        selection: "",
        question: `${count} turns`,
        turns: turns(count),
        updatedAt: count === 62 ? 2 : 1,
      }));
    },
    (path) => {
      kept.push(path);
      return "saved";
    },
  );

const asking = (thread: string) =>
  Play.make(ArticleAskScreen, {
    articleId: "a",
    canGoBack: false,
    thread,
  }).pipe(Effect.tap(() => TestHost.settle));

it.effect("saves nothing after a question is stopped", () => {
  const kept: Array<string> = [];
  let answer: (reply: unknown) => void = () => {};
  let cancelled = 0;
  const device = posting(
    () =>
      new Promise((resolve) => {
        answer = resolve;
      }),
    () => {
      cancelled += 1;
    },
  );
  return Effect.gen(function* () {
    const host = yield* signedInHost;
    yield* Effect.gen(function* () {
      const play = yield* asking("held-62");
      yield* play.fire(Locator.testId("article-ask-input"), "input", {
        value: "Why?",
      });
      yield* play.fire(button("Ask"), "press");
      yield* TestHost.settle;
      yield* play.fire(button("Stop"), "press");
      yield* TestHost.settle;
      answer({ status: 200, headers: {}, body: "Because." });
      yield* TestHost.settle;
      expect(cancelled).toBe(1);
      expect(kept).toEqual([]);
      expect(play.root.model()?.draft).toBe("Why?");
    }).pipe(
      Effect.provide(
        Layer.mergeAll(platform(conversations(kept)), host, device),
      ),
    );
  }).pipe(Effect.scoped);
});

it.effect("opens the chosen conversation and stops it at 64 turns", () => {
  let posts = 0;
  const device = posting(() => {
    posts += 1;
    return Promise.resolve({ status: 200, headers: {}, body: "Yes." });
  });
  const follow = (thread: string) =>
    Effect.gen(function* () {
      const play = yield* asking(thread);
      expect(play.root.model()?.selectedThreadId).toBe(thread);
      yield* play.fire(Locator.testId(`followup-${thread}`), "input", {
        value: "More?",
      });
      yield* play.fire(button("Ask follow-up"), "press");
      yield* TestHost.settle;
      return play.root.model()?.followUpProblem;
    });
  return Effect.gen(function* () {
    const host = yield* signedInHost;
    yield* Effect.gen(function* () {
      expect(yield* follow("held-64")).toMatch(/full/);
      expect(posts).toBe(0);
      expect(yield* follow("held-62")).toBeNull();
      expect(posts).toBe(1);
      const missing = yield* asking("gone");
      expect(missing.root.model()?.selectedThreadId).toBe("held-62");
    }).pipe(
      Effect.provide(Layer.mergeAll(platform(conversations([])), host, device)),
    );
  }).pipe(Effect.scoped);
});
