import { Native, NativeRouter } from "@effect/ui-native";
import { TestDevice } from "@effect/ui-native/testing";
import { expect, it } from "@effect/vitest";
import { Effect, Layer, Option, Redacted, Schema, Stream } from "effect";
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
import { AskScreen } from "../src/features/ask/AskScreen";
import { ArticleReflectScreen } from "../src/features/article/ArticleReflectScreen";
import {
  decodePostStreamEvent,
  postSiteEndpoint,
} from "../src/features/ask/AskTransport";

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
  origin: Effect.succeed("https://server.example.test"),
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

type StreamBridge = {
  readonly device: Native.Device;
  readonly emit: (payload: unknown) => void;
  readonly started: Array<{
    readonly requestId: string;
    readonly url: string;
    readonly headers: Readonly<Record<string, string>>;
    readonly body: string;
    readonly maxBytes: number;
  }>;
  readonly cancelled: Array<string>;
};

const streamingBridge = (): StreamBridge => {
  const started: StreamBridge["started"][number][] = [];
  const cancelled: string[] = [];
  let emit: (payload: unknown) => void = () => {};
  let listener: ((payload: unknown) => void) | undefined;
  const native = {
    startRequest(
      requestId: string,
      url: string,
      headers: Readonly<Record<string, string>>,
      body: string,
      maxBytes: number,
    ) {
      started.push({ requestId, url, headers, body, maxBytes });
    },
    cancelRequest(requestId: string) {
      cancelled.push(requestId);
    },
    addListener() {},
    removeListeners() {},
  };
  const device: Native.Device = {
    os: "ios",
    module: (name) => (name === "LyridPostStream" ? native : undefined),
    on: (event, next) => {
      if (event !== "lyridPostStreamEvent") return () => {};
      listener = next;
      return () => {
        if (listener === next) listener = undefined;
      };
    },
    blur() {},
    color: (value) => value,
  };
  emit = (payload) => listener?.(payload);
  return { device, emit, started, cancelled };
};

const libraryApi = () =>
  api(
    (path) => {
      if (path === "companionThreads:listKeptPreviews") {
        return { page: [], isDone: true, continueCursor: "" };
      }
      if (path === "citedArticles:byIds") return [];
      if (path === "articles:getById") return { _id: "a", title: "Title" };
      if (path === "companionThreads:listByArticle") return [];
      if (path === "summaries:getByArticle") return null;
      return null;
    },
    () => "saved",
  );

const streamEvent = (
  requestId: string,
  kind: string,
  extra: Record<string, unknown> = {},
) => ({ version: 1, requestId, kind, ...extra });

const flush = () =>
  Effect.gen(function* () {
    yield* Effect.promise(
      () => new Promise<void>((resolve) => setTimeout(resolve, 0)),
    );
    yield* TestHost.settle;
  });

it.effect("decodes native stream events and rejects unknown shapes", () =>
  Effect.sync(() => {
    expect(
      Option.isSome(
        decodePostStreamEvent({
          version: 1,
          requestId: "r",
          kind: "chunk",
          text: "hi",
        }),
      ),
    ).toBe(true);
    expect(
      Option.isNone(
        decodePostStreamEvent({
          version: 2,
          requestId: "r",
          kind: "chunk",
          text: "hi",
        }),
      ),
    ).toBe(true);
    expect(
      Option.isNone(
        decodePostStreamEvent({
          version: 1,
          requestId: "r",
          kind: "error",
          code: "other",
        }),
      ),
    ).toBe(true);
  }),
);

it.effect(
  "shows a streamed library answer and stops without keeping it",
  () => {
    const bridge = streamingBridge();
    const hostDevice = Layer.succeed(Native.Device, bridge.device);
    return Effect.gen(function* () {
      const host = yield* signedInHost;
      yield* Effect.gen(function* () {
        const play = yield* Play.make(AskScreen, { canGoBack: false });
        yield* TestHost.settle;
        yield* play.fire(Locator.testId("ask-library-input"), "input", {
          value: "Find?",
        });
        yield* play.fire(button("Ask"), "press");
        yield* flush();
        yield* play
          .expect(Locator.text("Looking through your library"))
          .toExist();
        const request = bridge.started[0];
        expect(request?.headers["Authorization"]).toBe("Bearer t");
        expect(request?.body).toContain("Find?");
        bridge.emit(
          streamEvent(request?.requestId ?? "", "response", {
            status: 200,
            headers: { "x-companion-model": "m" },
          }),
        );
        bridge.emit(
          streamEvent(request?.requestId ?? "", "chunk", {
            text: "First half. ",
          }),
        );
        yield* flush();
        expect(play.root.model()?.streamingAnswer).toBe("First half. ");
        yield* play.expect(Locator.text("First half.")).toExist();
        bridge.emit(
          streamEvent(request?.requestId ?? "", "chunk", { text: "Second." }),
        );
        bridge.emit(streamEvent(request?.requestId ?? "", "complete"));
        yield* flush();
        expect(play.root.model()?.streamingAnswer).toBeNull();
        expect(play.root.model()?.exchanges[0]?.answer).toBe(
          "First half. Second.",
        );
        expect(play.root.model()?.asking).toBe(false);

        yield* play.fire(Locator.testId("ask-library-input"), "input", {
          value: "Stop?",
        });
        yield* play.fire(button("Ask"), "press");
        yield* flush();
        const second = bridge.started[1];
        bridge.emit(
          streamEvent(second?.requestId ?? "", "response", {
            status: 200,
            headers: {},
          }),
        );
        bridge.emit(
          streamEvent(second?.requestId ?? "", "chunk", { text: "Partial" }),
        );
        yield* flush();
        yield* play.fire(button("Stop"), "press");
        yield* flush();
        expect(bridge.cancelled).toEqual([second?.requestId]);
        expect(play.root.model()?.streamingAnswer).toBeNull();
        expect(play.root.model()?.draft).toBe("Stop?");
        expect(play.root.model()?.exchanges).toHaveLength(1);
      }).pipe(
        Effect.provide(
          Layer.mergeAll(platform(libraryApi()), host, hostDevice),
        ),
      );
    }).pipe(Effect.scoped);
  },
);

it.effect(
  "streams an article answer, saves it and reports an interruption",
  () => {
    const bridge = streamingBridge();
    const hostDevice = Layer.succeed(Native.Device, bridge.device);
    const kept: Array<Args> = [];
    const articleApi = api(
      (path) => {
        if (path === "articles:getById") return { _id: "a", title: "Title" };
        if (path === "summaries:getByArticle") return null;
        if (path === "companionThreads:listByArticle") return [];
        return null;
      },
      (path, args) => {
        kept.push({ path, ...args });
        return "saved-1";
      },
    );
    return Effect.gen(function* () {
      const host = yield* signedInHost;
      yield* Effect.gen(function* () {
        const play = yield* asking("none");
        yield* play.fire(Locator.testId("article-ask-input"), "input", {
          value: "Why?",
        });
        yield* play.fire(button("Ask"), "press");
        yield* flush();
        const request = bridge.started[0];
        bridge.emit(
          streamEvent(request?.requestId ?? "", "response", {
            status: 200,
            headers: { "x-companion-model": "m" },
          }),
        );
        bridge.emit(
          streamEvent(request?.requestId ?? "", "chunk", { text: "Because " }),
        );
        yield* flush();
        expect(play.root.model()?.streamingAnswer).toBe("Because ");
        bridge.emit(
          streamEvent(request?.requestId ?? "", "chunk", { text: "so." }),
        );
        bridge.emit(streamEvent(request?.requestId ?? "", "complete"));
        yield* flush();
        expect(kept[0]).toMatchObject({
          path: "companionThreads:keep",
          model: "m",
          turns: [{ role: "assistant", content: "Because so." }],
        });
        expect(play.root.model()?.threads[0]?._id).toBe("saved-1");
        expect(play.root.model()?.streamingAnswer).toBeNull();

        yield* play.fire(Locator.testId("article-ask-input"), "input", {
          value: "Break?",
        });
        yield* play.fire(button("Ask"), "press");
        yield* flush();
        const failing = bridge.started[1];
        bridge.emit(
          streamEvent(failing?.requestId ?? "", "response", {
            status: 200,
            headers: {},
          }),
        );
        bridge.emit(
          streamEvent(failing?.requestId ?? "", "chunk", { text: "Half." }),
        );
        bridge.emit(
          streamEvent(failing?.requestId ?? "", "error", { code: "network" }),
        );
        yield* flush();
        expect(play.root.model()?.askProblem).toBe(
          "The answer stopped partway through. Try again.",
        );
        expect(play.root.model()?.streamingAnswer).toBeNull();
        expect(kept).toHaveLength(1);
      }).pipe(
        Effect.provide(Layer.mergeAll(platform(articleApi), host, hostDevice)),
      );
    }).pipe(Effect.scoped);
  },
);

it.effect("streams a follow-up, updates its thread and stops another", () => {
  const bridge = streamingBridge();
  const hostDevice = Layer.succeed(Native.Device, bridge.device);
  const updated: Array<Args> = [];
  const threadApi = api(
    (path) => {
      if (path === "articles:getById") return { _id: "a", title: "Title" };
      if (path === "summaries:getByArticle") return null;
      if (path === "companionThreads:listByArticle") {
        return [
          {
            _id: "held",
            mode: "ask",
            selection: "",
            question: "Question",
            turns: turns(60),
            updatedAt: 1,
          },
        ];
      }
      return null;
    },
    (path, args) => {
      updated.push({ path, ...args });
      return null;
    },
  );
  return Effect.gen(function* () {
    const host = yield* signedInHost;
    yield* Effect.gen(function* () {
      const play = yield* asking("held");
      yield* play.fire(Locator.testId("followup-held"), "input", {
        value: "More?",
      });
      yield* play.fire(button("Ask follow-up"), "press");
      yield* flush();
      const request = bridge.started[0];
      expect(request?.body).toContain("More?");
      bridge.emit(
        streamEvent(request?.requestId ?? "", "response", {
          status: 200,
          headers: { "x-companion-model": "m" },
        }),
      );
      bridge.emit(
        streamEvent(request?.requestId ?? "", "chunk", { text: "Because " }),
      );
      yield* flush();
      expect(play.root.model()?.streamingFollowUp).toBe("Because ");
      bridge.emit(
        streamEvent(request?.requestId ?? "", "chunk", { text: "yes." }),
      );
      bridge.emit(streamEvent(request?.requestId ?? "", "complete"));
      yield* flush();
      expect(updated[0]).toMatchObject({
        path: "companionThreads:updateTurns",
        model: "m",
      });
      expect(play.root.model()?.streamingFollowUp).toBeNull();
      expect(play.root.model()?.threads[0]?.turns.length).toBe(62);

      yield* play.fire(Locator.testId("followup-held"), "input", {
        value: "Again?",
      });
      yield* play.fire(button("Ask follow-up"), "press");
      yield* flush();
      const second = bridge.started[1];
      bridge.emit(
        streamEvent(second?.requestId ?? "", "response", {
          status: 200,
          headers: {},
        }),
      );
      bridge.emit(
        streamEvent(second?.requestId ?? "", "chunk", { text: "Part" }),
      );
      yield* flush();
      yield* play.fire(button("Stop follow-up"), "press");
      yield* flush();
      expect(bridge.cancelled).toEqual([second?.requestId]);
      expect(updated).toHaveLength(1);
      expect(play.root.model()?.followUpDraft).toBe("Again?");
      expect(play.root.model()?.streamingFollowUp).toBeNull();
    }).pipe(
      Effect.provide(Layer.mergeAll(platform(threadApi), host, hostDevice)),
    );
  }).pipe(Effect.scoped);
});
