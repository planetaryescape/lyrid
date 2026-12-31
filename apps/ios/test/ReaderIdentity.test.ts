import { describe, expect, it } from "@effect/vitest";
import {
  Cause,
  Deferred,
  Effect,
  Exit,
  Fiber,
  Layer,
  Option,
  Redacted,
  Schema,
} from "effect";
import { parseMobileServerConfig } from "../src/discovery/MobileServerConfig";
import { parseEnteredServerOrigin } from "../src/discovery/ServerOrigin";
import {
  IdentityProtocolError,
  MAX_IDENTITY_RESPONSE_BYTES,
  PrivateIdentityTransport,
  ReaderIdentity,
  ReaderIdentityLayer,
} from "../src/identity/ReaderIdentity";

const server = (origin = "https://identity.example") =>
  Effect.gen(function* () {
    const parsed = yield* parseEnteredServerOrigin(origin);
    return yield* parseMobileServerConfig(parsed, {
      version: 1,
      authBaseUrl: `${origin}/api/auth`,
      convexUrl: "https://synthetic.convex.cloud",
      convexSiteUrl: "https://synthetic.convex.site",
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

const admitted = {
  isOwner: false,
  email: "private@example.test",
  name: "Private",
};
const token = Redacted.make("synthetic-jwt-never-log");
const capabilities: PrivateIdentityTransport["Service"]["capabilities"] = {
  manualRedirects: true,
  omitAmbientCookies: true,
  disableCache: true,
  abortable: true,
  responseBody: { _tag: "Streaming" },
};
const wire = (value: unknown) =>
  Response.json({
    status: "success",
    value,
    logLines: ["synthetic-jwt-never-log"],
  });
const layer = (
  fetch: PrivateIdentityTransport["Service"]["fetch"],
  supported = true,
  responseBody = capabilities.responseBody,
) =>
  ReaderIdentityLayer.pipe(
    Layer.provide(
      Layer.succeed(PrivateIdentityTransport, {
        capabilities: { ...capabilities, abortable: supported, responseBody },
        fetch,
      }),
    ),
  );
const RequestBody = Schema.Struct({
  path: Schema.String,
  format: Schema.Literal("convex_encoded_json"),
  args: Schema.Array(Schema.Struct({})),
});
const decodeRequestBody = Schema.decodeUnknownSync(
  Schema.fromJsonString(RequestBody),
);

describe("ReaderIdentity over the pinned Convex SDK", () => {
  it.effect(
    "sends only the two identity queries through the private transport",
    () => {
      const requests: Array<string> = [];
      return Effect.gen(function* () {
        const selected = yield* server();
        const identity = yield* ReaderIdentity;
        const result = yield* identity.resolveReader(selected, token);
        expect(result).toEqual(
          Option.some({ readerId: "reader-1", isOwner: false }),
        );
        expect(requests).toEqual([
          "auth:currentReader",
          "readerBootstrap:readerKey",
        ]);
      }).pipe(
        Effect.provide(
          layer(async (selected, url, init) => {
            expect(selected.serverOrigin).toBe("https://identity.example");
            expect(url).toBe("https://synthetic.convex.cloud/api/query");
            expect(init).toMatchObject({
              method: "POST",
              redirect: "manual",
              credentials: "omit",
              cache: "no-store",
            });
            expect(new Headers(init.headers).get("Authorization")).toBe(
              "Bearer synthetic-jwt-never-log",
            );
            expect(new Headers(init.headers).get("Convex-Client")).toBe(
              "npm-1.46.0",
            );
            expect(init.signal.aborted).toBe(false);
            const body = decodeRequestBody(init.body);
            expect(body.args).toEqual([{}]);
            requests.push(body.path);
            return wire(
              body.path === "auth:currentReader" ? admitted : "reader-1",
            );
          }),
        ),
      );
    },
  );

  it.effect(
    "stops after anonymous or revoked admission without a reader-key request",
    () =>
      Effect.gen(function* () {
        const selected = yield* server();
        const identity = yield* ReaderIdentity;
        expect(yield* identity.resolveReader(selected, token)).toEqual(
          Option.none(),
        );
      }).pipe(
        Effect.provide(
          layer(async (_selected, _url, init) => {
            expect(decodeRequestBody(init.body).path).toBe(
              "auth:currentReader",
            );
            return wire(null);
          }),
        ),
      ),
  );

  for (const fixture of [
    {
      response: () => new Response("secret", { status: 401 }),
      tag: "Identity.Refused",
    },
    {
      response: () => new Response("secret", { status: 403 }),
      tag: "Identity.HttpError",
      status: 403,
    },
    {
      response: () => new Response("secret", { status: 503 }),
      tag: "Identity.HttpError",
      status: 503,
    },
    { response: () => new Response("not-json"), tag: "Identity.ProtocolError" },
    {
      response: () => wire({ ...admitted, name: "x".repeat(262_144) }),
      tag: "Identity.ProtocolError",
      reason: "too_large",
    },
    {
      response: () => Response.json({ status: "unknown", value: "secret" }),
      tag: "Identity.ProtocolError",
    },
    {
      response: () =>
        new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(
                new TextEncoder().encode('{"status":"success","value":'),
              );
            },
            pull(controller) {
              controller.error(new Error("synthetic-jwt-never-log"));
            },
          }),
        ),
      tag: "Identity.TransportError",
    },
    {
      response: () => wire({ isOwner: "secret" }),
      tag: "Identity.ProtocolError",
    },
    {
      response: () =>
        Response.json(
          {
            status: "error",
            errorMessage: "synthetic-jwt-never-log",
            errorData: "Sign in to your private reader.",
          },
          { status: 560 },
        ),
      tag: "Identity.Refused",
    },
    {
      response: () => {
        throw new Error("synthetic-jwt-never-log");
      },
      tag: "Identity.TransportError",
    },
  ]) {
    it.effect(`keeps ${fixture.tag} safe and does not retry`, () => {
      let calls = 0;
      return Effect.gen(function* () {
        const selected = yield* server();
        const identity = yield* ReaderIdentity;
        const error = yield* identity
          .resolveReader(selected, token)
          .pipe(Effect.flip);
        expect(error._tag).toBe(fixture.tag);
        if (error._tag === "Identity.HttpError") {
          expect(error.status).toBe(fixture.status);
        }
        if (
          error._tag === "Identity.ProtocolError" &&
          fixture.reason !== undefined
        ) {
          expect(error.reason).toBe(fixture.reason);
        }
        expect(JSON.stringify(error)).not.toContain("synthetic-jwt-never-log");
        expect(JSON.stringify(error)).not.toContain("secret");
        expect(calls).toBe(1);
      }).pipe(
        Effect.provide(
          layer(async () => {
            calls += 1;
            return fixture.response();
          }),
        ),
      );
    });
  }

  it.effect("rejects oversized declared bodies before reading", () => {
    let reads = 0;
    let signal: AbortSignal | undefined;
    return Effect.gen(function* () {
      const identity = yield* ReaderIdentity;
      const error = yield* identity
        .resolveReader(yield* server(), token)
        .pipe(Effect.flip);
      expect(error).toMatchObject({
        _tag: "Identity.ProtocolError",
        reason: "too_large",
      });
      expect(reads).toBe(0);
      expect(signal?.aborted).toBe(true);
    }).pipe(
      Effect.provide(
        layer(async (_server, _url, init) => {
          signal = init.signal;
          return new Response(
            new ReadableStream(
              {
                pull(controller) {
                  reads += 1;
                  controller.close();
                },
              },
              { highWaterMark: 0 },
            ),
            {
              headers: {
                "content-length": String(MAX_IDENTITY_RESPONSE_BYTES + 1),
              },
            },
          );
        }),
      ),
    );
  });

  for (const headers of [{}, { "content-length": "1" }]) {
    it.effect(
      "cancels chunked byte overflow despite missing or misleading length",
      () => {
        let reads = 0;
        let cancelled = false;
        let signal: AbortSignal | undefined;
        const chunk = new TextEncoder().encode("é".repeat(16_384));
        const chunks = [chunk, chunk, new Uint8Array(1)];
        return Effect.gen(function* () {
          const identity = yield* ReaderIdentity;
          const error = yield* identity
            .resolveReader(yield* server(), token)
            .pipe(Effect.flip);
          expect(error).toMatchObject({
            _tag: "Identity.ProtocolError",
            reason: "too_large",
          });
          expect(reads).toBe(3);
          expect(cancelled).toBe(true);
          expect(signal?.aborted).toBe(true);
        }).pipe(
          Effect.provide(
            layer(async (_server, _url, init) => {
              signal = init.signal;
              return new Response(
                new ReadableStream<Uint8Array>(
                  {
                    pull(controller) {
                      const next = chunks[reads++];
                      if (next === undefined) controller.close();
                      else controller.enqueue(next);
                    },
                    cancel() {
                      cancelled = true;
                    },
                  },
                  { highWaterMark: 0 },
                ),
                { headers },
              );
            }),
          ),
        );
      },
    );
  }

  it.effect(
    "accepts a complete reply at the byte limit with split UTF-8",
    () => {
      const base = JSON.stringify({
        status: "success",
        value: { ...admitted, name: "" },
      });
      const paddingBytes =
        MAX_IDENTITY_RESPONSE_BYTES - new TextEncoder().encode(base).byteLength;
      const name =
        "é".repeat(Math.floor(paddingBytes / 2)) + "x".repeat(paddingBytes % 2);
      const bytes = new TextEncoder().encode(
        JSON.stringify({ status: "success", value: { ...admitted, name } }),
      );
      expect(bytes.byteLength).toBe(MAX_IDENTITY_RESPONSE_BYTES);
      return Effect.gen(function* () {
        const identity = yield* ReaderIdentity;
        expect(yield* identity.resolveReader(yield* server(), token)).toEqual(
          Option.some({ readerId: "reader-1", isOwner: false }),
        );
      }).pipe(
        Effect.provide(
          layer(async (_server, _url, init) => {
            if (
              decodeRequestBody(init.body).path === "readerBootstrap:readerKey"
            )
              return wire("reader-1");
            return new Response(
              new ReadableStream<Uint8Array>({
                start(controller) {
                  for (let offset = 0; offset < bytes.length; offset += 101) {
                    controller.enqueue(bytes.slice(offset, offset + 101));
                  }
                  controller.close();
                },
              }),
            );
          }),
        ),
      );
    },
  );

  it.effect(
    "refuses nonstreaming responses without a supported native limit",
    () =>
      Effect.gen(function* () {
        const identity = yield* ReaderIdentity;
        const error = yield* identity
          .resolveReader(yield* server(), token)
          .pipe(Effect.flip);
        expect(error._tag).toBe("Identity.TransportUnavailable");
      }).pipe(
        Effect.provide(
          layer(async () => {
            const response = wire(null);
            Object.defineProperty(response, "body", { value: undefined });
            return response;
          }),
        ),
      ),
  );

  for (const responseBody of [
    { _tag: "Unsupported" },
    { _tag: "NativeBounded", maxBytes: MAX_IDENTITY_RESPONSE_BYTES + 1 },
  ] satisfies Array<
    PrivateIdentityTransport["Service"]["capabilities"]["responseBody"]
  >) {
    it.effect("refuses unsupported body limits before sending", () =>
      Effect.gen(function* () {
        const identity = yield* ReaderIdentity;
        const error = yield* identity
          .resolveReader(yield* server(), token)
          .pipe(Effect.flip);
        expect(error._tag).toBe("Identity.TransportUnavailable");
      }).pipe(
        Effect.provide(
          layer(
            async () => {
              throw new Error("must not send");
            },
            true,
            responseBody,
          ),
        ),
      ),
    );
  }

  for (const oversized of [false, true]) {
    it.effect("uses a native pre-buffer limit for nonstreaming replies", () =>
      Effect.gen(function* () {
        const identity = yield* ReaderIdentity;
        const resolve = identity.resolveReader(yield* server(), token);
        if (oversized) {
          expect(yield* resolve.pipe(Effect.flip)).toMatchObject({
            _tag: "Identity.ProtocolError",
            reason: "too_large",
          });
        } else {
          expect(yield* resolve).toEqual(Option.none());
        }
      }).pipe(
        Effect.provide(
          layer(
            async (_server, _url, init) => {
              expect(init.maxResponseBytes).toBe(MAX_IDENTITY_RESPONSE_BYTES);
              if (oversized)
                throw new IdentityProtocolError({ reason: "too_large" });
              const response = wire(null);
              Object.defineProperty(response, "body", { value: undefined });
              return response;
            },
            true,
            { _tag: "NativeBounded", maxBytes: MAX_IDENTITY_RESPONSE_BYTES },
          ),
        ),
      ),
    );
  }

  it.effect("fails closed when private cancellation is unavailable", () =>
    Effect.gen(function* () {
      const identity = yield* ReaderIdentity;
      const error = yield* identity
        .resolveReader(yield* server(), token)
        .pipe(Effect.flip);
      expect(error._tag).toBe("Identity.TransportUnavailable");
    }).pipe(
      Effect.provide(
        layer(async () => {
          throw new Error("must not send");
        }, false),
      ),
    ),
  );

  it.effect("does not admit a reader revoked between the two queries", () =>
    Effect.gen(function* () {
      const identity = yield* ReaderIdentity;
      const error = yield* identity
        .resolveReader(yield* server(), token)
        .pipe(Effect.flip);
      expect(error._tag).toBe("Identity.Refused");
    }).pipe(
      Effect.provide(
        layer(async (_selected, _url, init) => {
          if (decodeRequestBody(init.body).path === "auth:currentReader") {
            return wire(admitted);
          }
          return Response.json(
            {
              status: "error",
              errorData: "Sign in to your private reader.",
              errorMessage: "synthetic-jwt-never-log",
            },
            { status: 560 },
          );
        }),
      ),
    ),
  );

  it.effect(
    "keeps concurrent servers and credentials isolated even on one backend",
    () => {
      const requests: Array<{
        server: string;
        auth: string | null;
        signal: AbortSignal;
      }> = [];
      return Effect.gen(function* () {
        const first = yield* server();
        const second = yield* server("https://other.example");
        const identity = yield* ReaderIdentity;
        const results = yield* Effect.all(
          [
            identity.resolveReader(first, token),
            identity.resolveReader(
              second,
              Redacted.make("other-synthetic-jwt"),
            ),
          ],
          { concurrency: 2 },
        );
        expect(results).toEqual([
          Option.some({ readerId: first.serverOrigin, isOwner: false }),
          Option.some({ readerId: second.serverOrigin, isOwner: false }),
        ]);
        for (const request of requests) {
          expect(request.auth).toBe(
            request.server === first.serverOrigin
              ? "Bearer synthetic-jwt-never-log"
              : "Bearer other-synthetic-jwt",
          );
          expect(request.signal.aborted).toBe(true);
        }
        expect(requests).toHaveLength(4);
        expect(new Set(requests.map((request) => request.signal)).size).toBe(2);
      }).pipe(
        Effect.provide(
          layer(async (selected, _url, init) => {
            requests.push({
              server: selected.serverOrigin,
              auth: new Headers(init.headers).get("Authorization"),
              signal: init.signal,
            });
            return wire(
              decodeRequestBody(init.body).path === "auth:currentReader"
                ? admitted
                : selected.serverOrigin,
            );
          }),
        ),
      );
    },
  );

  it.effect("rejects a malformed reader key after valid admission", () => {
    return Effect.gen(function* () {
      const identity = yield* ReaderIdentity;
      const error = yield* identity
        .resolveReader(yield* server(), token)
        .pipe(Effect.flip);
      expect(error).toMatchObject({
        _tag: "Identity.ProtocolError",
        reason: "reader_payload",
      });
    }).pipe(
      Effect.provide(
        layer(async (_selected, _url, init) =>
          wire(
            decodeRequestBody(init.body).path === "auth:currentReader"
              ? admitted
              : "",
          ),
        ),
      ),
    );
  });

  for (const stage of ["headers", "body"]) {
    it.effect(
      `interrupts pending ${stage} and does not return late admission`,
      () =>
        Effect.scoped(
          Effect.gen(function* () {
            const started = yield* Deferred.make<AbortSignal>();
            const context = yield* Effect.context<never>();
            const identityLayer = layer(async (_selected, _url, init) => {
              if (stage === "body") {
                return new Response(
                  new ReadableStream<Uint8Array>(
                    {
                      pull(controller) {
                        Effect.runSyncWith(context)(
                          Deferred.succeed(started, init.signal),
                        );
                        init.signal.addEventListener(
                          "abort",
                          () => {
                            controller.error(
                              new Error("synthetic-jwt-never-log"),
                            );
                          },
                          { once: true },
                        );
                      },
                    },
                    { highWaterMark: 0 },
                  ),
                );
              }
              Effect.runSyncWith(context)(
                Deferred.succeed(started, init.signal),
              );
              return await new Promise<Response>((resolve) => {
                init.signal.addEventListener(
                  "abort",
                  () => resolve(wire(admitted)),
                  { once: true },
                );
              });
            });
            const selected = yield* server();
            const fiber = yield* Effect.gen(function* () {
              return yield* (yield* ReaderIdentity).resolveReader(
                selected,
                token,
              );
            }).pipe(Effect.provide(identityLayer), Effect.forkScoped);
            const signal = yield* Deferred.await(started);
            yield* Fiber.interrupt(fiber);
            const exit = yield* Fiber.await(fiber);
            expect(signal.aborted).toBe(true);
            expect(
              Exit.isFailure(exit) && Cause.hasInterrupts(exit.cause),
            ).toBe(true);
          }),
        ),
    );
  }
});
