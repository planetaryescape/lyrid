import http from "node:http";
import { Native } from "@effect/ui-native";
import { TestDevice } from "@effect/ui-native/testing";
import { describe, expect, it } from "@effect/vitest";
import { Deferred, Effect, Exit, Fiber, Layer, Scope, Stream } from "effect";
import { Base64 } from "effect/encoding";
import { HttpClientRequest } from "effect/http";
import { TestClock } from "effect/testing";
import { DiscoveryTransport } from "../src/discovery/DiscoveryTransport";
import {
  InvalidDiscoveryPayload,
  MAX_DISCOVERY_RESPONSE_BYTES,
  UnsupportedServer,
} from "../src/discovery/MobileServerConfig";
import {
  NATIVE_DISCOVERY_EVENT_NAME,
  NATIVE_DISCOVERY_MODULE_NAME,
  NATIVE_DISCOVERY_PROTOCOL_VERSION,
  NativeDiscoveryTransportLive,
} from "../src/discovery/NativeDiscoveryTransport";
import {
  DiscoveryRedirectRefused,
  DiscoveryTransportError,
  makeServerDiscoveryLayer,
  ServerDiscovery,
  ServerDiscoveryLive,
} from "../src/discovery/ServerDiscovery";
import { parseServerOrigin } from "../src/discovery/ServerOrigin";

function makeConfig(origin: string): Record<string, unknown> {
  const isLoopback = origin.startsWith("http://");
  return {
    version: 1,
    authBaseUrl: `${origin}/api/auth`,
    convexUrl: isLoopback
      ? "http://127.0.0.1:3210"
      : "https://fixture-reader.convex.cloud",
    convexSiteUrl: isLoopback
      ? "http://127.0.0.1:3211"
      : "https://fixture-reader.convex.site",
    capabilities: {
      password: true,
      passkey: true,
      twoFactor: true,
      browserPasskeySignIn: true,
      convexJwt: true,
      mobileProtocolVersions: [1],
    },
  };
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
          const address = server.address();
          if (address === null || typeof address === "string") {
            resume(Effect.die("Expected a bound loopback TCP server"));
            return;
          }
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

interface FakeNativeBridge {
  readonly device: Native.Device;
  readonly emit: (payload: unknown) => void;
  readonly started: Array<{
    readonly requestId: string;
    readonly url: string;
    readonly maxBytes: number;
  }>;
  readonly cancelled: Array<string>;
  readonly getListenerCount: () => number;
  readonly getSubscribedCount: () => number;
}

function makeFakeNativeDevice(options: {
  readonly os?: string;
  readonly omitModule?: boolean;
  readonly onStart?: (
    requestId: string,
    url: string,
    maxBytes: number,
    emit: (payload: unknown) => void,
  ) => void;
  readonly onCancel?: (
    requestId: string,
    emit: (payload: unknown) => void,
  ) => void;
}): FakeNativeBridge {
  const listeners = new Set<(payload: unknown) => void>();
  const started: Array<{
    readonly requestId: string;
    readonly url: string;
    readonly maxBytes: number;
  }> = [];
  const cancelled: Array<string> = [];
  let listenerCount = 0;

  const emit = (payload: unknown) => {
    if (listenerCount <= 0) return;
    for (const listener of Array.from(listeners)) {
      listener(payload);
    }
  };

  const nativeModule = {
    startRequest(requestId: string, url: string, maxBytes: number) {
      started.push({ requestId, url, maxBytes });
      options.onStart?.(requestId, url, maxBytes, emit);
    },
    cancelRequest(requestId: string) {
      cancelled.push(requestId);
      options.onCancel?.(requestId, emit);
    },
    addListener(_eventName: string) {
      listenerCount += 1;
    },
    removeListeners(count: number) {
      listenerCount = Math.max(0, listenerCount - count);
    },
  };

  const device: Native.Device = {
    os: options.os ?? "ios",
    on(event, listener) {
      if (event !== NATIVE_DISCOVERY_EVENT_NAME) return () => {};
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    module(name) {
      if (options.omitModule || name !== NATIVE_DISCOVERY_MODULE_NAME) {
        return undefined;
      }
      return nativeModule;
    },
    blur() {},
    color(value) {
      return value;
    },
  };

  return {
    device,
    emit,
    started,
    cancelled,
    getListenerCount: () => listenerCount,
    getSubscribedCount: () => listeners.size,
  };
}

/**
 * Node `http.request` bridge mirroring Swift `DiscoveryTransportEngine`'s exact
 * event protocol (manual redirects, no cookies, no cache, bounded streaming
 * chunks, immediate abort on cancelRequest).
 */
function makeLoopbackNativeBridge(): FakeNativeBridge {
  const active = new Map<string, http.ClientRequest>();

  return makeFakeNativeDevice({
    onStart(requestId, rawUrl, maxBytes, emit) {
      const target = new URL(rawUrl);
      const boundedMax = Math.min(
        Math.max(1, maxBytes),
        MAX_DISCOVERY_RESPONSE_BYTES,
      );
      let receivedBytes = 0;
      let finished = false;

      const req = http.request(
        target,
        {
          method: "GET",
          headers: {
            accept: "application/json",
            "cache-control": "no-store",
          },
        },
        (res) => {
          if (finished) return;
          const headers: Record<string, string> = {};
          for (const [key, value] of Object.entries(res.headers)) {
            if (typeof value === "string") headers[key.toLowerCase()] = value;
            else if (Array.isArray(value)) {
              headers[key.toLowerCase()] = value.join(", ");
            }
          }
          emit({
            version: NATIVE_DISCOVERY_PROTOCOL_VERSION,
            requestId,
            kind: "response",
            status: res.statusCode ?? 0,
            url: rawUrl,
            headers,
          });

          const declaredLength = Number(headers["content-length"]);
          if (Number.isFinite(declaredLength) && declaredLength > boundedMax) {
            finished = true;
            active.delete(requestId);
            req.destroy();
            emit({
              version: NATIVE_DISCOVERY_PROTOCOL_VERSION,
              requestId,
              kind: "error",
              code: "response_too_large",
            });
            return;
          }

          res.on("data", (chunk: Buffer) => {
            if (finished) return;
            const bytes = new Uint8Array(
              chunk.buffer,
              chunk.byteOffset,
              chunk.byteLength,
            );
            const overflowCap = boundedMax + 1;
            if (receivedBytes + bytes.byteLength <= boundedMax) {
              receivedBytes += bytes.byteLength;
              emit({
                version: NATIVE_DISCOVERY_PROTOCOL_VERSION,
                requestId,
                kind: "chunk",
                dataBase64: Base64.encode(bytes),
              });
              return;
            }
            const remaining = Math.max(0, overflowCap - receivedBytes);
            if (remaining > 0) {
              emit({
                version: NATIVE_DISCOVERY_PROTOCOL_VERSION,
                requestId,
                kind: "chunk",
                dataBase64: Base64.encode(bytes.subarray(0, remaining)),
              });
            }
            finished = true;
            active.delete(requestId);
            req.destroy();
            emit({
              version: NATIVE_DISCOVERY_PROTOCOL_VERSION,
              requestId,
              kind: "error",
              code: "response_too_large",
            });
          });

          res.on("end", () => {
            if (finished) return;
            finished = true;
            active.delete(requestId);
            emit({
              version: NATIVE_DISCOVERY_PROTOCOL_VERSION,
              requestId,
              kind: "complete",
            });
          });
        },
      );

      req.on("error", () => {
        if (finished) return;
        finished = true;
        active.delete(requestId);
        emit({
          version: NATIVE_DISCOVERY_PROTOCOL_VERSION,
          requestId,
          kind: "error",
          code: "network",
        });
      });

      active.set(requestId, req);
      req.end();
    },
    onCancel(requestId, emit) {
      const req = active.get(requestId);
      if (req === undefined) return;
      active.delete(requestId);
      req.destroy();
      emit({
        version: NATIVE_DISCOVERY_PROTOCOL_VERSION,
        requestId,
        kind: "error",
        code: "cancelled",
      });
    },
  });
}

describe("NativeDiscoveryTransport", () => {
  it.effect(
    "isolates concurrent layer requests and cancels interruption before headers",
    () =>
      Effect.gen(function* () {
        const bothStarted = yield* Deferred.make<void>();
        let starts = 0;
        const bridge = makeFakeNativeDevice({
          onStart() {
            starts += 1;
            if (starts === 2) Deferred.doneUnsafe(bothStarted, Exit.void);
          },
        });
        const layer = NativeDiscoveryTransportLive.pipe(
          Layer.provide(Layer.succeed(Native.Device, bridge.device)),
        );
        const scope = yield* Effect.scope;
        const first = yield* Layer.buildWithScope(layer, scope);
        const second = yield* Layer.buildWithScope(layer, scope);
        const request = Effect.gen(function* () {
          const transport = yield* DiscoveryTransport;
          return yield* transport.client.get(
            "https://read.example.org/api/mobile/config",
          );
        });
        const firstFiber = yield* request.pipe(
          Effect.provide(first),
          Effect.forkScoped,
        );
        const secondFiber = yield* request.pipe(
          Effect.provide(second),
          Effect.forkScoped,
        );
        yield* Deferred.await(bothStarted);
        const firstId = bridge.started[0]?.requestId;
        const secondId = bridge.started[1]?.requestId;
        expect(firstId).toBeDefined();
        expect(secondId).toBeDefined();
        expect(firstId).not.toBe(secondId);
        yield* Fiber.interrupt(firstFiber);
        expect(bridge.cancelled).toEqual([firstId]);
        bridge.emit({
          version: NATIVE_DISCOVERY_PROTOCOL_VERSION,
          requestId: secondId,
          kind: "response",
          status: 204,
          url: "https://read.example.org/api/mobile/config",
          headers: {},
        });
        bridge.emit({
          version: NATIVE_DISCOVERY_PROTOCOL_VERSION,
          requestId: secondId,
          kind: "complete",
        });
        expect((yield* Fiber.join(secondFiber)).status).toBe(204);
      }).pipe(Effect.scoped),
  );

  it.live(
    "completes discovery and handoff probes over loopback with manual redirects, cookie omission, and bounded streaming",
    () =>
      Effect.gen(function* () {
        const observedHeaders: Array<http.IncomingHttpHeaders> = [];
        const { origin } = yield* startLoopbackServer((req, res) => {
          observedHeaders.push(req.headers);
          if (req.url === "/api/mobile/config") {
            res.writeHead(200, {
              "content-type": "application/json; charset=utf-8",
              "set-cookie": "lyrid_ambient=secret; Path=/",
            });
            const body = Buffer.from(
              JSON.stringify(makeConfig(origin)),
              "utf8",
            );
            res.write(body.subarray(0, 17));
            res.end(body.subarray(17));
            return;
          }
          if (req.url === "/api/auth/ios-handoff/capabilities") {
            res.writeHead(200, { "content-type": "application/json" });
            res.end(JSON.stringify({ browserPasskeySignIn: true }));
            return;
          }
          res.writeHead(404).end();
        });

        let redirectTargetHits = 0;
        const { origin: targetOrigin } = yield* startLoopbackServer(
          (_req, res) => {
            redirectTargetHits += 1;
            res.writeHead(200, { "content-type": "application/json" });
            res.end(JSON.stringify(makeConfig(targetOrigin)));
          },
        );
        const { origin: redirectOrigin } = yield* startLoopbackServer(
          (_req, res) => {
            res
              .writeHead(302, {
                location: `${targetOrigin}/api/mobile/config`,
              })
              .end();
          },
        );

        const { origin: stalledOrigin } = yield* startLoopbackServer(
          (_req, res) => {
            res.writeHead(200, { "content-type": "application/json" });
            res.write('{"version":');
          },
        );

        const { origin: oversizedOrigin } = yield* startLoopbackServer(
          (_req, res) => {
            res.writeHead(200, { "content-type": "application/json" });
            const chunk = "x".repeat(4_096);
            for (let index = 0; index < 8; index += 1) {
              res.write(chunk);
            }
          },
        );

        const bridge = makeLoopbackNativeBridge();
        const discoveryLayer = makeServerDiscoveryLayer({
          requestTimeout: "200 millis",
          maxRetries: 0,
        }).pipe(
          Layer.provide(NativeDiscoveryTransportLive),
          Layer.provide(Layer.succeed(Native.Device, bridge.device)),
        );

        const loopbackOrigin = yield* parseServerOrigin(origin);
        const loopbackRedirect = yield* parseServerOrigin(redirectOrigin);
        const loopbackStalled = yield* parseServerOrigin(stalledOrigin);
        const loopbackOversized = yield* parseServerOrigin(oversizedOrigin);

        yield* Effect.gen(function* () {
          const discovery = yield* ServerDiscovery;
          const server = yield* discovery.discover(loopbackOrigin);
          expect(server.authBaseUrl).toBe(`${origin}/api/auth`);

          const handoff = yield* discovery.checkBrowserPasskeyHandoff(server);
          expect(handoff).toEqual({ browserPasskeySignIn: true });

          expect(
            yield* Effect.flip(discovery.discover(loopbackRedirect)),
          ).toEqual(new DiscoveryRedirectRefused({ status: 302 }));
          expect(
            yield* Effect.flip(discovery.discover(loopbackStalled)),
          ).toEqual(new DiscoveryTransportError({ reason: "timeout" }));
          expect(
            yield* Effect.flip(discovery.discover(loopbackOversized)),
          ).toEqual(new InvalidDiscoveryPayload({ reason: "too_large" }));
        }).pipe(Effect.provide(discoveryLayer));

        expect(redirectTargetHits).toBe(0);
        expect(observedHeaders).toHaveLength(2);
        for (const headers of observedHeaders) {
          expect(headers.accept).toBe("application/json");
          expect(headers["cache-control"]).toBe("no-store");
          expect(headers.cookie).toBeUndefined();
          expect(headers.authorization).toBeUndefined();
        }
        expect(bridge.cancelled.length).toBeGreaterThanOrEqual(2);
        expect(bridge.getListenerCount()).toBe(0);
        expect(bridge.getSubscribedCount()).toBe(0);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "streams split UTF-8 chunks, aborts on TestClock timeout and fiber interruption, and cleans up on scope release",
    () =>
      Effect.gen(function* () {
        const origin = yield* parseServerOrigin("https://read.example.org");
        const started = yield* Deferred.make<string>();

        const bridge = makeFakeNativeDevice({
          onStart(requestId, url, _maxBytes, emit) {
            if (url.endsWith("/api/mobile/config")) {
              emit({
                version: NATIVE_DISCOVERY_PROTOCOL_VERSION,
                requestId,
                kind: "response",
                status: 200,
                url,
                headers: { "content-type": "application/json" },
              });
              // Split multi-byte UTF-8 sequence inside an ignored field across two chunks.
              const bytes = new TextEncoder().encode(
                JSON.stringify({
                  ...makeConfig(origin),
                  note: "caf\u00e9",
                }),
              );
              const splitAt = bytes.indexOf(0xc3) + 1;
              emit({
                version: NATIVE_DISCOVERY_PROTOCOL_VERSION,
                requestId,
                kind: "chunk",
                dataBase64: Base64.encode(bytes.subarray(0, splitAt)),
              });
              emit({
                version: NATIVE_DISCOVERY_PROTOCOL_VERSION,
                requestId,
                kind: "chunk",
                dataBase64: Base64.encode(bytes.subarray(splitAt)),
              });
              emit({
                version: NATIVE_DISCOVERY_PROTOCOL_VERSION,
                requestId,
                kind: "complete",
              });
              return;
            }
            // Stalled handoff request for timeout and scope-release checks.
            Deferred.doneUnsafe(started, Exit.succeed(requestId));
            emit({
              version: NATIVE_DISCOVERY_PROTOCOL_VERSION,
              requestId,
              kind: "response",
              status: 200,
              url,
              headers: { "content-type": "application/json" },
            });
            emit({
              version: NATIVE_DISCOVERY_PROTOCOL_VERSION,
              requestId,
              kind: "chunk",
              dataBase64: Base64.encode(new TextEncoder().encode('{"bro')),
            });
          },
        });

        const scope = yield* Scope.make();
        const context = yield* Layer.buildWithScope(
          makeServerDiscoveryLayer({
            requestTimeout: "500 millis",
            maxRetries: 0,
          }).pipe(
            Layer.provide(NativeDiscoveryTransportLive),
            Layer.provide(Layer.succeed(Native.Device, bridge.device)),
          ),
          scope,
        );

        expect(bridge.getListenerCount()).toBe(1);
        expect(bridge.getSubscribedCount()).toBe(1);

        const server = yield* Effect.gen(function* () {
          const discovery = yield* ServerDiscovery;
          return yield* discovery.discover(origin);
        }).pipe(Effect.provide(context));
        expect(server.serverOrigin).toBe(origin);

        // Stalled streaming body times out deterministically under TestClock and cancels native.
        const timeoutFiber = yield* Effect.gen(function* () {
          const discovery = yield* ServerDiscovery;
          return yield* Effect.flip(
            discovery.checkBrowserPasskeyHandoff(server),
          );
        }).pipe(Effect.provide(context), Effect.forkScoped);

        const stalledId = yield* Deferred.await(started);
        yield* TestClock.adjust("500 millis");
        expect(yield* Fiber.join(timeoutFiber)).toEqual(
          new DiscoveryTransportError({ reason: "timeout" }),
        );
        expect(bridge.cancelled).toContain(stalledId);

        // Closing the transport layer scope aborts any active request and detaches listeners.
        yield* Scope.close(scope, Exit.void);
        expect(bridge.getListenerCount()).toBe(0);
        expect(bridge.getSubscribedCount()).toBe(0);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "refuses unsupported runtimes, non-GET or non-discovery requests, and aborts active requests on layer close",
    () =>
      Effect.gen(function* () {
        const origin = yield* parseServerOrigin("https://read.example.org");

        // Default TestDevice.layer("ios") lacks LyridDiscoveryTransport -> fail closed.
        const missingError = yield* Effect.gen(function* () {
          const discovery = yield* ServerDiscovery;
          return yield* Effect.flip(discovery.discover(origin));
        }).pipe(
          Effect.provide(
            ServerDiscoveryLive.pipe(
              Layer.provide(NativeDiscoveryTransportLive),
              Layer.provide(TestDevice.layer("ios")),
            ),
          ),
        );
        expect(missingError).toEqual(
          new DiscoveryTransportError({ reason: "unsupported_transport" }),
        );

        // Non-iOS device refuses even if a module happens to exist.
        const androidBridge = makeFakeNativeDevice({ os: "android" });
        const androidError = yield* Effect.gen(function* () {
          const discovery = yield* ServerDiscovery;
          return yield* Effect.flip(discovery.discover(origin));
        }).pipe(
          Effect.provide(
            ServerDiscoveryLive.pipe(
              Layer.provide(NativeDiscoveryTransportLive),
              Layer.provide(Layer.succeed(Native.Device, androidBridge.device)),
            ),
          ),
        );
        expect(androidError).toEqual(
          new DiscoveryTransportError({ reason: "unsupported_transport" }),
        );
        expect(androidBridge.started).toHaveLength(0);

        // Arbitrary privileged URLs, POST requests, and bodies are rejected before hitting native.
        const guardBridge = makeFakeNativeDevice({});
        const guardScope = yield* Scope.make();
        const guardContext = yield* Layer.buildWithScope(
          NativeDiscoveryTransportLive.pipe(
            Layer.provide(Layer.succeed(Native.Device, guardBridge.device)),
          ),
          guardScope,
        );

        const rejectedRequests = [
          HttpClientRequest.post("https://read.example.org/api/mobile/config"),
          HttpClientRequest.get("https://read.example.org/admin"),
          HttpClientRequest.get(
            "https://read.example.org/api/mobile/config?x=1",
          ),
          HttpClientRequest.get("http://read.example.org/api/mobile/config"),
          HttpClientRequest.get(
            "https://user:pass@read.example.org/api/mobile/config",
          ),
          HttpClientRequest.get(
            "https://read.example.org/ios-handoff/capabilities",
          ),
        ];

        for (const req of rejectedRequests) {
          const failure = yield* Effect.gen(function* () {
            const transport = yield* DiscoveryTransport;
            return yield* Effect.flip(transport.client.execute(req));
          }).pipe(Effect.provide(guardContext));
          expect(failure.reason._tag).toBe("TransportError");
        }
        expect(guardBridge.started).toHaveLength(0);

        // Start a hanging request, emit malformed events (ignored), then close scope -> cancels native.
        const hangFiber = yield* Effect.gen(function* () {
          const transport = yield* DiscoveryTransport;
          return yield* Effect.flip(
            transport.client.execute(
              HttpClientRequest.get(
                "https://read.example.org/api/mobile/config",
              ),
            ),
          );
        }).pipe(Effect.provide(guardContext), Effect.forkScoped);

        yield* Effect.yieldNow;
        expect(guardBridge.started).toHaveLength(1);
        const activeId = guardBridge.started[0]?.requestId;
        expect(activeId).toBeDefined();

        // Malformed envelopes are ignored cleanly.
        guardBridge.emit({ version: 2, requestId: activeId, kind: "complete" });
        guardBridge.emit({ garbage: true });
        guardBridge.emit(null);

        yield* Scope.close(guardScope, Exit.void);
        const hangError = yield* Fiber.join(hangFiber);
        expect(hangError.reason._tag).toBe("TransportError");
        expect(guardBridge.cancelled).toContain(activeId);
        expect(guardBridge.getListenerCount()).toBe(0);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "enforces TS-side byte bound, aborts on early stream close, and rejects invalid base64 chunks",
    () =>
      Effect.gen(function* () {
        let handoffCalls = 0;
        const bridge = makeFakeNativeDevice({
          onStart(requestId, url, _maxBytes, emit) {
            emit({
              version: NATIVE_DISCOVERY_PROTOCOL_VERSION,
              requestId,
              kind: "response",
              status: 200,
              url,
              headers: { "content-type": "application/json" },
            });
            if (url.endsWith("/api/mobile/config")) {
              // Emit more than 16 KiB to verify TS-side hard cap and native cancellation.
              const oversized = new Uint8Array(
                MAX_DISCOVERY_RESPONSE_BYTES + 1024,
              ).fill(0x61);
              emit({
                version: NATIVE_DISCOVERY_PROTOCOL_VERSION,
                requestId,
                kind: "chunk",
                dataBase64: Base64.encode(oversized),
              });
              return;
            }
            handoffCalls += 1;
            if (handoffCalls === 1) {
              // Emit one valid chunk then wait for early consumer close.
              emit({
                version: NATIVE_DISCOVERY_PROTOCOL_VERSION,
                requestId,
                kind: "chunk",
                dataBase64: Base64.encode(
                  new TextEncoder().encode('{"ok":true}'),
                ),
              });
              return;
            }
            // Emit invalid base64 to verify decode failure and native cancellation.
            emit({
              version: NATIVE_DISCOVERY_PROTOCOL_VERSION,
              requestId,
              kind: "chunk",
              dataBase64: "%%%invalid%%%",
            });
          },
        });

        const layer = NativeDiscoveryTransportLive.pipe(
          Layer.provide(Layer.succeed(Native.Device, bridge.device)),
        );

        // Oversized chunk from native fails discovery as too_large and cancels native.
        const origin = yield* parseServerOrigin("https://read.example.org");
        const tooLargeError = yield* Effect.gen(function* () {
          const discovery = yield* ServerDiscovery;
          return yield* Effect.flip(discovery.discover(origin));
        }).pipe(
          Effect.provide(
            makeServerDiscoveryLayer({ maxRetries: 0 }).pipe(
              Layer.provide(layer),
            ),
          ),
        );
        expect(tooLargeError).toEqual(
          new InvalidDiscoveryPayload({ reason: "too_large" }),
        );
        expect(bridge.cancelled.length).toBeGreaterThanOrEqual(1);

        // Early stream take(1) cancels the still-open native request on stream release.
        const taken = yield* Effect.gen(function* () {
          const transport = yield* DiscoveryTransport;
          const response = yield* transport.client.execute(
            HttpClientRequest.get(
              "https://read.example.org/api/auth/ios-handoff/capabilities",
            ),
          );
          return yield* Stream.runCollect(Stream.take(response.stream, 1));
        }).pipe(Effect.provide(layer));
        expect(taken).toHaveLength(1);
        expect(bridge.cancelled).toHaveLength(2);

        // Invalid base64 chunk fails with DecodeError and cancels native.
        const invalidChunkError = yield* Effect.gen(function* () {
          const transport = yield* DiscoveryTransport;
          const response = yield* transport.client.execute(
            HttpClientRequest.get(
              "https://read.example.org/api/auth/ios-handoff/capabilities",
            ),
          );
          return yield* Effect.flip(Stream.runDrain(response.stream));
        }).pipe(Effect.provide(layer));
        expect(invalidChunkError.reason._tag).toBe("DecodeError");
        expect(bridge.cancelled).toHaveLength(3);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "classifies 404 responses cleanly and maps native error events without leaking hosts",
    () =>
      Effect.gen(function* () {
        const secretHost = "secret-native-host-91b2.example.org";
        const origin = yield* parseServerOrigin(`https://${secretHost}`);
        let call = 0;

        const bridge = makeFakeNativeDevice({
          onStart(requestId, url, _maxBytes, emit) {
            call += 1;
            if (call === 1) {
              emit({
                version: NATIVE_DISCOVERY_PROTOCOL_VERSION,
                requestId,
                kind: "response",
                status: 404,
                url,
                headers: {},
              });
              emit({
                version: NATIVE_DISCOVERY_PROTOCOL_VERSION,
                requestId,
                kind: "complete",
              });
              return;
            }
            emit({
              version: NATIVE_DISCOVERY_PROTOCOL_VERSION,
              requestId,
              kind: "error",
              code: "network",
            });
          },
        });

        const layer = makeServerDiscoveryLayer({ maxRetries: 0 }).pipe(
          Layer.provide(NativeDiscoveryTransportLive),
          Layer.provide(Layer.succeed(Native.Device, bridge.device)),
        );

        const missing = yield* Effect.gen(function* () {
          const discovery = yield* ServerDiscovery;
          return yield* Effect.flip(discovery.discover(origin));
        }).pipe(Effect.provide(layer));
        expect(missing).toEqual(
          new UnsupportedServer({ reason: "missing_config", status: 404 }),
        );

        const failed = yield* Effect.gen(function* () {
          const discovery = yield* ServerDiscovery;
          return yield* Effect.flip(discovery.discover(origin));
        }).pipe(Effect.provide(layer));
        expect(failed).toEqual(
          new DiscoveryTransportError({ reason: "network" }),
        );
        expect(JSON.stringify(failed)).not.toContain(secretHost);
      }),
  );
});
