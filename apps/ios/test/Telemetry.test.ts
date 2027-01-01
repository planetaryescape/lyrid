import { expect, it } from "@effect/vitest";
import { Native, NativeRouter } from "@effect/ui-native";
import { TestDevice } from "@effect/ui-native/testing";
import {
  makeNativeAuthTransport,
  NATIVE_AUTH_MODULE_NAME,
} from "../src/auth/NativeAuthTransport";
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
  AdmittedReader,
  OfflineReaderSnapshot,
  ReaderId,
  SessionHandle,
  sessionHandleFor,
} from "../src/auth/AuthModels";
import { makeAuthSessionLayer } from "../src/auth/AuthSession";
import { parseMobileServerConfig } from "../src/discovery/MobileServerConfig";
import {
  Duration,
  Effect,
  Layer,
  Metric,
  Option,
  Redacted,
  Schema,
  Struct,
} from "effect";
import {
  HttpClient,
  HttpClientError,
  HttpClientRequest,
  HttpClientResponse,
} from "effect/http";
import { OtlpExporter } from "effect/observability";
import { Route } from "effect/ui";
import { Locator, Play, TestHost } from "effect/ui/testing";
import { AccountSessionHostLive } from "../src/app/AccountSessionHost";
import { AppRoute } from "../src/app/Routes";
import { ServerScreen } from "../src/app/ServerScreen";
import { CheckServer, SelectServer } from "../src/app/ServerSelection";
import { CancelTwoFactor, SubmitSignIn } from "../src/app/SignInCommand";
import { SignInScreen } from "../src/app/SignInScreen";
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
  AUTH_PATHS,
  makePrivateAuthTransportLayer,
  PrivateAuthTransport,
} from "../src/auth/AuthTransport";
import {
  PrivateIdentityTransport,
  ReaderIdentityLayer,
} from "../src/identity/ReaderIdentity";
import { LocalAccountKey } from "../src/library/AccountKey";
import {
  LibraryPersistence,
  LibraryPersistenceError,
  StoreRevision,
} from "../src/library/LibraryPersistence";
import {
  ReadingLibrary,
  ReadingLibraryLive,
} from "../src/library/ReadingLibrary";
import {
  decodeStory,
  encodeStoredStoryRow,
  type EncodedStoredStoryRow,
} from "../src/story/StoryCodec";
import { StoryId } from "../src/story/SwiftPrimitives";
import { emptySavedServerLayer } from "./SavedServerFixture";

class ProviderFailure extends Schema.TaggedError<
  ProviderFailure,
  { readonly brand: unique symbol }
>()("ProviderFailure", { cause: Schema.Defect() }) {}

type CapturedDelivery = { readonly url: string; readonly body: string };

const OtlpTraceId = Schema.String.check(Schema.isPattern(/^[0-9a-f]{32}$/));
const OtlpSpanId = Schema.String.check(Schema.isPattern(/^[0-9a-f]{16}$/));

const OtlpSpanRecord = Schema.Struct({
  traceId: OtlpTraceId,
  spanId: OtlpSpanId,
  parentSpanId: Schema.optionalKey(OtlpSpanId),
  name: Schema.String,
});
type OtlpSpanRecord = Schema.Schema.Type<typeof OtlpSpanRecord>;

const decodeOtlpTraces = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      resourceSpans: Schema.Array(
        Schema.Struct({
          scopeSpans: Schema.Array(
            Schema.Struct({
              spans: Schema.Array(OtlpSpanRecord),
            }),
          ),
        }),
      ),
    }),
  ),
);

const decodeOtlpLogs = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      resourceLogs: Schema.Array(
        Schema.Struct({
          scopeLogs: Schema.Array(
            Schema.Struct({
              logRecords: Schema.Array(
                Schema.Struct({
                  body: Schema.Struct({
                    stringValue: Schema.String,
                  }),
                  traceId: Schema.optionalKey(OtlpTraceId),
                  spanId: Schema.optionalKey(OtlpSpanId),
                }),
              ),
            }),
          ),
        }),
      ),
    }),
  ),
);

function exportedSpans(deliveries: ReadonlyArray<CapturedDelivery>) {
  return deliveries
    .filter((entry) => entry.url.endsWith("/v1/traces"))
    .flatMap((entry) => decodeOtlpTraces(entry.body).resourceSpans)
    .flatMap((resourceSpan) => resourceSpan.scopeSpans)
    .flatMap((scopeSpan) => scopeSpan.spans);
}

function exportedLogs(deliveries: ReadonlyArray<CapturedDelivery>) {
  return deliveries
    .filter((entry) => entry.url.endsWith("/v1/logs"))
    .flatMap((entry) => decodeOtlpLogs(entry.body).resourceLogs)
    .flatMap((resourceLog) => resourceLog.scopeLogs)
    .flatMap((scopeLog) => scopeLog.logRecords);
}

function linkedChildren(
  spans: ReadonlyArray<OtlpSpanRecord>,
  parents: ReadonlyArray<OtlpSpanRecord>,
  name: string,
) {
  const bySpanId = new Map(parents.map((parent) => [parent.spanId, parent]));
  const matched = spans.filter((span) => span.name === name);
  for (const span of matched) {
    const parent =
      span.parentSpanId === undefined
        ? undefined
        : bySpanId.get(span.parentSpanId);
    expect(parent).toBeDefined();
    expect(span.traceId).toBe(parent?.traceId);
  }
  return matched;
}

function captureOtlp<A, E>(effect: Effect.Effect<A, E>) {
  return Effect.gen(function* () {
    const deliveries: Array<CapturedDelivery> = [];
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

it.live(
  "exports the five real account library operations without account or story contents",
  () =>
    Effect.gen(function* () {
      const account = LocalAccountKey.make("synthetic-private-account");
      const storyId = StoryId.make("AF123456-1234-4123-8123-123456789ABC");
      const missingId = StoryId.make("BF123456-1234-4123-8123-123456789ABC");
      const story = yield* decodeStory(
        JSON.stringify({
          id: storyId,
          accountID: account,
          remoteID: "private-remote-identity",
          title: "synthetic-private-library-title",
          paragraphs: ["synthetic-private-library-paragraph"],
          notes: {},
          marks: [],
          position: 0,
          audioPosition: 0,
          favorite: false,
          finished: false,
          summary: "",
          url: "https://synthetic-private-library.example.test/story",
        }),
      );
      let rows: Array<EncodedStoredStoryRow> = [
        yield* encodeStoredStoryRow(story, 17),
        yield* encodeStoredStoryRow(
          Struct.assign(story, {
            id: missingId,
            title: "synthetic-private-hidden-twin-title",
            notes: { "0": "synthetic-private-hidden-twin-note" },
          }),
          9,
        ),
      ];
      let revision = StoreRevision.make(1);
      let refuseCommit = false;
      const persistence = Layer.succeed(
        LibraryPersistence,
        LibraryPersistence.of({
          read: Effect.sync(() => ({
            _tag: "sqlite" as const,
            userVersion: 1,
            revision,
            rows,
          })),
          commit: (request) =>
            Effect.gen(function* () {
              if (refuseCommit)
                return yield* new LibraryPersistenceError({
                  reason: "unavailable",
                });
              expect(request.expectedRevision).toBe(revision);
              const updates = new Map(request.rows.map((row) => [row.id, row]));
              rows = rows.map((row) => updates.get(row.id) ?? row);
              revision = StoreRevision.make(revision + 1);
              return { revision };
            }),
        }),
      );
      const deliveries = yield* captureOtlp(
        Effect.gen(function* () {
          const library = yield* ReadingLibrary;
          yield* library.activate(account);
          expect((yield* library.listAccount(account)).stories).toHaveLength(1);
          const document = yield* library.openAccount(account, storyId);
          expect(
            (yield* Effect.flip(library.openAccount(account, missingId)))._tag,
          ).toBe("Library.StoryNotFound");
          const input = {
            storyId,
            paragraphIndex: 0,
            expectedGeneration: document.generation,
            expectedAccountEpoch: document.accountEpoch,
            text: "synthetic-private-library-note",
          };
          expect((yield* library.saveAccountNote(account, input))._tag).toBe(
            "SavedOnDevice",
          );
          expect(
            (yield* Effect.flip(library.saveAccountNote(account, input)))._tag,
          ).toBe("Library.PersistenceError");
          expect(yield* library.unsentChanges(account)).toMatchObject({
            storyCount: 2,
            hiddenTwinCount: 1,
          });
          const updated = yield* library.openAccount(account, storyId);
          refuseCommit = true;
          expect(
            yield* Effect.flip(
              library.saveAccountNote(account, {
                ...input,
                expectedGeneration: updated.generation,
                text: "synthetic-private-rejected-note",
              }),
            ),
          ).toMatchObject({ reason: "unavailable" });
          yield* library.activate(null);
          expect(
            (yield* Effect.flip(library.listAccount(account))).reason,
          ).toBe("stale_commit");
        }).pipe(
          Effect.provide(ReadingLibraryLive.pipe(Layer.provide(persistence))),
        ),
      );
      const names = exportedSpans(deliveries).map((span) => span.name);
      for (const name of [
        "activate",
        "listAccount",
        "openAccount",
        "saveAccountNote",
        "unsentChanges",
      ]) {
        expect(names).toContain(`ReadingLibrary.${name}`);
      }
      expect(
        names.filter((name) => name === "ReadingLibrary.saveAccountNote"),
      ).toHaveLength(3);
      const payload = JSON.stringify(deliveries);
      for (const secret of [
        account,
        storyId,
        missingId,
        "private-remote-identity",
        "synthetic-private-library-title",
        "synthetic-private-library-paragraph",
        "synthetic-private-library-note",
        "synthetic-private-rejected-note",
        "synthetic-private-library.example.test",
        "synthetic-private-hidden-twin-title",
        "synthetic-private-hidden-twin-note",
      ])
        expect(payload).not.toContain(secret);
    }).pipe(Effect.scoped),
);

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
      const cancelRun = Effect.fn("AuthSession.cancelTwoFactor")(function* () {
        yield* Effect.annotateCurrentSpan("operation", "cancelTwoFactor");
        yield* Effect.annotateCurrentSpan("outcome", "success");
        yield* Effect.annotateCurrentSpan("server.origin", secret);
        yield* Effect.logInfo("auth.operation.completed").pipe(
          Effect.annotateLogs({
            operation: "cancelTwoFactor",
            outcome: "success",
            token: secret,
          }),
        );
      });
      const deliveries = yield* captureOtlp(
        run().pipe(Effect.andThen(cancelRun())),
      );
      const byPath = (suffix: string) =>
        deliveries
          .filter((entry) => entry.url.endsWith(suffix))
          .map((entry) => entry.body)
          .join("\n");
      const traces = byPath("/v1/traces");
      const logs = byPath("/v1/logs");
      const metrics = byPath("/v1/metrics");
      expect(traces).toContain('"name":"AuthSession.signIn"');
      expect(traces).toContain('"name":"AuthSession.cancelTwoFactor"');
      expect(traces).toContain('"key":"operation"');
      expect(traces).toContain('"stringValue":"signIn"');
      expect(traces).toContain('"stringValue":"cancelTwoFactor"');
      expect(logs).toContain('"stringValue":"auth.operation.completed"');
      expect(logs).toContain('"key":"operation"');
      expect(logs).toContain('"stringValue":"cancelTwoFactor"');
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

it.live(
  "exports App.signIn and auth spans from SignInScreen without credentials, codes, or server endpoints",
  () =>
    Effect.gen(function* () {
      const host = "synthetic-sign-in-otlp.example.test";
      const email = "synthetic-otlp-reader@example.test";
      const password = "synthetic-otlp-password-secret-9876";
      const recovery = "SYNTH-OTLP-RECOV-4321";
      const readerId = ReaderId.make("synthetic-otlp-reader-id");
      const origin = yield* parseServerOrigin(`https://${host}`);
      const server = yield* parseMobileServerConfig(origin, {
        version: 1,
        authBaseUrl: `${origin}/api/auth`,
        convexUrl: "https://synthetic-otlp.convex.cloud",
        convexSiteUrl: "https://synthetic-otlp.convex.site",
        capabilities: {
          password: true,
          passkey: false,
          twoFactor: true,
          browserPasskeySignIn: false,
          convexJwt: true,
          mobileProtocolVersions: [1],
        },
      });
      const nowSec = Math.floor(Date.now() / 1000);
      const b64 = (value: string) =>
        Buffer.from(value, "utf8").toString("base64url");
      const jwt = `${b64(JSON.stringify({ alg: "EdDSA", typ: "JWT" }))}.${b64(
        JSON.stringify({
          iss: server.convexSiteUrl,
          aud: "convex",
          sub: "synthetic_otlp_user",
          sessionId: "synthetic_otlp_session",
          exp: nowSec + 900,
          iat: nowSec,
        }),
      )}.synthetic-otlp-sig`;

      const json = (
        request: HttpClientRequest.HttpClientRequest,
        body: unknown,
      ) =>
        HttpClientResponse.fromWeb(
          request,
          new Response(JSON.stringify(body), {
            status: 200,
            headers: { "content-type": "application/json; charset=utf-8" },
          }),
        );

      const transportLayer = Layer.succeed(PrivateAuthTransport, {
        send: (_handle, request) => {
          const path = request.url.slice(server.authBaseUrl.length);
          if (path === AUTH_PATHS.signInEmail) {
            return Effect.succeed(json(request, { twoFactorRedirect: true }));
          }
          if (path === AUTH_PATHS.verifyBackupCode) {
            return Effect.succeed(
              json(request, {
                user: { id: "synthetic_otlp_user", email, name: "Synthetic" },
              }),
            );
          }
          if (path === AUTH_PATHS.getSession) {
            return Effect.succeed(
              json(request, {
                session: {
                  id: "synthetic_otlp_session",
                  userId: "synthetic_otlp_user",
                  expiresAt: (nowSec + 3600) * 1000,
                },
                user: { id: "synthetic_otlp_user", email, name: "Synthetic" },
              }),
            );
          }
          if (path === AUTH_PATHS.convexToken) {
            return Effect.succeed(json(request, { token: jwt }));
          }
          return Effect.die(`Unexpected auth path: ${path}`);
        },
        clearCredentials: () => Effect.void,
        resolveReader: () =>
          Effect.succeedSome(AdmittedReader.make({ readerId, isOwner: false })),
        readOfflineReader: () => Effect.succeedNone,
        writeOfflineReader: () => Effect.void,
        clearOfflineReader: () => Effect.void,
      });

      const sessionLayer = makeAuthSessionLayer(server).pipe(
        Layer.provide(transportLayer),
      );
      const OtlpRoute = Route.union({ SignIn: Route.make("/") });
      const uiLayer = Layer.mergeAll(
        TestHost.layer(),
        TestDevice.layer("ios"),
        NativeRouter.layer({
          routes: OtlpRoute,
          prefixes: ["lyrid-effect://"],
        }),
        sessionLayer,
        SubmitSignIn.layer.pipe(Layer.provide(sessionLayer)),
        CancelTwoFactor.layer.pipe(Layer.provide(sessionLayer)),
      );

      const deliveries = yield* captureOtlp(
        Effect.gen(function* () {
          const play = yield* Play.make(SignInScreen, {});
          yield* play.fire(Locator.testId("sign-in-email"), "input", {
            value: email,
          });
          yield* play.fire(Locator.testId("sign-in-password"), "input", {
            value: password,
          });
          yield* play.fire(Locator.testId("sign-in-submit"), "activate", {});
          yield* play
            .expect(Locator.testId("sign-in-heading"))
            .toHaveText("One more check");
          yield* play.fire(
            Locator.testId("sign-in-back-to-password"),
            "activate",
            {},
          );
          yield* play
            .expect(Locator.testId("sign-in-heading"))
            .toHaveText("Your reading desk");
          yield* play.fire(Locator.testId("sign-in-password"), "input", {
            value: password,
          });
          yield* play.fire(Locator.testId("sign-in-submit"), "activate", {});
          yield* play
            .expect(Locator.testId("sign-in-heading"))
            .toHaveText("One more check");
          yield* play.fire(
            Locator.testId("sign-in-use-recovery"),
            "activate",
            {},
          );
          yield* play.fire(Locator.testId("sign-in-code"), "input", {
            value: recovery,
          });
          yield* play.fire(Locator.testId("sign-in-submit"), "activate", {});
          yield* play
            .expect(Locator.testId("sign-in-status"))
            .toHaveText("Signed in.");
        }).pipe(Effect.provide(uiLayer), Effect.scoped),
      );

      const spans = exportedSpans(deliveries);
      const logRecords = exportedLogs(deliveries);
      const signInCommands = spans.filter((span) => span.name === "App.signIn");
      const cancelCommands = spans.filter(
        (span) => span.name === "App.cancelTwoFactor",
      );
      expect(signInCommands).toHaveLength(3);
      expect(cancelCommands).toHaveLength(1);
      const commandSpans = [...signInCommands, ...cancelCommands];
      for (const command of commandSpans) {
        expect(command.parentSpanId).toBeUndefined();
      }
      expect(new Set(commandSpans.map((span) => span.traceId)).size).toBe(4);

      const signInSessions = linkedChildren(
        spans,
        signInCommands,
        "AuthSession.signIn",
      );
      expect(signInSessions).toHaveLength(3);
      expect(
        new Set(signInSessions.map((span) => span.parentSpanId)).size,
      ).toBe(3);

      const emailSpans = linkedChildren(
        spans,
        signInSessions,
        "AuthTransport.signInEmail",
      );
      const verifySpans = linkedChildren(
        spans,
        signInSessions,
        "AuthTransport.verifyTwoFactor",
      );
      expect(emailSpans).toHaveLength(2);
      expect(verifySpans).toHaveLength(1);
      expect(
        new Set(
          [...emailSpans, ...verifySpans].map((span) => span.parentSpanId),
        ).size,
      ).toBe(3);

      const establishSpans = linkedChildren(
        spans,
        signInSessions.filter(
          (session) => session.spanId === verifySpans[0]?.parentSpanId,
        ),
        "AuthSession.establishSession",
      );
      expect(establishSpans).toHaveLength(1);
      expect(
        linkedChildren(spans, establishSpans, "AuthTransport.getSession"),
      ).toHaveLength(1);
      expect(
        linkedChildren(spans, establishSpans, "AuthTransport.getConvexToken"),
      ).toHaveLength(1);

      const cancelSessions = linkedChildren(
        spans,
        cancelCommands,
        "AuthSession.cancelTwoFactor",
      );
      expect(cancelSessions).toHaveLength(1);

      const completedLogs = logRecords.filter(
        (record) => record.body.stringValue === "auth.operation.completed",
      );
      expect(completedLogs).toHaveLength(4);
      expect(
        new Set(
          completedLogs.map((record) => `${record.traceId}:${record.spanId}`),
        ),
      ).toEqual(
        new Set(
          [...signInSessions, ...cancelSessions].map(
            (span) => `${span.traceId}:${span.spanId}`,
          ),
        ),
      );

      const metrics = deliveries
        .filter((entry) => entry.url.endsWith("/v1/metrics"))
        .map((entry) => entry.body)
        .join("\n");
      expect(metrics).toContain('"name":"lyrid.auth.operations"');
      expect(metrics).toContain('"name":"lyrid.auth.duration"');
      expect(metrics).toContain('"unit":"ms"');

      const all = deliveries.map((entry) => entry.body).join("\n");
      for (const forbidden of [
        host,
        origin,
        "synthetic-otlp.convex",
        email,
        password,
        recovery,
        jwt,
        "synthetic-otlp-sig",
        readerId,
        "synthetic_otlp_user",
        "synthetic_otlp_session",
      ]) {
        expect(all).not.toContain(forbidden);
      }
    }).pipe(Effect.scoped),
);

it.live(
  "exports App.checkServer and App.selectServer spans with correlated discovery telemetry and no URLs or credentials",
  () =>
    Effect.gen(function* () {
      const invalidHost = "private-invalid.example.test";
      const invalidSecret = "synthetic-server-pass";
      const invalidToken = "synthetic-query-token";
      const localOrigin = "http://localhost:3123";
      const httpsHost = "synthetic-select-otlp.example.test";
      const httpsOrigin = `https://${httpsHost}`;
      const convexHost = "synthetic-select.convex";

      const discoveryLayer = makeServerDiscoveryLayer({
        maxRetries: 0,
        retryBaseDelay: 0,
      }).pipe(
        Layer.provide(
          Layer.succeed(DiscoveryTransport, {
            client: HttpClient.make((request) =>
              Effect.succeed(
                HttpClientResponse.fromWeb(
                  request,
                  new Response(
                    JSON.stringify({
                      version: 1,
                      authBaseUrl: request.url.startsWith(localOrigin)
                        ? `${localOrigin}/api/auth`
                        : `${httpsOrigin}/api/auth`,
                      convexUrl: `https://${convexHost}.cloud`,
                      convexSiteUrl: `https://${convexHost}.site`,
                      capabilities: {
                        password: true,
                        passkey: false,
                        twoFactor: true,
                        browserPasskeySignIn: false,
                        convexJwt: true,
                        mobileProtocolVersions: [1],
                      },
                    }),
                    {
                      status: 200,
                      headers: {
                        "content-type": "application/json; charset=utf-8",
                      },
                    },
                  ),
                ),
              ),
            ),
            capabilities: {
              manualRedirects: true,
              omitAmbientCookies: true,
              disableCache: true,
              streamingAbort: true,
            },
          }),
        ),
      );

      const deviceLayer = Layer.effect(
        Native.Device,
        Effect.map(Native.Device, (base): Native.Device => ({
          os: base.os,
          on: base.on,
          blur: base.blur,
          color: base.color,
          module: (name): unknown => {
            if (name === NATIVE_AUTH_MODULE_NAME) {
              return {
                sendRequest: () =>
                  Promise.reject(new Error("Unexpected auth request")),
                cancelRequest: async () => {},
                clearCredentials: async () => {},
              };
            }
            const fallback: unknown = base.module(name);
            return fallback;
          },
        })),
      ).pipe(Layer.provideMerge(TestDevice.layer("ios")));

      const uiLayer = Layer.mergeAll(
        TestHost.layer(),
        emptySavedServerLayer,
        CheckServer.layer.pipe(Layer.provide(discoveryLayer)),
        SelectServer.layer.pipe(
          Layer.provideMerge(AccountSessionHostLive),
          Layer.provide(NativeDeviceOwnerAuthenticationLive),
        ),
        NativeRouter.layer({ routes: AppRoute, prefixes: ["lyrid-effect://"] }),
      ).pipe(Layer.provideMerge(deviceLayer));

      const deliveries = yield* captureOtlp(
        Effect.gen(function* () {
          const play = yield* Play.make(ServerScreen, {});

          // 1) Local invalid address check with embedded credentials.
          yield* play.fire(Locator.testId("server-address"), "input", {
            value: `https://reader:${invalidSecret}@${invalidHost}/secret?token=${invalidToken}`,
          });
          yield* play.fire(Locator.testId("check-server"), "activate", {});
          yield* play
            .expect(Locator.testId("server-status"))
            .toHaveText(/without a path, password or query/);

          // 2) Valid HTTP localhost discovery followed by SelectServer storage failure.
          yield* play.fire(Locator.testId("server-address"), "input", {
            value: localOrigin,
          });
          yield* play.fire(Locator.testId("check-server"), "activate", {});
          yield* play
            .expect(Locator.testId("server-status"))
            .toHaveText(`Server ready: ${localOrigin}.`);
          yield* play.fire(
            Locator.testId("continue-to-sign-in"),
            "activate",
            {},
          );
          yield* play
            .expect(Locator.testId("server-status"))
            .toHaveText(/requires an HTTPS server/);

          // 3) Valid HTTPS discovery followed by SelectServer activation success.
          yield* play.fire(Locator.testId("server-address"), "input", {
            value: httpsOrigin,
          });
          yield* play.fire(Locator.testId("check-server"), "activate", {});
          yield* play
            .expect(Locator.testId("server-status"))
            .toHaveText(`Server ready: ${httpsOrigin}.`);
          yield* play.fire(
            Locator.testId("continue-to-sign-in"),
            "activate",
            {},
          );
        }).pipe(Effect.provide(uiLayer), Effect.scoped),
      );

      const spans = exportedSpans(deliveries);
      const logRecords = exportedLogs(deliveries);
      const checkCommands = spans.filter(
        (span) => span.name === "App.checkServer",
      );
      const selectCommands = spans.filter(
        (span) => span.name === "App.selectServer",
      );
      expect(checkCommands).toHaveLength(3);
      expect(selectCommands).toHaveLength(2);
      const commandSpans = [...checkCommands, ...selectCommands];
      for (const command of commandSpans) {
        expect(command.parentSpanId).toBeUndefined();
      }
      expect(new Set(commandSpans.map((span) => span.traceId)).size).toBe(5);

      const discoverSpans = linkedChildren(
        spans,
        checkCommands,
        "ServerDiscovery.discover",
      );
      expect(discoverSpans).toHaveLength(2);
      expect(new Set(discoverSpans.map((span) => span.parentSpanId)).size).toBe(
        2,
      );

      const discoveryLogs = logRecords.filter(
        (record) => record.body.stringValue === "discovery.completed",
      );
      expect(discoveryLogs).toHaveLength(2);
      expect(
        new Set(
          discoveryLogs.map((record) => `${record.traceId}:${record.spanId}`),
        ),
      ).toEqual(
        new Set(discoverSpans.map((span) => `${span.traceId}:${span.spanId}`)),
      );

      const nativeAuthSpans = linkedChildren(
        spans,
        selectCommands,
        "NativeAuthTransport.make",
      );
      expect(nativeAuthSpans).toHaveLength(2);
      expect(
        new Set(nativeAuthSpans.map((span) => span.parentSpanId)).size,
      ).toBe(2);

      const metrics = deliveries
        .filter((entry) => entry.url.endsWith("/v1/metrics"))
        .map((entry) => entry.body)
        .join("\n");
      expect(metrics).toContain('"name":"lyrid.discovery.requests"');
      expect(metrics).toContain('"name":"lyrid.discovery.duration"');
      expect(metrics).toContain('"unit":"ms"');

      const all = deliveries.map((entry) => entry.body).join("\n");
      for (const forbidden of [
        invalidHost,
        invalidSecret,
        invalidToken,
        localOrigin,
        "localhost:3123",
        httpsHost,
        httpsOrigin,
        convexHost,
      ]) {
        expect(all).not.toContain(forbidden);
      }
    }).pipe(Effect.scoped),
);
