import { Native } from "@effect/ui-native";
import { TestDevice } from "@effect/ui-native/testing";
import { expect, it } from "@effect/vitest";
import { Effect, Layer, Option, Redacted, Schema, Stream } from "effect";
import { Query, Renderer } from "effect/ui";
import { TestHost } from "effect/ui/testing";
import { AccountApi, AccountApiError } from "../src/account/AccountApi";
import { AccountSessionHost } from "../src/app/AccountSessionHost";
import {
  AccountScope,
  type AuthState,
  sessionHandleFor,
} from "../src/auth/AuthModels";
import { AuthSession } from "../src/auth/AuthSession";
import {
  parseMobileServerConfig,
  type DiscoveredServer,
} from "../src/discovery/MobileServerConfig";
import { parseServerOrigin } from "../src/discovery/ServerOrigin";
import {
  ACCOUNT_VOICE_ID,
  ControlNarrator,
  ListenCommandsLive,
  NarratorRequest,
  OpenListening,
} from "../src/playback/ListenCommands";

const reply = <A>(result: Schema.ConstraintDecoder<A>, value: unknown) =>
  Schema.decodeUnknownEffect(result)(value).pipe(Effect.orDie);

const server = Effect.gen(function* () {
  const origin = yield* parseServerOrigin("https://server.example.test");
  return yield* parseMobileServerConfig(origin, {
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
});

const accountHost = (discovered: DiscoveredServer) =>
  Effect.gen(function* () {
    const scope = yield* Schema.decodeEffect(AccountScope)({
      serverOrigin: discovered.serverOrigin,
      sessionHandle: sessionHandleFor(discovered),
      authUserId: "user",
      readerId: "reader",
      sessionId: "session",
      isOwner: false,
      epoch: 1,
    }).pipe(Effect.orDie);
    const state: AuthState = {
      _tag: "Authenticated",
      server: discovered,
      scope,
    };
    const session = yield* AuthSession.pipe(
      Effect.provide(
        Layer.mock(AuthSession, {
          acquireToken: () =>
            Effect.succeed({
              token: Redacted.make("secret-token"),
              scope,
              expiresAtMs: 1,
            }),
          currentState: Effect.succeed(state),
          invalidateToken: () => Effect.void,
        }),
      ),
    );
    return Layer.mock(AccountSessionHost, {
      currentBinding: Effect.succeedSome({
        id: 1,
        serverOrigin: Redacted.make(discovered.serverOrigin),
        isDefaultServer: false,
      }),
      sessionFor: () => Effect.succeed(session),
      changes: Stream.empty,
    });
  });

const api = (
  query: (path: string, result: Schema.ConstraintDecoder<unknown>) => unknown,
): typeof AccountApi.Service => ({
  start: Effect.succeed("signed_in"),
  account: Effect.succeed("1:reader"),
  signOut: Effect.die("Unexpected sign out"),
  origin: Effect.succeed("https://server.example.test"),
  query: (path, _args, result) => {
    const value = query(path, result);
    return value instanceof AccountApiError
      ? Effect.fail(value)
      : reply(result, value);
  },
  mutation: () => Effect.die("Unexpected mutation"),
  action: () => Effect.die("Unexpected action"),
});

const device = (speech: object) =>
  Layer.effect(
    Native.Device,
    Effect.map(Native.Device, (base): Native.Device => ({
      os: base.os,
      on: base.on,
      blur: base.blur,
      color: base.color,
      module: (name): unknown =>
        name === "LyridNarrator" ? speech : base.module(name),
    })),
  ).pipe(Layer.provideMerge(TestDevice.layer("ios")));

const requestText = (value: unknown) => {
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }
  return "";
};

const framework = () =>
  Layer.mergeAll(
    TestHost.layer(),
    Query.layer(),
    Layer.succeed(Renderer.Refs, {
      lookup: <Node>() => Effect.succeed(Option.none<Node>()),
    }),
  );

const speaking = (initialVoice = "") => {
  const sent: Array<Record<string, unknown>> = [];
  let revision = 0;
  let playback = {
    revision,
    articleId: "",
    index: 0,
    playing: false,
    rate: 1,
    voice: initialVoice,
    problem: "",
  };
  const speech = {
    send: (request: Record<string, unknown>) => {
      sent.push(request);
      revision += 1;
      playback = {
        ...playback,
        revision,
        articleId:
          request["action"] === "load"
            ? requestText(request["articleId"])
            : playback.articleId,
        voice:
          request["action"] === "voice"
            ? requestText(request["voice"])
            : playback.voice,
      };
      return Promise.resolve(playback);
    },
    watch: () => Promise.resolve(playback),
    voices: () =>
      Promise.resolve([
        { id: "com.apple.voice", name: "Voice", detail: "English" },
      ]),
  };
  return { sent, speech };
};

const article = {
  title: "Harbour",
  author: "Ada",
  content: "First line.\n\nSecond line.",
  contentHtml: "",
};

const catalogue = {
  selected: "heart",
  voices: [
    {
      id: "heart",
      name: "Kokoro Heart",
      character: "Warm",
      provider: "OpenRouter",
      available: true,
    },
  ],
};

const runOpen = (
  discovered: DiscoveredServer,
  speech: object,
  options?: {
    readonly catalogueFails?: boolean;
  },
) =>
  Effect.gen(function* () {
    const host = yield* accountHost(discovered);
    const apiLayer = Layer.succeed(
      AccountApi,
      api((path) => {
        if (path === "readerBootstrap:get") return { article };
        if (path === "userSettings:getSpeechVoice") {
          return options?.catalogueFails === true
            ? new AccountApiError({ reason: "offline", message: "Offline" })
            : catalogue;
        }
        return new AccountApiError({
          reason: "failed",
          message: "Unexpected query",
        });
      }),
    );
    const services = Layer.mergeAll(
      apiLayer,
      host,
      device(speech),
      framework(),
    );
    const commands = ListenCommandsLive.pipe(Layer.provideMerge(services));
    return yield* Effect.gen(function* () {
      const open = yield* OpenListening;
      return yield* open({ articleId: "a" });
    }).pipe(Effect.provide(commands), Effect.scoped);
  });

it.effect(
  "offers the account voice beside device voices and passes its session to playback",
  () =>
    Effect.gen(function* () {
      const discovered = yield* server;
      const { sent, speech } = speaking();
      const result = yield* runOpen(discovered, speech);
      expect(result._tag).toBe("Opened");
      if (result._tag !== "Opened") return;
      expect(result.voices).toEqual([
        { id: "com.apple.voice", name: "Voice", detail: "English" },
        {
          id: ACCOUNT_VOICE_ID,
          name: "Kokoro Heart",
          detail: "OpenRouter · Account voice",
        },
      ]);
      expect(sent[0]).toEqual({
        action: "load",
        articleId: "a",
        title: "Harbour",
        source: "Ada",
        paragraphs: ["First line.", "Second line."],
        account: {
          owner: "1:reader",
          convexUrl: "https://synthetic.convex.cloud",
          token: "secret-token",
          voiceId: "heart",
        },
      });
      expect(JSON.stringify(result)).not.toContain("secret-token");
    }),
);

it.effect(
  "keeps device listening when the account voice cannot be prepared",
  () =>
    Effect.gen(function* () {
      const discovered = yield* server;
      const { sent, speech } = speaking();
      const result = yield* runOpen(discovered, speech, {
        catalogueFails: true,
      });
      expect(result._tag).toBe("Opened");
      if (result._tag !== "Opened") return;
      expect(result.voices).toEqual([
        { id: "com.apple.voice", name: "Voice", detail: "English" },
      ]);
      expect(Object.hasOwn(sent[0] ?? {}, "account")).toBe(false);
    }),
);

it.effect(
  "routes voice, seek, rate and pause controls through the native narrator",
  () =>
    Effect.gen(function* () {
      const discovered = yield* server;
      const { sent, speech } = speaking();
      const host = yield* accountHost(discovered);
      const apiLayer = Layer.succeed(
        AccountApi,
        api((path) => (path === "readerBootstrap:get" ? { article } : {})),
      );
      const program = Effect.gen(function* () {
        const control = yield* ControlNarrator;
        const changed = yield* control({
          request: NarratorRequest.voice({ voice: ACCOUNT_VOICE_ID }),
        });
        yield* control({ request: NarratorRequest.pause() });
        yield* control({
          request: NarratorRequest.seek({ index: 1, play: true }),
        });
        yield* control({ request: NarratorRequest.rate({ rate: 1.5 }) });
        return changed;
      });
      const services = Layer.mergeAll(
        apiLayer,
        host,
        device(speech),
        framework(),
      );
      const commands = ListenCommandsLive.pipe(Layer.provideMerge(services));
      const result = yield* program.pipe(
        Effect.provide(commands),
        Effect.scoped,
      );
      expect(result._tag).toBe("Changed");
      if (result._tag === "Changed") {
        expect(result.playback.voice).toBe(ACCOUNT_VOICE_ID);
      }
      expect(sent).toEqual([
        { action: "voice", voice: ACCOUNT_VOICE_ID },
        { action: "pause" },
        { action: "seek", index: 1, play: true },
        { action: "rate", rate: 1.5 },
      ]);
    }),
);
