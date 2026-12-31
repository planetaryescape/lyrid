import { expect, it } from "@effect/vitest";
import { Native } from "@effect/ui-native";
import { makeNativeAuthTransport } from "../src/auth/NativeAuthTransport";
import {
  NATIVE_DEVICE_OWNER_AUTH_MODULE_NAME,
  NativeDeviceOwnerAuthenticationLive,
} from "../src/auth/NativeDeviceOwnerAuthentication";
import { DeviceOwnerAuthentication } from "../src/auth/AuthSession";
import {
  NATIVE_OFFLINE_READER_MODULE_NAME,
  NATIVE_OFFLINE_READER_PROTOCOL_VERSION,
  NativeOfflineReaderStoreLive,
  OfflineReaderStore,
} from "../src/auth/NativeOfflineReaderStore";
import {
  OfflineReaderSnapshot,
  ReaderId,
  SessionHandle,
  sessionHandleFor,
} from "../src/auth/AuthModels";
import { parseMobileServerConfig } from "../src/discovery/MobileServerConfig";
import {
  Duration,
  Effect,
  Layer,
  Metric,
  Option,
  Redacted,
  Schema,
} from "effect";
import {
  HttpClient,
  HttpClientError,
  HttpClientRequest,
  HttpClientResponse,
} from "effect/http";
import { OtlpExporter } from "effect/observability";
import { localTelemetry } from "../src/telemetry/Telemetry";
import {
  makeServerDiscoveryLayer,
  ServerDiscovery,
} from "../src/discovery/ServerDiscovery";
import {
  parseServerOrigin,
  sessionContainerKey,
} from "../src/discovery/ServerOrigin";
import { DiscoveryTransport } from "../src/discovery/DiscoveryTransport";
import {
  makePrivateAuthTransportLayer,
  PrivateAuthTransport,
} from "../src/auth/AuthTransport";
import {
  PrivateIdentityTransport,
  ReaderIdentityLayer,
} from "../src/identity/ReaderIdentity";

class ProviderFailure extends Schema.TaggedError<
  ProviderFailure,
  { readonly brand: unique symbol }
>()("ProviderFailure", { cause: Schema.Defect() }) {}

function captureOtlp<A, E>(effect: Effect.Effect<A, E>) {
  return Effect.gen(function* () {
    const deliveries: Array<{ url: string; body: string }> = [];
    const client = HttpClient.make((request) =>
      Effect.sync(() => {
        if (request.body._tag !== "Uint8Array") {
          throw new Error("Expected a serialized OTLP request");
        }
        deliveries.push({
          url: request.url,
          body: new TextDecoder().decode(request.body.body),
        });
        return HttpClientResponse.fromWeb(request, new Response("{}"));
      }),
    );
    yield* effect.pipe(
      Effect.andThen(Effect.flatMap(OtlpExporter.Flusher, (f) => f.flush)),
      Effect.provide(
        localTelemetry.pipe(
          Layer.provide(Layer.succeed(HttpClient.HttpClient, client)),
        ),
      ),
      Effect.provideService(Metric.MetricRegistry, new Map()),
    );
    return deliveries;
  });
}

it.live("exports fixed native auth spans without native failure details", () =>
  Effect.gen(function* () {
    const secret = "synthetic-native-auth-private-cause";
    const origin = yield* parseServerOrigin(
      "https://synthetic-native-private.example.test",
    );
    const config = yield* parseMobileServerConfig(origin, {
      version: 1,
      authBaseUrl: origin + "/api/auth",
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
    const device: Native.Device = {
      os: "ios",
      module: () => ({
        async sendRequest() {
          throw Object.assign(new Error(secret), {
            code: "storage",
            cause: new Error(secret),
          });
        },
        async cancelRequest() {},
        async clearCredentials() {},
      }),
      on: () => () => {},
      blur() {},
      color: (value) => value,
    };
    const deliveries = yield* captureOtlp(
      Effect.gen(function* () {
        const transport = yield* makeNativeAuthTransport(config);
        yield* Effect.scoped(
          Effect.result(
            transport.send(
              sessionHandleFor(config),
              HttpClientRequest.get(config.authBaseUrl + "/get-session"),
            ),
          ),
        );
        yield* transport.clearCredentials(sessionHandleFor(config));
      }).pipe(
        Effect.annotateSpans({ "native.failure": secret }),
        Effect.provideService(Native.Device, device),
      ),
    );
    const serialized = JSON.stringify(deliveries);
    for (const name of [
      "NativeAuthTransport.make",
      "NativeAuthTransport.send",
      "NativeAuthTransport.clearCredentials",
    ]) {
      expect(serialized).toContain(name);
    }
    expect(serialized).not.toContain(secret);
    expect(serialized).not.toContain("synthetic-native-private.example.test");
  }),
);

it.live(
  "exports device-owner evaluation spans without native failure details or prompt text",
  () =>
    Effect.gen(function* () {
      const secret = "synthetic-device-owner-private-cause";
      const reason = "synthetic-private-localized-reason";
      const device: Native.Device = {
        os: "ios",
        module: (name) =>
          name === NATIVE_DEVICE_OWNER_AUTH_MODULE_NAME
            ? {
                evaluatePolicy: () =>
                  Promise.reject(
                    new Error(secret, { cause: new Error(secret) }),
                  ),
                cancelRequest() {},
              }
            : undefined,
        on: () => () => {},
        blur() {},
        color: (value) => value,
      };
      const deliveries = yield* captureOtlp(
        Effect.gen(function* () {
          const auth = yield* DeviceOwnerAuthentication;
          yield* Effect.result(
            auth.evaluatePolicy({
              policy: "deviceOwnerAuthentication",
              localizedReason: reason,
            }),
          );
        }).pipe(
          Effect.annotateSpans({ "native.failure": secret }),
          Effect.provide(
            NativeDeviceOwnerAuthenticationLive.pipe(
              Layer.provide(Layer.succeed(Native.Device, device)),
            ),
          ),
        ),
      );
      const traces = deliveries
        .filter((entry) => entry.url.endsWith("/v1/traces"))
        .map((entry) => entry.body)
        .join("\n");
      expect(traces).toContain(
        '"name":"DeviceOwnerAuthentication.evaluatePolicy"',
      );
      expect(traces).not.toContain('"name":"Effect.operation"');
      const serialized = JSON.stringify(deliveries);
      expect(serialized).not.toContain(secret);
      expect(serialized).not.toContain(reason);
      expect(serialized).not.toContain("native.failure");
    }).pipe(Effect.scoped),
);

it.live(
  "exports fixed offline reader snapshot spans without handles, origins, reader ids, or native failure details",
  () =>
    Effect.gen(function* () {
      const host = "synthetic-offline-private.example.test";
      const secret = "synthetic-offline-store-private-path";
      const readerId = ReaderId.make("synthetic-private-offline-reader");
      const origin = yield* parseServerOrigin(`https://${host}`);
      const handle = SessionHandle.make(sessionContainerKey(origin));
      const snapshot = OfflineReaderSnapshot.make({
        serverOrigin: origin,
        sessionHandle: handle,
        readerId,
        isOwner: true,
        lastVerifiedAtMs: 1_700_000_000_000,
      });
      const device: Native.Device = {
        os: "ios",
        module: (name) =>
          name === NATIVE_OFFLINE_READER_MODULE_NAME
            ? {
                readOfflineReader: async () => {
                  throw new Error(secret);
                },
                writeOfflineReader: async () => ({
                  version: NATIVE_OFFLINE_READER_PROTOCOL_VERSION,
                  kind: "ok",
                }),
                clearOfflineReader: async () => ({
                  version: NATIVE_OFFLINE_READER_PROTOCOL_VERSION,
                  kind: "ok",
                }),
              }
            : undefined,
        on: () => () => {},
        blur() {},
        color: (value) => value,
      };
      const deliveries = yield* captureOtlp(
        Effect.gen(function* () {
          const store = yield* OfflineReaderStore;
          yield* store.writeOfflineReader(handle, snapshot);
          yield* Effect.exit(store.readOfflineReader(handle));
          yield* store.clearOfflineReader(handle);
        }).pipe(
          Effect.annotateSpans({
            "offline.handle": handle,
            "offline.reader": readerId,
          }),
          Effect.provide(
            NativeOfflineReaderStoreLive.pipe(
              Layer.provide(Layer.succeed(Native.Device, device)),
            ),
          ),
        ),
      );
      const traces = deliveries
        .filter((entry) => entry.url.endsWith("/v1/traces"))
        .map((entry) => entry.body)
        .join("\n");
      for (const name of [
        "OfflineReaderStore.write",
        "OfflineReaderStore.read",
        "OfflineReaderStore.clear",
      ]) {
        expect(traces).toContain(`"name":"${name}"`);
      }
      const serialized = JSON.stringify(deliveries);
      for (const forbidden of [
        host,
        origin,
        handle,
        readerId,
        secret,
        "offline.handle",
        "offline.reader",
      ]) {
        expect(serialized).not.toContain(forbidden);
      }
    }).pipe(Effect.scoped),
);

it.live(
  "exports discovery and identity operations without endpoints, credentials or reader details",
  () =>
    Effect.gen(function* () {
      const host = "synthetic-private-discovery.example.org";
      const secret = "synthetic-discovery-provider-cause";
      const origin = yield* parseServerOrigin(`https://${host}`);
      const jwt = "synthetic-private-identity-jwt";
      const readerId = "synthetic-private-reader-key";
      const reader = {
        isOwner: false,
        email: "synthetic-private-identity@example.org",
        name: "Synthetic private reader",
      };
      const replies: Array<unknown> = [reader, readerId];
      let offline = false;
      const client = HttpClient.make((request) => {
        if (offline)
          return Effect.fail(
            new HttpClientError.HttpClientError({
              reason: new HttpClientError.TransportError({
                request,
                cause: new Error(secret, { cause: new Error(secret) }),
              }),
            }),
          );
        const body = request.url.endsWith("/api/mobile/config")
          ? {
              version: 1,
              authBaseUrl: `${origin}/api/auth`,
              convexUrl: "https://synthetic-private.convex.cloud",
              convexSiteUrl: "https://synthetic-private.convex.site",
              capabilities: {
                password: true,
                passkey: true,
                twoFactor: true,
                browserPasskeySignIn: true,
                convexJwt: true,
                mobileProtocolVersions: [1],
              },
            }
          : { browserPasskeySignIn: true };
        return Effect.succeed(
          HttpClientResponse.fromWeb(
            request,
            new Response(JSON.stringify(body), {
              headers: { "content-type": "application/json" },
            }),
          ),
        );
      });
      const deliveries = yield* captureOtlp(
        Effect.gen(function* () {
          const discovery = yield* ServerDiscovery;
          const server = yield* discovery.discover(origin);
          yield* discovery.checkBrowserPasskeyHandoff(server);
          const authTransport = yield* PrivateAuthTransport;
          expect(
            yield* authTransport.resolveReader(server, Redacted.make(jwt)),
          ).toEqual(Option.some({ readerId, isOwner: reader.isOwner }));
          offline = true;
          yield* Effect.exit(discovery.discover(origin));
        }).pipe(
          Effect.annotateSpans({ "identity.jwt": jwt }),
          Effect.provide(
            Layer.mergeAll(
              makeServerDiscoveryLayer({ maxRetries: 0 }).pipe(
                Layer.provide(
                  Layer.succeed(DiscoveryTransport, {
                    client,
                    capabilities: {
                      manualRedirects: true,
                      omitAmbientCookies: true,
                      disableCache: true,
                      streamingAbort: true,
                    },
                  }),
                ),
              ),
              makePrivateAuthTransportLayer({
                send: () => Effect.die("unused"),
                clearCredentials: () => Effect.void,
                readOfflineReader: () => Effect.succeedNone,
                writeOfflineReader: () => Effect.void,
                clearOfflineReader: () => Effect.void,
              }).pipe(
                Layer.provide(
                  ReaderIdentityLayer.pipe(
                    Layer.provide(
                      Layer.succeed(PrivateIdentityTransport, {
                        capabilities: {
                          manualRedirects: true,
                          omitAmbientCookies: true,
                          disableCache: true,
                          abortable: true,
                          responseBody: { _tag: "Streaming" },
                        },
                        fetch: async () =>
                          Response.json({
                            status: "success",
                            value: replies.shift(),
                            logLines: [jwt],
                          }),
                      }),
                    ),
                  ),
                ),
              ),
            ),
          ),
        ),
      );
      const byPath = (path: string) =>
        deliveries
          .filter((entry) => entry.url.endsWith(path))
          .map((entry) => entry.body)
          .join("\n");
      const traces = byPath("/v1/traces");
      const logs = byPath("/v1/logs");
      const metrics = byPath("/v1/metrics");
      for (const name of [
        "ServerDiscovery.discover",
        "ServerDiscovery.checkBrowserPasskeyHandoff",
        "AuthTransport.resolveReader",
        "ReaderIdentity.resolveReader",
        "ReaderIdentity.query",
      ]) {
        expect(traces).toContain(`"name":"${name}"`);
      }
      for (const name of [
        "discovery.completed",
        "discovery.handoff.checked",
        "success",
        "failure",
      ]) {
        expect(logs).toContain(`"stringValue":"${name}"`);
      }
      for (const name of ["requests", "attempts", "duration"]) {
        expect(metrics).toContain(`"name":"lyrid.discovery.${name}"`);
      }
      expect(metrics).toContain('"unit":"ms"');
      const payload = [traces, logs, metrics].join("\n");
      for (const forbidden of [
        host,
        origin,
        "synthetic-private.convex",
        secret,
        jwt,
        readerId,
        reader.email,
        reader.name,
        "identity.jwt",
      ]) {
        expect(payload).not.toContain(forbidden);
      }
    }).pipe(Effect.scoped),
);

it.live(
  "exports correlated signals without private input or nested causes",
  () =>
    Effect.gen(function* () {
      const secret = "synthetic-private-reading-secret";
      const send = Effect.fn("App.checkRuntime")(function* () {
        yield* Metric.update(Metric.counter("lyrid.runtime.checks"), 1);
        yield* Metric.update(
          Metric.timer("lyrid.runtime.duration"),
          Duration.millis(4),
        );
        yield* Effect.logInfo("runtime.checked");
        yield* Effect.logError({ secret }).pipe(
          Effect.annotateLogs({ "exception.message": secret }),
        );
        return yield* new ProviderFailure({
          cause: new Error(secret, { cause: new Error(secret) }),
        });
      });
      const deliveries = yield* captureOtlp(
        send().pipe(
          Effect.annotateSpans({ "reading.text": secret }),
          Effect.exit,
        ),
      );
      expect(deliveries.some((entry) => entry.url.endsWith("/v1/traces"))).toBe(
        true,
      );
      expect(deliveries.some((entry) => entry.url.endsWith("/v1/logs"))).toBe(
        true,
      );
      expect(
        deliveries.some((entry) => entry.url.endsWith("/v1/metrics")),
      ).toBe(true);
      const payload = deliveries.map((entry) => entry.body).join("\n");
      expect(payload).toContain("App.checkRuntime");
      expect(payload).toContain("runtime.checked");
      expect(payload).toContain("lyrid.runtime.checks");
      expect(payload).toContain("lyrid.runtime.duration");
      expect(payload).toContain("traceId");
      expect(payload).not.toContain(secret);
      expect(payload).not.toContain("reading.text");
      expect(payload).not.toContain("exception.message");
    }).pipe(Effect.scoped),
);

it.live(
  "exports allowlisted auth spans, logs, attributes, and metrics while dropping unsafe values",
  () =>
    Effect.gen(function* () {
      const secret = "synthetic-auth-token-secret";
      const run = Effect.fn("AuthSession.signIn")(function* () {
        yield* Effect.annotateCurrentSpan("operation", "signIn");
        yield* Effect.annotateCurrentSpan("outcome", "success");
        yield* Effect.annotateCurrentSpan("user.email", secret);
        yield* Metric.update(
          Metric.withAttributes(Metric.counter("lyrid.auth.operations"), {
            operation: "signIn",
            outcome: "success",
          }),
          1,
        );
        yield* Metric.update(Metric.counter("lyrid.auth.token_renewals"), 1);
        yield* Metric.update(
          Metric.timer("lyrid.auth.duration"),
          Duration.millis(7),
        );
        yield* Effect.logInfo("auth.operation.completed").pipe(
          Effect.annotateLogs({
            operation: "signIn",
            outcome: "success",
            token: secret,
          }),
        );
      });
      const deliveries = yield* captureOtlp(run());
      const byPath = (suffix: string) =>
        deliveries
          .filter((entry) => entry.url.endsWith(suffix))
          .map((entry) => entry.body)
          .join("\n");
      const traces = byPath("/v1/traces");
      const logs = byPath("/v1/logs");
      const metrics = byPath("/v1/metrics");
      expect(traces).toContain('"name":"AuthSession.signIn"');
      expect(traces).toContain('"key":"operation"');
      expect(traces).toContain('"stringValue":"signIn"');
      expect(logs).toContain('"stringValue":"auth.operation.completed"');
      expect(logs).toContain('"key":"operation"');
      expect(metrics).toContain('"name":"lyrid.auth.operations"');
      expect(metrics).toContain('"name":"lyrid.auth.token_renewals"');
      expect(metrics).toContain('"name":"lyrid.auth.duration"');
      expect(metrics).toContain('"unit":"ms"');
      const all = [traces, logs, metrics].join("\n");
      expect(all).not.toContain(secret);
      expect(all).not.toContain("user.email");
      expect(all).not.toContain('"key":"token"');
    }).pipe(Effect.scoped),
);
