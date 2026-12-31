import http from "node:http";
import type { AddressInfo } from "node:net";
import { describe, expect, it } from "@effect/vitest";
import {
  Deferred,
  Effect,
  Fiber,
  Layer,
  Logger,
  Metric,
  Option,
  Ref,
  References,
} from "effect";
import {
  FetchHttpClient,
  Headers,
  HttpClient,
  HttpClientError,
  type HttpClientRequest,
  HttpClientResponse,
} from "effect/http";
import { OtlpExporter } from "effect/observability";
import { TestClock } from "effect/testing";
import {
  InvalidDiscoveryPayload,
  type MobileServerConfigWire,
  resolvePasskeyMode,
  UnsupportedServer,
} from "../src/discovery/MobileServerConfig";
import {
  DiscoveryHttpStatusError,
  DiscoveryRedirectRefused,
  DiscoveryTransportError,
  discoveryFetchRequestInitLayer,
  makeServerDiscoveryLayer,
  ServerDiscovery,
  type ServerDiscoveryError,
  ServerDiscoveryLive,
  type ServerDiscoveryOptions,
} from "../src/discovery/ServerDiscovery";
import {
  DEFAULT_SERVER_ORIGIN,
  InvalidServerOrigin,
  parseServerOrigin,
} from "../src/discovery/ServerOrigin";
import { localTelemetry } from "../src/telemetry/Telemetry";

type FixtureHandler = (
  request: HttpClientRequest.HttpClientRequest,
  url: URL,
) => Effect.Effect<
  HttpClientResponse.HttpClientResponse,
  HttpClientError.HttpClientError
>;

function makeConfig(
  origin: string,
  overrides: Partial<MobileServerConfigWire> = {},
): MobileServerConfigWire {
  return {
    version: 1,
    authBaseUrl: `${origin}/api/auth`,
    convexUrl: "https://fixture-reader.convex.cloud",
    convexSiteUrl: "https://fixture-reader.convex.site",
    capabilities: {
      password: true,
      passkey: true,
      twoFactor: true,
      browserPasskeySignIn: true,
      convexJwt: true,
      mobileProtocolVersions: [1],
    },
    ...overrides,
  };
}

function rawJson(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8" },
  });
}

function discoveryLayer(
  handler: FixtureHandler,
  options?: ServerDiscoveryOptions,
) {
  const client = Layer.succeed(
    HttpClient.HttpClient,
    HttpClient.make((request, url) => handler(request, url)),
  );
  return (
    options ? makeServerDiscoveryLayer(options) : ServerDiscoveryLive
  ).pipe(Layer.provide(client));
}

function hangingLayer(
  started: Deferred.Deferred<void>,
  options: ServerDiscoveryOptions,
) {
  return discoveryLayer(
    () =>
      Deferred.succeed(started, undefined).pipe(Effect.andThen(Effect.never)),
    options,
  );
}

function startLoopbackServer(
  handler: (
    req: http.IncomingMessage,
    res: http.ServerResponse<http.IncomingMessage>,
  ) => void,
) {
  return Effect.acquireRelease(
    Effect.callback<{ readonly server: http.Server; readonly origin: string }>(
      (resume) => {
        const server = http.createServer(handler);
        server.listen(0, "127.0.0.1", () => {
          const address = server.address() as AddressInfo;
          resume(
            Effect.succeed({
              server,
              origin: `http://127.0.0.1:${address.port}`,
            }),
          );
        });
      },
    ),
    ({ server }) =>
      Effect.callback<void>((resume) => {
        server.close(() => resume(Effect.void));
      }),
  );
}

describe("ServerDiscovery", () => {
  it.effect(
    "discovers default, self-hosted, and Portless servers with clean headers and isolated containers",
    () =>
      Effect.gen(function* () {
        const seen = yield* Ref.make<ReadonlyArray<string>>([]);
        const layer = discoveryLayer((request, url) =>
          Effect.gen(function* () {
            yield* Ref.update(seen, (urls) => [...urls, url.href]);
            expect(request.method).toBe("GET");
            expect(Headers.get(request.headers, "accept")).toEqual(
              Option.some("application/json"),
            );
            expect(Headers.get(request.headers, "authorization")).toEqual(
              Option.none(),
            );
            expect(Headers.get(request.headers, "traceparent")).toEqual(
              Option.none(),
            );
            const body =
              url.origin === "https://lyrid.localhost"
                ? makeConfig(url.origin, {
                    convexUrl: "http://127.0.0.1:3210",
                    convexSiteUrl: "http://127.0.0.1:3211",
                  })
                : {
                    ...makeConfig(url.origin, {
                      capabilities: {
                        ...makeConfig(url.origin).capabilities,
                        mobileProtocolVersions: [1, 2],
                      },
                    }),
                    extraIgnoredField: "drop-me",
                  };
            return HttpClientResponse.fromWeb(request, rawJson(body));
          }),
        );

        const [hosted, customA, customB, portless] = yield* Effect.gen(
          function* () {
            const discovery = yield* ServerDiscovery;
            return [
              yield* discovery.discoverDefault,
              yield* discovery.discoverEntered(" READ.Example.org:8443/ "),
              yield* discovery.discoverEntered("other.example.org"),
              yield* discovery.discoverEntered("https://lyrid.localhost"),
            ] as const;
          },
        ).pipe(Effect.provide(layer));

        expect(hosted.serverOrigin).toBe(DEFAULT_SERVER_ORIGIN);
        expect(hosted.isDefaultServer).toBe(true);
        expect("extraIgnoredField" in hosted).toBe(false);
        expect(resolvePasskeyMode(hosted)).toBe("native");

        expect(customA.serverOrigin).toBe("https://read.example.org:8443");
        expect(customA.isDefaultServer).toBe(false);
        expect(customA.protocolVersion).toBe(1);
        expect(customA.convexUrl).toBe(customB.convexUrl);
        expect(customA.sessionContainerKey).not.toBe(
          customB.sessionContainerKey,
        );
        expect(resolvePasskeyMode(customA)).toBe("browser_handoff");
        expect(resolvePasskeyMode(customB, ["other.example.org"])).toBe(
          "native",
        );

        expect(portless.convexUrl).toBe("http://127.0.0.1:3210");
        expect(portless.convexSiteUrl).toBe("http://127.0.0.1:3211");
        expect(yield* Ref.get(seen)).toEqual([
          "https://reader.bhekani.com/api/mobile/config",
          "https://read.example.org:8443/api/mobile/config",
          "https://other.example.org/api/mobile/config",
          "https://lyrid.localhost/api/mobile/config",
        ]);
      }),
  );

  it.effect(
    "rejects invalid addresses before networking and refuses all redirect forms without retrying",
    () =>
      Effect.gen(function* () {
        const origin = yield* parseServerOrigin("https://read.example.org");
        const calls = yield* Ref.make(0);

        const invalidError = yield* Effect.gen(function* () {
          const discovery = yield* ServerDiscovery;
          return yield* Effect.flip(
            discovery.discoverEntered("http://read.example.org"),
          );
        }).pipe(
          Effect.provide(
            discoveryLayer((request) =>
              Ref.update(calls, (n) => n + 1).pipe(
                Effect.as(
                  HttpClientResponse.fromWeb(
                    request,
                    rawJson(makeConfig(origin)),
                  ),
                ),
              ),
            ),
          ),
        );
        expect(invalidError).toEqual(new InvalidServerOrigin());
        expect(yield* Ref.get(calls)).toBe(0);

        const redirectCases: ReadonlyArray<
          readonly [() => Response, DiscoveryRedirectRefused]
        > = [
          [
            () =>
              new Response(null, {
                status: 307,
                headers: {
                  location: "https://attacker.example/api/mobile/config",
                },
              }),
            new DiscoveryRedirectRefused({ status: 307 }),
          ],
          [
            () => {
              const res = rawJson(makeConfig(origin));
              Object.defineProperty(res, "url", {
                value: "https://attacker.example/api/mobile/config",
              });
              return res;
            },
            new DiscoveryRedirectRefused({ status: 200 }),
          ],
          [
            () => {
              const res = rawJson(makeConfig(origin));
              Object.defineProperty(res, "redirected", { value: true });
              return res;
            },
            new DiscoveryRedirectRefused({ status: 200 }),
          ],
        ];

        for (const [buildResponse, expected] of redirectCases) {
          const count = yield* Ref.make(0);
          const error = yield* Effect.gen(function* () {
            const discovery = yield* ServerDiscovery;
            return yield* Effect.flip(discovery.discover(origin));
          }).pipe(
            Effect.provide(
              discoveryLayer((request) =>
                Ref.update(count, (n) => n + 1).pipe(
                  Effect.as(
                    HttpClientResponse.fromWeb(request, buildResponse()),
                  ),
                ),
              ),
            ),
          );
          expect(error).toEqual(expected);
          expect(yield* Ref.get(count)).toBe(1);
        }
      }),
  );

  it.effect(
    "classifies unsupported servers, malformed bodies, and unsafe advertised endpoints",
    () =>
      Effect.gen(function* () {
        const origin = yield* parseServerOrigin("https://read.example.org");
        const base = makeConfig(origin);
        const cases: ReadonlyArray<
          readonly [() => Response, ServerDiscoveryError]
        > = [
          [
            () => new Response("Not Found", { status: 404 }),
            new UnsupportedServer({ reason: "missing_config", status: 404 }),
          ],
          [
            () => rawJson({ ...base, version: 2 }),
            new UnsupportedServer({ reason: "incompatible_version" }),
          ],
          [
            () =>
              rawJson(
                makeConfig(origin, {
                  capabilities: {
                    ...base.capabilities,
                    mobileProtocolVersions: [2],
                  },
                }),
              ),
            new UnsupportedServer({ reason: "incompatible_version" }),
          ],
          [
            () =>
              rawJson(
                makeConfig(origin, {
                  capabilities: { ...base.capabilities, convexJwt: false },
                }),
              ),
            new UnsupportedServer({ reason: "missing_direct_auth" }),
          ],
          [
            () =>
              new Response("<html>other</html>", {
                status: 200,
                headers: { "content-type": "text/html" },
              }),
            new InvalidDiscoveryPayload({ reason: "malformed" }),
          ],
          [
            () =>
              new Response("{bad", {
                status: 200,
                headers: { "content-type": "application/json" },
              }),
            new InvalidDiscoveryPayload({ reason: "malformed" }),
          ],
          [
            () => rawJson({ pad: "x".repeat(20_000) }),
            new InvalidDiscoveryPayload({ reason: "too_large" }),
          ],
          [
            () =>
              rawJson(
                makeConfig(origin, {
                  authBaseUrl: "https://attacker.example/api/auth",
                }),
              ),
            new InvalidDiscoveryPayload({ reason: "unsafe_endpoint" }),
          ],
          [
            () =>
              rawJson(
                makeConfig(origin, { convexUrl: "http://127.0.0.1:3210" }),
              ),
            new InvalidDiscoveryPayload({ reason: "unsafe_endpoint" }),
          ],
          [
            () => new Response("Forbidden", { status: 403 }),
            new DiscoveryHttpStatusError({ status: 403 }),
          ],
        ];

        for (const [buildResponse, expected] of cases) {
          const error = yield* Effect.gen(function* () {
            const discovery = yield* ServerDiscovery;
            return yield* Effect.flip(discovery.discover(origin));
          }).pipe(
            Effect.provide(
              discoveryLayer((request) =>
                Effect.succeed(
                  HttpClientResponse.fromWeb(request, buildResponse()),
                ),
              ),
            ),
          );
          expect(error).toEqual(expected);
        }
      }),
  );

  it.effect(
    "probes live /api/auth/ios-handoff/capabilities and classifies 404 as handoff_unavailable",
    () =>
      Effect.gen(function* () {
        const origin = yield* parseServerOrigin("https://read.example.org");
        const replies: Array<boolean | 404> = [true, false, 404];
        const layer = discoveryLayer((request, url) =>
          Effect.sync(() => {
            if (url.pathname === "/api/mobile/config") {
              return HttpClientResponse.fromWeb(
                request,
                rawJson(makeConfig(origin)),
              );
            }
            expect(url.href).toBe(
              "https://read.example.org/api/auth/ios-handoff/capabilities",
            );
            const next = replies.shift();
            return HttpClientResponse.fromWeb(
              request,
              next === 404 || next === undefined
                ? new Response("Not Found", { status: 404 })
                : rawJson({ browserPasskeySignIn: next }),
            );
          }),
        );

        yield* Effect.gen(function* () {
          const discovery = yield* ServerDiscovery;
          const server = yield* discovery.discover(origin);
          expect(yield* discovery.checkBrowserPasskeyHandoff(server)).toEqual({
            browserPasskeySignIn: true,
          });
          expect(yield* discovery.checkBrowserPasskeyHandoff(server)).toEqual({
            browserPasskeySignIn: false,
          });
          expect(
            yield* Effect.flip(discovery.checkBrowserPasskeyHandoff(server)),
          ).toEqual(
            new UnsupportedServer({
              reason: "handoff_unavailable",
              status: 404,
            }),
          );
        }).pipe(Effect.provide(layer));
      }),
  );

  it.effect(
    "retries transient failures with TestClock, enforces timeouts, and records cancelled interrupts",
    () =>
      Effect.gen(function* () {
        const origin = yield* parseServerOrigin("https://read.example.org");
        const attempts = yield* Ref.make(0);
        const registry: Metric.MetricRegistry = new Map();

        const retryFiber = yield* Effect.gen(function* () {
          const discovery = yield* ServerDiscovery;
          return yield* discovery.discover(origin);
        }).pipe(
          Effect.provide(
            discoveryLayer(
              (request) =>
                Ref.updateAndGet(attempts, (n) => n + 1).pipe(
                  Effect.map((count) =>
                    HttpClientResponse.fromWeb(
                      request,
                      count === 1
                        ? new Response("Unavailable", { status: 503 })
                        : rawJson(makeConfig(origin)),
                    ),
                  ),
                ),
              { maxRetries: 1, retryBaseDelay: "200 millis" },
            ),
          ),
          Effect.provideService(Metric.MetricRegistry, registry),
          Effect.forkScoped,
        );

        yield* TestClock.adjust("200 millis");
        expect((yield* Fiber.join(retryFiber)).serverOrigin).toBe(origin);
        expect(yield* Ref.get(attempts)).toBe(2);

        const timeoutStarted = yield* Deferred.make<void>();
        const timeoutFiber = yield* Effect.gen(function* () {
          const discovery = yield* ServerDiscovery;
          return yield* Effect.flip(discovery.discover(origin));
        }).pipe(
          Effect.provide(
            hangingLayer(timeoutStarted, {
              requestTimeout: "500 millis",
              maxRetries: 0,
            }),
          ),
          Effect.forkScoped,
        );
        yield* Deferred.await(timeoutStarted);
        yield* TestClock.adjust("500 millis");
        expect(yield* Fiber.join(timeoutFiber)).toEqual(
          new DiscoveryTransportError({ reason: "timeout" }),
        );

        const cancelStarted = yield* Deferred.make<void>();
        const cancelFiber = yield* Effect.gen(function* () {
          const discovery = yield* ServerDiscovery;
          return yield* discovery.discover(origin);
        }).pipe(
          Effect.provide(
            hangingLayer(cancelStarted, {
              requestTimeout: "10 seconds",
              maxRetries: 0,
            }),
          ),
          Effect.provideService(Metric.MetricRegistry, registry),
          Effect.forkScoped,
        );
        yield* Deferred.await(cancelStarted);
        yield* Fiber.interrupt(cancelFiber);

        const snapshot = yield* Metric.snapshot.pipe(
          Effect.provideService(Metric.MetricRegistry, registry),
        );
        expect(
          snapshot.find((m) => m.id === "lyrid.discovery.attempts")?.state,
        ).toMatchObject({ count: 3 });
        expect(
          snapshot.find(
            (m) =>
              m.id === "lyrid.discovery.requests" &&
              m.attributes?.outcome === "success",
          )?.state,
        ).toMatchObject({ count: 1 });
        expect(
          snapshot.find(
            (m) =>
              m.id === "lyrid.discovery.requests" &&
              m.attributes?.outcome === "cancelled",
          )?.state,
        ).toMatchObject({ count: 1 });
      }).pipe(Effect.scoped),
  );

  it.live(
    "keeps server hosts and nested transport causes out of errors, logs, and OTLP telemetry",
    () =>
      Effect.gen(function* () {
        const secretHost = "secret-reading-host-9f8e7d.example.org";
        const secretCause = "synthetic-nested-transport-secret-42";
        const secretOrigin = yield* parseServerOrigin(`https://${secretHost}`);
        const capturedLogs: Array<string> = [];
        const deliveries: Array<string> = [];

        const captureLogger = Logger.make((options) => {
          capturedLogs.push(
            JSON.stringify({
              message: options.message,
              annotations: options.fiber.getRef(
                References.CurrentLogAnnotations,
              ),
            }),
          );
        });
        const telemetryHttp = HttpClient.make((request) =>
          Effect.sync(() => {
            if (request.body._tag === "Uint8Array") {
              deliveries.push(new TextDecoder().decode(request.body.body));
            }
            return HttpClientResponse.fromWeb(request, new Response("{}"));
          }),
        );

        const error = yield* Effect.gen(function* () {
          const discovery = yield* ServerDiscovery;
          const failure = yield* Effect.flip(discovery.discover(secretOrigin));
          yield* (yield* OtlpExporter.Flusher).flush;
          return failure;
        }).pipe(
          Effect.provide(
            Layer.mergeAll(
              discoveryLayer(
                (request) =>
                  Effect.fail(
                    new HttpClientError.HttpClientError({
                      reason: new HttpClientError.TransportError({
                        request,
                        cause: new Error(secretCause),
                      }),
                    }),
                  ),
                { maxRetries: 0 },
              ),
              localTelemetry.pipe(
                Layer.provide(
                  Layer.succeed(HttpClient.HttpClient, telemetryHttp),
                ),
              ),
              Logger.layer([captureLogger], { mergeWithExisting: true }),
            ),
          ),
          Effect.provideService(Metric.MetricRegistry, new Map()),
        );

        expect(error).toEqual(
          new DiscoveryTransportError({ reason: "network" }),
        );
        const combined = [
          JSON.stringify(error),
          ...capturedLogs,
          ...deliveries,
        ].join("\n");
        expect(combined).not.toContain(secretHost);
        expect(combined).not.toContain(secretCause);
        expect(capturedLogs.join("\n")).toContain('"outcome":"failure"');
      }).pipe(Effect.scoped),
  );

  it.live(
    "verifies HTTP wire protocol and manual redirect refusal over a local loopback server",
    () =>
      Effect.gen(function* () {
        const observedHeaders: Array<http.IncomingHttpHeaders> = [];
        const { origin } = yield* startLoopbackServer((req, res) => {
          observedHeaders.push(req.headers);
          if (req.url === "/api/mobile/config") {
            res.writeHead(200, { "content-type": "application/json" });
            res.end(
              JSON.stringify(
                makeConfig(origin, {
                  convexUrl: "http://127.0.0.1:3210",
                  convexSiteUrl: "http://127.0.0.1:3211",
                }),
              ),
            );
            return;
          }
          if (req.url === "/api/auth/ios-handoff/capabilities") {
            res.writeHead(200, { "content-type": "application/json" });
            res.end(JSON.stringify({ browserPasskeySignIn: true }));
            return;
          }
          res.writeHead(404).end();
        });

        const { origin: redirectOrigin } = yield* startLoopbackServer(
          (_req, res) => {
            res
              .writeHead(302, { location: `${origin}/api/mobile/config` })
              .end();
          },
        );

        const fetchDiscovery = makeServerDiscoveryLayer({ maxRetries: 0 }).pipe(
          Layer.provide(
            FetchHttpClient.layer.pipe(
              Layer.provide(discoveryFetchRequestInitLayer),
            ),
          ),
        );

        yield* Effect.gen(function* () {
          const discovery = yield* ServerDiscovery;
          const discovered = yield* discovery.discoverEntered(origin);
          expect(discovered.authBaseUrl).toBe(`${origin}/api/auth`);
          expect(
            yield* discovery.checkBrowserPasskeyHandoff(discovered),
          ).toEqual({ browserPasskeySignIn: true });
          expect(
            yield* Effect.flip(discovery.discoverEntered(redirectOrigin)),
          ).toEqual(new DiscoveryRedirectRefused({ status: 302 }));
        }).pipe(Effect.provide(fetchDiscovery));

        expect(observedHeaders.length).toBe(2);
        for (const headers of observedHeaders) {
          expect(headers.accept).toBe("application/json");
          expect(headers.authorization).toBeUndefined();
          expect(headers.cookie).toBeUndefined();
          expect(headers.traceparent).toBeUndefined();
          expect(headers.b3).toBeUndefined();
        }
      }).pipe(Effect.scoped),
  );
});
