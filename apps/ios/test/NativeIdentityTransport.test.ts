import { Native } from "@effect/ui-native";
import { describe, expect, it } from "@effect/vitest";
import {
  Deferred,
  Effect,
  Fiber,
  Layer,
  Option,
  Redacted,
  Schema,
} from "effect";
import { parseMobileServerConfig } from "../src/discovery/MobileServerConfig";
import { parseEnteredServerOrigin } from "../src/discovery/ServerOrigin";
import {
  NATIVE_IDENTITY_MODULE_NAME,
  NativeIdentityTransportLive,
} from "../src/identity/NativeIdentityTransport";
import {
  IdentityTransportError,
  MAX_IDENTITY_RESPONSE_BYTES,
  PrivateIdentityTransport,
  ReaderIdentity,
  ReaderIdentityLayer,
} from "../src/identity/ReaderIdentity";

const selectedServer = Effect.gen(function* () {
  const origin = yield* parseEnteredServerOrigin("http://127.0.0.1:3210");
  return yield* parseMobileServerConfig(origin, {
    version: 1,
    authBaseUrl: `${origin}/api/auth`,
    convexUrl: origin,
    convexSiteUrl: origin,
    capabilities: {
      password: true,
      passkey: true,
      twoFactor: true,
      browserPasskeySignIn: true,
      convexJwt: true,
      mobileProtocolVersions: [1],
    },
  });
});
const token = Redacted.make("synthetic-private-jwt");
const decodeBody = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      path: Schema.String,
      format: Schema.Literal("convex_encoded_json"),
      args: Schema.Array(Schema.Struct({})),
    }),
  ),
);

function deviceLayer(module: unknown, os = "ios") {
  return Layer.succeed(Native.Device, {
    os,
    module: (name) =>
      name === NATIVE_IDENTITY_MODULE_NAME ? module : undefined,
    on: () => () => {},
    blur() {},
    color: (value) => value,
  });
}

const transportLayer = (module: unknown, os = "ios") =>
  NativeIdentityTransportLive.pipe(Layer.provide(deviceLayer(module, os)));
const identityLayer = (module: unknown) =>
  ReaderIdentityLayer.pipe(Layer.provide(transportLayer(module)));

describe("native private identity transport", () => {
  it.effect(
    "carries the pinned SDK queries without changing their protocol",
    () => {
      const paths: Array<string> = [];
      return Effect.gen(function* () {
        const identity = yield* ReaderIdentity;
        expect(
          yield* identity.resolveReader(yield* selectedServer, token),
        ).toEqual(Option.some({ readerId: "reader-fixture", isOwner: true }));
        expect(paths).toEqual([
          "auth:currentReader",
          "readerBootstrap:readerKey",
        ]);
      }).pipe(
        Effect.provide(
          identityLayer({
            async startRequest(
              _id: string,
              origin: string,
              authorization: string,
              version: string,
              body: string,
              maxBytes: number,
            ) {
              expect(origin).toBe("http://127.0.0.1:3210");
              expect(authorization).toBe("Bearer synthetic-private-jwt");
              expect(version).toBe("npm-1.46.0");
              expect(maxBytes).toBe(MAX_IDENTITY_RESPONSE_BYTES);
              const request = decodeBody(body);
              expect(request.args).toEqual([{}]);
              paths.push(request.path);
              return {
                kind: "response",
                status: 200,
                body: JSON.stringify({
                  status: "success",
                  value:
                    request.path === "auth:currentReader"
                      ? {
                          isOwner: true,
                          name: "Fixture",
                          email: "test@example.test",
                        }
                      : "reader-fixture",
                }),
              };
            },
            cancelRequest() {},
          }),
        ),
      );
    },
  );

  for (const fixture of [
    {
      reply: { kind: "response", status: 401, body: "private detail" },
      error: { _tag: "Identity.Refused" },
    },
    {
      reply: { kind: "response", status: 307, body: "" },
      error: { _tag: "Identity.HttpError", status: 307 },
    },
    {
      reply: { kind: "response", status: 304, body: "" },
      error: { _tag: "Identity.HttpError", status: 304 },
    },
    {
      reply: {
        kind: "response",
        status: 560,
        body: JSON.stringify({
          status: "error",
          errorMessage: "private detail",
          errorData: "Sign in to your private reader.",
        }),
      },
      error: { _tag: "Identity.Refused" },
    },
    {
      reply: { kind: "response", status: 560, body: "invalid" },
      error: { _tag: "Identity.ProtocolError", reason: "sdk_response" },
    },
    {
      reply: { kind: "error", code: "response_too_large" },
      error: { _tag: "Identity.ProtocolError", reason: "too_large" },
    },
    {
      reply: { kind: "error", code: "network" },
      error: { _tag: "Identity.TransportError" },
    },
    {
      reply: { kind: "response", status: "200", body: "invalid" },
      error: { _tag: "Identity.TransportError" },
    },
  ]) {
    it.effect(`preserves ${JSON.stringify(fixture.error)}`, () =>
      Effect.gen(function* () {
        const identity = yield* ReaderIdentity;
        const result = yield* Effect.flip(
          identity.resolveReader(yield* selectedServer, token),
        );
        expect(result).toMatchObject(fixture.error);
        expect(JSON.stringify(result)).not.toContain("private detail");
        expect(JSON.stringify(result)).not.toContain("synthetic-private-jwt");
      }).pipe(
        Effect.provide(
          identityLayer({
            startRequest: async () => fixture.reply,
            cancelRequest() {},
          }),
        ),
      ),
    );
  }

  it.effect(
    "interrupts a stalled native task without waiting for its promise",
    () =>
      Effect.gen(function* () {
        const started = yield* Deferred.make<void>();
        const cancelled: Array<string> = [];
        yield* Effect.gen(function* () {
          const identity = yield* ReaderIdentity;
          const fiber = yield* identity
            .resolveReader(yield* selectedServer, token)
            .pipe(Effect.forkScoped);
          yield* Deferred.await(started);
          yield* Fiber.interrupt(fiber);
          expect(cancelled).toHaveLength(1);
        }).pipe(
          Effect.provide(
            identityLayer({
              startRequest: () => {
                Deferred.doneUnsafe(started, Effect.void);
                return new Promise<unknown>(() => {});
              },
              cancelRequest: (id: string) => cancelled.push(id),
            }),
          ),
        );
      }),
  );

  it.effect(
    "refuses requests outside the selected query endpoint before native dispatch",
    () => {
      let dispatched = 0;
      return Effect.gen(function* () {
        const transport = yield* PrivateIdentityTransport;
        const server = yield* selectedServer;
        const result = yield* Effect.tryPromise({
          try: () =>
            transport.fetch(server, `${server.convexUrl}/api/mutation`, {
              method: "POST",
              body: "{}",
              signal: new AbortController().signal,
              maxResponseBytes: MAX_IDENTITY_RESPONSE_BYTES,
              redirect: "manual",
              credentials: "omit",
              cache: "no-store",
            }),
          catch: () => new IdentityTransportError(),
        }).pipe(Effect.flip);
        expect(result).toMatchObject({ _tag: "Identity.TransportError" });
        expect(dispatched).toBe(0);
      }).pipe(
        Effect.provide(
          transportLayer({
            startRequest: async () => {
              dispatched += 1;
              return { kind: "response", status: 200, body: "" };
            },
            cancelRequest() {},
          }),
        ),
      );
    },
  );

  it.effect(
    "settles fetch on abort even if native never delivers its promise",
    () => {
      const cancelled: Array<string> = [];
      const controller = new AbortController();
      return Effect.gen(function* () {
        const transport = yield* PrivateIdentityTransport;
        const server = yield* selectedServer;
        const response = transport.fetch(
          server,
          `${server.convexUrl}/api/query`,
          {
            method: "POST",
            headers: { authorization: "Bearer synthetic-private-jwt" },
            body: "{}",
            signal: controller.signal,
            maxResponseBytes: MAX_IDENTITY_RESPONSE_BYTES,
            redirect: "manual",
            credentials: "omit",
            cache: "no-store",
          },
        );
        controller.abort();
        const error = yield* Effect.tryPromise({
          try: () => response,
          catch: (error) =>
            error instanceof IdentityTransportError
              ? error
              : new IdentityTransportError(),
        }).pipe(Effect.flip);
        expect(error).toMatchObject({ _tag: "Identity.TransportError" });
        expect(cancelled).toHaveLength(1);
      }).pipe(
        Effect.provide(
          transportLayer({
            startRequest: () => new Promise<unknown>(() => {}),
            cancelRequest: (id: string) => cancelled.push(id),
          }),
        ),
      );
    },
  );

  for (const os of ["ios", "android"]) {
    it.effect(`fails closed when unavailable on ${os}`, () =>
      Effect.gen(function* () {
        const transport = yield* PrivateIdentityTransport;
        expect(transport.capabilities.responseBody).toEqual({
          _tag: "Unsupported",
        });
      }).pipe(Effect.provide(transportLayer(undefined, os))),
    );
  }
});
