import http from "node:http";
import type { AddressInfo } from "node:net";
import { describe, expect, it } from "@effect/vitest";
import {
  Deferred,
  Effect,
  Exit,
  Fiber,
  Layer,
  Logger,
  Metric,
  Ref,
  References,
} from "effect";
import {
  FetchHttpClient,
  HttpClient,
  HttpClientError,
  type HttpClientRequest,
  HttpClientResponse,
} from "effect/http";
import { OtlpExporter } from "effect/observability";
import { TestClock } from "effect/testing";
import {
  DiscoveryTransport,
  type DiscoveryTransportCapabilities,
  FetchDiscoveryTransportLive,
} from "../src/discovery/DiscoveryTransport";
import {
  InvalidDiscoveryPayload,
  UnsupportedServer,
} from "../src/discovery/MobileServerConfig";
import {
  DiscoveryHttpStatusError,
  DiscoveryRedirectRefused,
  DiscoveryTransportError,
  makeServerDiscoveryLayer,
  ServerDiscovery,
  type ServerDiscoveryError,
  ServerDiscoveryLive,
  type ServerDiscoveryOptions,
} from "../src/discovery/ServerDiscovery";
import {
  DEFAULT_SERVER_ORIGIN,
  parseEnteredServerOrigin,
  parseServerOrigin,
} from "../src/discovery/ServerOrigin";
import { localTelemetry } from "../src/telemetry/Telemetry";

type FixtureHandler = (
  request: HttpClientRequest.HttpClientRequest,
  url: URL,
  signal: AbortSignal,
) => Effect.Effect<
  HttpClientResponse.HttpClientResponse,
  HttpClientError.HttpClientError
>;

function makeConfig(
  origin: string,
  overrides: {
    readonly version?: number;
    readonly authBaseUrl?: string;
    readonly convexUrl?: string;
    readonly convexSiteUrl?: string;
    readonly mobileProtocolVersions?: ReadonlyArray<number>;
    readonly convexJwt?: boolean;
    readonly extraIgnoredField?: string;
  } = {},
): Record<string, unknown> {
  return {
    version: overrides.version ?? 1,
    authBaseUrl: overrides.authBaseUrl ?? `${origin}/api/auth`,
    convexUrl: overrides.convexUrl ?? "https://fixture-reader.convex.cloud",
    convexSiteUrl:
      overrides.convexSiteUrl ?? "https://fixture-reader.convex.site",
    capabilities: {
      password: true,
      passkey: true,
      twoFactor: true,
      browserPasskeySignIn: true,
      convexJwt: overrides.convexJwt ?? true,
      mobileProtocolVersions: overrides.mobileProtocolVersions ?? [1],
    },
    extraIgnoredField: overrides.extraIgnoredField,
  };
}

function rawJson(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8" },
  });
}

const FULL_CAPABILITIES: DiscoveryTransportCapabilities = {
  manualRedirects: true,
  omitAmbientCookies: true,
  disableCache: true,
  streamingAbort: true,
};

function discoveryLayer(
  handler: FixtureHandler,
  options?: ServerDiscoveryOptions,
  capabilities: DiscoveryTransportCapabilities = FULL_CAPABILITIES,
) {
  const transport = Layer.succeed(
    DiscoveryTransport,
    DiscoveryTransport.of({
      capabilities,
      client: HttpClient.make((request, url, signal) =>
        handler(request, url, signal),
      ),
    }),
  );
  return (
    options ? makeServerDiscoveryLayer(options) : ServerDiscoveryLive
  ).pipe(Layer.provide(transport));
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
        server.closeAllConnections();
        server.close(() => resume(Effect.void));
      }),
  );
}

describe("ServerDiscovery", () => {
  it.effect(
    "discovers default and self-hosted servers, negotiates protocol v1, and isolates containers",
    () =>
      Effect.gen(function* () {
        const seen = yield* Ref.make<ReadonlyArray<string>>([]);
        const layer = discoveryLayer((request, url) =>
          Ref.update(seen, (urls) => [...urls, url.href]).pipe(
            Effect.as(
              HttpClientResponse.fromWeb(
                request,
                rawJson(
                  makeConfig(url.origin, {
                    mobileProtocolVersions: [1, 2],
                    extraIgnoredField: "drop-me",
                  }),
                ),
              ),
            ),
          ),
        );

        const customAOrigin = yield* parseEnteredServerOrigin(
          " READ.Example.org:8443/ ",
        );
        const customBOrigin =
          yield* parseEnteredServerOrigin("other.example.org");

        const [hosted, customA, customB] = yield* Effect.gen(function* () {
          const discovery = yield* ServerDiscovery;
          return [
            yield* discovery.discoverDefault,
            yield* discovery.discover(customAOrigin),
            yield* discovery.discover(customBOrigin),
          ] as const;
        }).pipe(Effect.provide(layer));

        expect(hosted.serverOrigin).toBe(DEFAULT_SERVER_ORIGIN);
        expect(hosted.isDefaultServer).toBe(true);
        expect("extraIgnoredField" in hosted).toBe(false);

        expect(customA.serverOrigin).toBe("https://read.example.org:8443");
        expect(customA.isDefaultServer).toBe(false);
        expect(customA.protocolVersion).toBe(1);
        expect(customA.convexUrl).toBe(customB.convexUrl);
        expect(customA.sessionContainerKey).not.toBe(
          customB.sessionContainerKey,
        );
        expect(yield* Ref.get(seen)).toEqual([
          "https://reader.bhekani.com/api/mobile/config",
          "https://read.example.org:8443/api/mobile/config",
          "https://other.example.org/api/mobile/config",
        ]);
      }),
  );

  it.effect(
    "refuses HTTP redirects and resolved-URL mismatches without retrying",
    () =>
      Effect.gen(function* () {
        const origin = yield* parseServerOrigin("https://read.example.org");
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
              Object.defineProperty(res, "url", {
                value: `${origin}/api/mobile/config`,
              });
              Object.defineProperty(res, "redirected", { value: true });
              return res;
            },
            new DiscoveryRedirectRefused({ status: 200 }),
          ],
          [
            () => {
              const res = new Response(null, { status: 200 });
              Object.defineProperty(res, "status", { value: 0 });
              Object.defineProperty(res, "type", { value: "opaqueredirect" });
              return res;
            },
            new DiscoveryRedirectRefused({ status: 0 }),
          ],
        ];

        for (const [buildResponse, expected] of redirectCases) {
          const count = yield* Ref.make(0);
          let requestSignal: AbortSignal | undefined;
          const error = yield* Effect.gen(function* () {
            const discovery = yield* ServerDiscovery;
            return yield* Effect.flip(discovery.discover(origin));
          }).pipe(
            Effect.provide(
              discoveryLayer((request, _url, signal) => {
                requestSignal = signal;
                return Ref.update(count, (n) => n + 1).pipe(
                  Effect.as(
                    HttpClientResponse.fromWeb(request, buildResponse()),
                  ),
                );
              }),
            ),
          );
          expect(error).toEqual(expected);
          expect(yield* Ref.get(count)).toBe(1);
          expect(requestSignal?.aborted).toBe(true);
        }
      }),
  );

  it.effect(
    "classifies unsupported servers, malformed or oversized bodies, and unsafe advertised endpoints",
    () =>
      Effect.gen(function* () {
        const origin = yield* parseServerOrigin("https://read.example.org");
        const cases: ReadonlyArray<
          readonly [() => Response, ServerDiscoveryError]
        > = [
          [
            () => new Response("Not Found", { status: 404 }),
            new UnsupportedServer({ reason: "missing_config", status: 404 }),
          ],
          [
            () => rawJson(makeConfig(origin, { version: 2 })),
            new UnsupportedServer({ reason: "incompatible_version" }),
          ],
          [
            () => rawJson(makeConfig(origin, { mobileProtocolVersions: [2] })),
            new UnsupportedServer({ reason: "incompatible_version" }),
          ],
          [
            () => rawJson(makeConfig(origin, { convexJwt: false })),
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
              new Response("{}", {
                status: 200,
                headers: {
                  "content-type": "application/json",
                  "content-length": "999999",
                },
              }),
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
            () => new Response("Forbidden", { status: 403 }),
            new DiscoveryHttpStatusError({ status: 403 }),
          ],
        ];

        for (const [buildResponse, expected] of cases) {
          let requestSignal: AbortSignal | undefined;
          const error = yield* Effect.gen(function* () {
            const discovery = yield* ServerDiscovery;
            return yield* Effect.flip(discovery.discover(origin));
          }).pipe(
            Effect.provide(
              discoveryLayer((request, _url, signal) => {
                requestSignal = signal;
                return Effect.succeed(
                  HttpClientResponse.fromWeb(request, buildResponse()),
                );
              }),
            ),
          );
          expect(error).toEqual(expected);
          expect(requestSignal?.aborted).toBe(true);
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

  it.effect(
    "bounds body read time and streaming bytes and aborts early exits when the attempt scope closes",
    () =>
      Effect.gen(function* () {
        const origin = yield* parseServerOrigin("https://read.example.org");

        // Stalled body after 200 OK headers times out and aborts the transport signal.
        const bodyStarted = yield* Deferred.make<void>();
        const stalledSignals: Array<AbortSignal> = [];
        let stalledCancelled = false;
        const stalledFiber = yield* Effect.gen(function* () {
          const discovery = yield* ServerDiscovery;
          return yield* Effect.flip(discovery.discover(origin));
        }).pipe(
          Effect.provide(
            discoveryLayer(
              (request, _url, signal) => {
                stalledSignals.push(signal);
                let sentFirstChunk = false;
                const body = new ReadableStream<Uint8Array>({
                  pull(controller) {
                    if (!sentFirstChunk) {
                      sentFirstChunk = true;
                      controller.enqueue(new TextEncoder().encode('{"ver'));
                      Deferred.doneUnsafe(bodyStarted, Exit.void);
                      return;
                    }
                    return new Promise<void>(() => {});
                  },
                  cancel() {
                    stalledCancelled = true;
                  },
                });
                return Effect.succeed(
                  HttpClientResponse.fromWeb(
                    request,
                    new Response(body, {
                      status: 200,
                      headers: { "content-type": "application/json" },
                    }),
                  ),
                );
              },
              { requestTimeout: "500 millis", maxRetries: 0 },
            ),
          ),
          Effect.forkScoped,
        );

        yield* Deferred.await(bodyStarted);
        yield* TestClock.adjust("500 millis");
        expect(yield* Fiber.join(stalledFiber)).toEqual(
          new DiscoveryTransportError({ reason: "timeout" }),
        );
        expect(stalledSignals[0]?.aborted).toBe(true);
        expect(stalledCancelled).toBe(true);

        // Unbounded chunked or under-reported bodies stop as soon as bytes exceed 16 KiB.
        for (const headers of [
          { "content-type": "application/json" },
          { "content-type": "application/json", "content-length": "10" },
        ] as const) {
          let pulledChunks = 0;
          let streamCancelled = false;
          const signals: Array<AbortSignal> = [];
          const error = yield* Effect.gen(function* () {
            const discovery = yield* ServerDiscovery;
            return yield* Effect.flip(discovery.discover(origin));
          }).pipe(
            Effect.provide(
              discoveryLayer(
                (request, _url, signal) => {
                  signals.push(signal);
                  const chunk = new Uint8Array(4_096).fill(0x78);
                  const body = new ReadableStream<Uint8Array>({
                    pull(controller) {
                      pulledChunks += 1;
                      controller.enqueue(chunk);
                    },
                    cancel() {
                      streamCancelled = true;
                    },
                  });
                  return Effect.succeed(
                    HttpClientResponse.fromWeb(
                      request,
                      new Response(body, { status: 200, headers }),
                    ),
                  );
                },
                { maxRetries: 0 },
              ),
            ),
          );
          expect(error).toEqual(
            new InvalidDiscoveryPayload({ reason: "too_large" }),
          );
          expect(pulledChunks).toBeLessThanOrEqual(6);
          expect(streamCancelled).toBe(true);
          expect(signals[0]?.aborted).toBe(true);
        }
      }).pipe(Effect.scoped),
  );

  it.effect(
    "rejects unsupported transports before sending and enforces safe Fetch options over hostile RequestInit",
    () =>
      Effect.gen(function* () {
        const origin = yield* parseServerOrigin("https://read.example.org");
        const unsupportedProfiles: ReadonlyArray<DiscoveryTransportCapabilities> =
          [
            // Exact NativeHttpClient profile: follows redirects, sends cookies, no cache disable.
            {
              manualRedirects: false,
              omitAmbientCookies: false,
              disableCache: false,
              streamingAbort: true,
            },
            { ...FULL_CAPABILITIES, manualRedirects: false },
            { ...FULL_CAPABILITIES, omitAmbientCookies: false },
            { ...FULL_CAPABILITIES, disableCache: false },
            { ...FULL_CAPABILITIES, streamingAbort: false },
          ];

        for (const capabilities of unsupportedProfiles) {
          const calls = yield* Ref.make(0);
          const registry: Metric.MetricRegistry = new Map();
          const error = yield* Effect.gen(function* () {
            const discovery = yield* ServerDiscovery;
            return yield* Effect.flip(discovery.discover(origin));
          }).pipe(
            Effect.provide(
              discoveryLayer(
                (request) =>
                  Ref.update(calls, (n) => n + 1).pipe(
                    Effect.as(
                      HttpClientResponse.fromWeb(
                        request,
                        rawJson(makeConfig(origin)),
                      ),
                    ),
                  ),
                { maxRetries: 2 },
                capabilities,
              ),
            ),
            Effect.provideService(Metric.MetricRegistry, registry),
          );

          expect(error).toEqual(
            new DiscoveryTransportError({ reason: "unsupported_transport" }),
          );
          expect(yield* Ref.get(calls)).toBe(0);
          const snapshot = yield* Metric.snapshot.pipe(
            Effect.provideService(Metric.MetricRegistry, registry),
          );
          expect(
            snapshot.find((m) => m.id === "lyrid.discovery.attempts"),
          ).toBeUndefined();
          expect(
            snapshot.find(
              (m) =>
                m.id === "lyrid.discovery.requests" &&
                m.attributes?.outcome === "refused",
            )?.state,
          ).toMatchObject({ count: 1 });
        }

        // FetchDiscoveryTransportLive refuses React Native before calling fetch.
        let rnFetchCalls = 0;
        const rnError = yield* Effect.acquireUseRelease(
          Effect.sync(() => {
            const original = Object.getOwnPropertyDescriptor(
              globalThis,
              "navigator",
            );
            Object.defineProperty(globalThis, "navigator", {
              value: { product: "ReactNative" },
              configurable: true,
            });
            return original;
          }),
          () =>
            Effect.gen(function* () {
              const discovery = yield* ServerDiscovery;
              return yield* Effect.flip(discovery.discover(origin));
            }).pipe(
              Effect.provide(
                ServerDiscoveryLive.pipe(
                  Layer.provide(FetchDiscoveryTransportLive),
                ),
              ),
              Effect.provideService(FetchHttpClient.Fetch, () => {
                rnFetchCalls += 1;
                return Promise.resolve(rawJson(makeConfig(origin)));
              }),
            ),
          (original) =>
            Effect.sync(() => {
              if (original !== undefined) {
                Object.defineProperty(globalThis, "navigator", original);
              }
            }),
        );
        expect(rnError).toEqual(
          new DiscoveryTransportError({ reason: "unsupported_transport" }),
        );
        expect(rnFetchCalls).toBe(0);

        // FetchDiscoveryTransportLive overrides hostile outer RequestInit before calling fetch.
        const capturedInits: Array<globalThis.RequestInit | undefined> = [];
        const discovered = yield* Effect.gen(function* () {
          const discovery = yield* ServerDiscovery;
          return yield* discovery.discover(origin);
        }).pipe(
          Effect.provide(
            makeServerDiscoveryLayer({ maxRetries: 0 }).pipe(
              Layer.provide(FetchDiscoveryTransportLive),
            ),
          ),
          Effect.provideService(FetchHttpClient.RequestInit, {
            redirect: "follow",
            credentials: "include",
            cache: "force-cache",
            headers: {
              cookie: "ambient_session=secret",
              authorization: "Bearer ambient-secret",
            },
          }),
          Effect.provideService(FetchHttpClient.Fetch, (_input, init) => {
            capturedInits.push(init);
            return Promise.resolve(rawJson(makeConfig(origin)));
          }),
        );

        expect(discovered.serverOrigin).toBe(origin);
        expect(capturedInits).toHaveLength(1);
        const [init] = capturedInits;
        expect(init?.redirect).toBe("manual");
        expect(init?.credentials).toBe("omit");
        expect(init?.cache).toBe("no-store");
        const wireHeaders = new Headers(init?.headers);
        expect(wireHeaders.get("accept")).toBe("application/json");
        expect(wireHeaders.get("cache-control")).toBe("no-store");
        expect(wireHeaders.get("cookie")).toBeNull();
        expect(wireHeaders.get("authorization")).toBeNull();
        expect(wireHeaders.get("traceparent")).toBeNull();
        expect(wireHeaders.get("b3")).toBeNull();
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
    "verifies HTTP wire headers, cookie omission, and pre-redirect refusal over a local loopback server",
    () =>
      Effect.gen(function* () {
        const observedHeaders: Array<http.IncomingHttpHeaders> = [];
        const { origin } = yield* startLoopbackServer((req, res) => {
          observedHeaders.push(req.headers);
          if (req.url === "/api/mobile/config") {
            res.writeHead(200, {
              "content-type": "application/json",
              "set-cookie": "lyrid_ambient=secret; Path=/",
            });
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
          res.writeHead(404).end();
        });

        let intermediaryHits = 0;
        const { origin: intermediaryOrigin } = yield* startLoopbackServer(
          (_req, res) => {
            intermediaryHits += 1;
            res
              .writeHead(302, { location: `${origin}/api/mobile/config` })
              .end();
          },
        );

        const { origin: redirectOrigin } = yield* startLoopbackServer(
          (_req, res) => {
            res
              .writeHead(302, {
                location: `${intermediaryOrigin}/api/mobile/config`,
              })
              .end();
          },
        );

        const { origin: stalledBodyOrigin } = yield* startLoopbackServer(
          (_req, res) => {
            res.writeHead(200, { "content-type": "application/json" });
            res.write('{"version":');
          },
        );

        const { origin: oversizedChunkedOrigin } = yield* startLoopbackServer(
          (_req, res) => {
            res.writeHead(200, { "content-type": "application/json" });
            const chunk = "x".repeat(4_096);
            for (let index = 0; index < 8; index += 1) {
              res.write(chunk);
            }
          },
        );

        const fetchDiscovery = makeServerDiscoveryLayer({
          requestTimeout: "200 millis",
          maxRetries: 0,
        }).pipe(Layer.provide(FetchDiscoveryTransportLive));

        const loopbackOrigin = yield* parseServerOrigin(origin);
        const loopbackRedirectOrigin = yield* parseServerOrigin(redirectOrigin);
        const loopbackStalledOrigin =
          yield* parseServerOrigin(stalledBodyOrigin);
        const loopbackOversizedOrigin = yield* parseServerOrigin(
          oversizedChunkedOrigin,
        );

        yield* Effect.gen(function* () {
          const discovery = yield* ServerDiscovery;
          const discovered = yield* discovery.discover(loopbackOrigin);
          expect(discovered.authBaseUrl).toBe(`${origin}/api/auth`);
          // Second call verifies Set-Cookie from the first response is not echoed back.
          yield* discovery.discover(loopbackOrigin);
          expect(
            yield* Effect.flip(discovery.discover(loopbackRedirectOrigin)),
          ).toEqual(new DiscoveryRedirectRefused({ status: 302 }));
          expect(
            yield* Effect.flip(discovery.discover(loopbackStalledOrigin)),
          ).toEqual(new DiscoveryTransportError({ reason: "timeout" }));
          expect(
            yield* Effect.flip(discovery.discover(loopbackOversizedOrigin)),
          ).toEqual(new InvalidDiscoveryPayload({ reason: "too_large" }));
        }).pipe(Effect.provide(fetchDiscovery));

        expect(intermediaryHits).toBe(0);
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
