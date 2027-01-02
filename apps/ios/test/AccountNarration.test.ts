import { Native } from "@effect/ui-native";
import { expect, it } from "@effect/vitest";
import { Effect, Layer, Redacted, Schema, Stream } from "effect";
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
  accountNarrationRequest,
  prepareAccountNarration,
} from "../src/playback/AccountNarration";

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

const scopeFor = (discovered: DiscoveredServer) =>
  Schema.decodeEffect(AccountScope)({
    serverOrigin: discovered.serverOrigin,
    sessionHandle: sessionHandleFor(discovered),
    authUserId: "user",
    readerId: "reader",
    sessionId: "session",
    isOwner: false,
    epoch: 1,
  }).pipe(Effect.orDie);

const layers = (discovered: DiscoveredServer, token = "jwt-1") =>
  Effect.gen(function* () {
    const scope = yield* scopeFor(discovered);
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
              token: Redacted.make(token),
              scope,
              expiresAtMs: 1,
            }),
          currentState: Effect.succeed(state),
          invalidateToken: () => Effect.void,
        }),
      ),
    );
    const host = Layer.mock(AccountSessionHost, {
      currentBinding: Effect.succeedSome({
        id: 1,
        serverOrigin: Redacted.make(discovered.serverOrigin),
        isDefaultServer: false,
      }),
      sessionFor: () => Effect.succeed(session),
      changes: Stream.empty,
    });
    return host;
  });

const api = (
  account: () => string | null,
  catalogue: () => unknown,
): typeof AccountApi.Service => ({
  start: Effect.succeed("signed_in"),
  account: Effect.sync(account),
  signOut: Effect.die("Unexpected sign out"),
  origin: Effect.succeed("https://server.example.test"),
  query: (path, _args, result) => {
    if (path !== "userSettings:getSpeechVoice") {
      return Effect.die("Unexpected query");
    }
    const found = catalogue();
    return typeof found === "object" && found !== null
      ? reply(result, found)
      : Effect.fail(
          new AccountApiError({ reason: "offline", message: "Offline" }),
        );
  },
  mutation: () => Effect.die("Unexpected mutation"),
  action: () => Effect.die("Unexpected action"),
});

const catalogue = (available = true) => ({
  selected: "heart",
  voices: [
    {
      id: "heart",
      name: "Kokoro Heart",
      character: "Warm",
      provider: "OpenRouter",
      available,
    },
  ],
});

it.effect(
  "prepares an account voice and its private playback configuration",
  () =>
    Effect.gen(function* () {
      const discovered = yield* server;
      const host = yield* layers(discovered, "jwt-fresh");
      const result = yield* prepareAccountNarration(
        api(
          () => "1:reader",
          () => catalogue(),
        ),
      ).pipe(
        Effect.provide(host),
        Effect.provideService(Native.Device, {
          os: "ios",
          module: () => undefined,
          on: () => () => {},
          blur() {},
          color: (value) => value,
        }),
      );
      expect(result).toEqual({
        account: "1:reader",
        owner: "1:reader",
        convexUrl: "https://synthetic.convex.cloud",
        token: "jwt-fresh",
        voiceId: "heart",
        entry: {
          id: ACCOUNT_VOICE_ID,
          name: "Kokoro Heart",
          detail: "OpenRouter · Account voice",
        },
      });
      expect(result && accountNarrationRequest(result)).toEqual({
        owner: "1:reader",
        convexUrl: "https://synthetic.convex.cloud",
        token: "jwt-fresh",
        voiceId: "heart",
      });
    }),
);

it.effect("does not offer an unavailable or signed-out account voice", () =>
  Effect.gen(function* () {
    const discovered = yield* server;
    const host = yield* layers(discovered);
    const read = (account: () => string | null, found: () => unknown) =>
      prepareAccountNarration(api(account, found)).pipe(
        Effect.provide(host),
        Effect.provideService(Native.Device, {
          os: "ios",
          module: () => undefined,
          on: () => () => {},
          blur() {},
          color: (value) => value,
        }),
      );
    expect(
      yield* read(
        () => null,
        () => catalogue(),
      ),
    ).toBeNull();
    expect(
      yield* read(
        () => "1:reader",
        () => catalogue(false),
      ),
    ).toBeNull();
    expect(
      yield* read(
        () => "1:reader",
        () => undefined,
      ),
    ).toBeNull();
  }),
);

it.effect("drops the account voice when the account changes mid-read", () =>
  Effect.gen(function* () {
    const discovered = yield* server;
    const host = yield* layers(discovered);
    let reads = 0;
    const result = yield* prepareAccountNarration(
      api(
        () => {
          reads += 1;
          return reads === 1 ? "1:reader" : "2:other";
        },
        () => catalogue(),
      ),
    ).pipe(
      Effect.provide(host),
      Effect.provideService(Native.Device, {
        os: "ios",
        module: () => undefined,
        on: () => () => {},
        blur() {},
        color: (value) => value,
      }),
    );
    expect(result).toBeNull();
  }),
);

it.effect("omits the account voice without an active session binding", () =>
  Effect.gen(function* () {
    const result = yield* prepareAccountNarration(
      api(
        () => "1:reader",
        () => catalogue(),
      ),
    ).pipe(
      Effect.provideService(Native.Device, {
        os: "ios",
        module: () => undefined,
        on: () => () => {},
        blur() {},
        color: (value) => value,
      }),
    );
    expect(result).toBeNull();
  }),
);
