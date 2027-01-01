import { getEventListeners } from "node:events";
import { Native } from "@effect/ui-native";
import { describe, expect, it } from "@effect/vitest";
import { ConvexHttpClient } from "convex/browser";
import { makeFunctionReference } from "convex/server";
import { Effect, Layer, Redacted, Schema } from "effect";
import { parseMobileServerConfig } from "../src/discovery/MobileServerConfig";
import { parseEnteredServerOrigin } from "../src/discovery/ServerOrigin";
import { NATIVE_IDENTITY_MODULE_NAME } from "../src/identity/NativeIdentityTransport";
import {
  MAX_NOTE_MUTATION_REQUEST_BYTES,
  MAX_NOTE_QUERY_REQUEST_BYTES,
  MAX_NOTE_QUERY_RESPONSE_BYTES,
  NativeNoteFetchLive,
  PrivateNoteFetch,
} from "../src/sync/NativeNoteFetch";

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
const jwt = Redacted.make("synthetic-private-jwt");
const endpoint = "http://127.0.0.1:3210/api/mutation";
const body = JSON.stringify({
  path: "userNotes:update",
  format: "convex_encoded_json",
  args: [{ noteId: "note-fixture", content: "private note", contentPlain: "" }],
});
const init = {
  method: "POST",
  headers: {
    "Content-Type": "application/json",
    "Convex-Client": "npm-1.46.0",
  },
  body,
};
const queryEndpoint = endpoint.replace("/api/mutation", "/api/query");
const queryInit = {
  ...init,
  body: JSON.stringify({
    path: "userNotes:getBody",
    format: "convex_encoded_json",
    args: [{ noteId: "note-fixture" }],
  }),
};
const response = {
  kind: "response",
  status: 200,
  body: '{"status":"success","value":null}',
  mayHaveDispatched: true,
};
const decodeEnvelope = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      path: Schema.String,
      format: Schema.String,
      args: Schema.Array(Schema.Record(Schema.String, Schema.Unknown)),
    }),
  ),
);

function transportLayer(module: unknown, os = "ios") {
  return NativeNoteFetchLive.pipe(
    Layer.provide(
      Layer.succeed(Native.Device, {
        os,
        module: (name) =>
          name === NATIVE_IDENTITY_MODULE_NAME ? module : undefined,
        on: () => () => {},
        blur() {},
        color: (value) => value,
      }),
    ),
  );
}

describe("native private note fetch", () => {
  it.effect(
    "carries all three pinned SDK mutations once without a query bridge",
    () => {
      const paths: Array<string> = [];
      const controller = new AbortController();
      return Effect.gen(function* () {
        const transport = yield* PrivateNoteFetch;
        const server = yield* selectedServer;
        const privateFetch = transport.forServer(server, jwt, {
          signal: controller.signal,
        });
        const client = new ConvexHttpClient(server.convexUrl, {
          skipConvexDeploymentUrlCheck: true,
          logger: false,
          fetch: privateFetch,
        });
        yield* Effect.promise(async () => {
          for (const operation of ["create", "update", "remove"]) {
            const result: unknown = await client.mutation(
              makeFunctionReference<"mutation">(`userNotes:${operation}`),
              { content: "private note 😀" },
              { skipQueue: true },
            );
            expect(result).toBe(operation === "create" ? "note-fixture" : null);
            client.setAuth("synthetic-private-jwt");
          }
          expect(paths).toEqual([
            "userNotes:create",
            "userNotes:update",
            "userNotes:remove",
          ]);
          expect(getEventListeners(controller.signal, "abort")).toHaveLength(0);
          controller.abort();
        });
      }).pipe(
        Effect.provide(
          transportLayer({
            async startNoteMutation(
              id: string,
              origin: string,
              authorization: string,
              version: string,
              serialized: string,
              maxBytes: number,
            ) {
              expect(id).toMatch(/^note-\d+$/);
              expect(origin).toBe("http://127.0.0.1:3210");
              expect(authorization).toBe("Bearer synthetic-private-jwt");
              expect(version).toBe("npm-1.46.0");
              expect(maxBytes).toBe(65_536);
              const envelope = decodeEnvelope(serialized);
              expect(envelope.format).toBe("convex_encoded_json");
              expect(envelope.args).toEqual([{ content: "private note 😀" }]);
              paths.push(envelope.path);
              return {
                ...response,
                body: JSON.stringify({
                  status: "success",
                  value:
                    envelope.path === "userNotes:create"
                      ? "note-fixture"
                      : null,
                }),
              };
            },
            cancelRequest() {
              throw new Error("settled requests must not be cancelled");
            },
          }),
        ),
      );
    },
  );

  for (const fixture of [
    { url: "https://other.example/api/mutation", request: init },
    { url: `${endpoint}?unexpected=1`, request: init },
    { url: endpoint.replace("mutation", "query"), request: init },
    { url: endpoint, request: { ...init, method: "GET" } },
    {
      url: endpoint,
      request: {
        ...init,
        headers: { ...init.headers, Authorization: "Bearer wrong-secret" },
      },
    },
    { url: endpoint, request: { ...init, headers: {} } },
    { url: endpoint, request: { ...init, body: "invalid" } },
    {
      url: endpoint,
      request: {
        ...init,
        body: body.replace("userNotes:update", "other:write"),
      },
    },
    {
      url: endpoint,
      request: { ...init, body: body.replace('"args":[{', '"args":[null,{') },
    },
  ]) {
    it.effect(
      `refuses invalid request ${JSON.stringify(fixture).slice(0, 100)} before dispatch`,
      () =>
        Effect.gen(function* () {
          const transport = yield* PrivateNoteFetch;
          const privateFetch = transport.forServer(yield* selectedServer, jwt, {
            signal: yield* Effect.abortSignal,
          });
          yield* Effect.promise(async () => {
            await expect(
              privateFetch(fixture.url, fixture.request),
            ).rejects.toMatchObject({
              reason: "invalid_request",
              mayHaveDispatched: false,
            });
          });
        }).pipe(
          Effect.provide(
            transportLayer({
              startNoteMutation() {
                throw new Error("must not dispatch");
              },
              cancelRequest() {
                throw new Error("must not cancel");
              },
            }),
          ),
        ),
    );
  }

  it.effect(
    "bounds serialized UTF-8 request and reply bytes including the exact limits",
    () =>
      Effect.gen(function* () {
        const transport = yield* PrivateNoteFetch;
        const privateFetch = transport.forServer(yield* selectedServer, jwt, {
          signal: yield* Effect.abortSignal,
        });
        yield* Effect.promise(async () => {
          const prefix = JSON.stringify({
            path: "userNotes:create",
            format: "convex_encoded_json",
            args: [{ content: "" }],
          });
          const bounded = prefix.replace(
            '"content":""',
            `"content":"${"é".repeat((MAX_NOTE_MUTATION_REQUEST_BYTES - prefix.length) / 2)}"`,
          );
          expect(new TextEncoder().encode(bounded).byteLength).toBe(
            MAX_NOTE_MUTATION_REQUEST_BYTES,
          );
          expect(
            (await privateFetch(endpoint, { ...init, body: bounded })).status,
          ).toBe(200);
          await expect(
            privateFetch(endpoint, {
              ...init,
              body: bounded.replace('"}]}', 'é"}]}'),
            }),
          ).rejects.toMatchObject({
            reason: "request_too_large",
            mayHaveDispatched: false,
          });
          await expect(privateFetch(endpoint, init)).rejects.toMatchObject({
            reason: "response_too_large",
            mayHaveDispatched: true,
          });
        });
      }).pipe(
        Effect.provide(
          transportLayer({
            async startNoteMutation(
              _id: string,
              _origin: string,
              _auth: string,
              _version: string,
              serialized: string,
            ) {
              return {
                ...response,
                body: "é".repeat(serialized === body ? 32_769 : 32_768),
              };
            },
            cancelRequest() {},
          }),
        ),
      ),
  );

  for (const fixture of [
    {
      reply: {
        kind: "error",
        code: "invalid_request",
        mayHaveDispatched: false,
      },
      reason: "invalid_request",
      dispatched: false,
    },
    ...["network", "cancelled", "response_too_large"].map((code) => ({
      reply: { kind: "error", code, mayHaveDispatched: true },
      reason: code,
      dispatched: true,
    })),
    {
      reply: { ...response, mayHaveDispatched: false },
      reason: "invalid_response",
      dispatched: true,
    },
    {
      reply: { kind: "error", code: "network", mayHaveDispatched: false },
      reason: "invalid_response",
      dispatched: true,
    },
    {
      reply: { ...response, status: 199 },
      reason: "invalid_response",
      dispatched: true,
    },
    {
      reply: { kind: "error", code: "secret-detail" },
      reason: "invalid_response",
      dispatched: true,
    },
  ]) {
    it.effect(
      `preserves safe dispatch evidence for ${JSON.stringify(fixture.reply)}`,
      () => {
        let calls = 0;
        const controller = new AbortController();
        return Effect.gen(function* () {
          const transport = yield* PrivateNoteFetch;
          const privateFetch = transport.forServer(yield* selectedServer, jwt, {
            signal: controller.signal,
          });
          yield* Effect.promise(async () => {
            await expect(privateFetch(endpoint, init)).rejects.toMatchObject({
              reason: fixture.reason,
              mayHaveDispatched: fixture.dispatched,
            });
            expect(calls).toBe(1);
            expect(getEventListeners(controller.signal, "abort")).toHaveLength(
              0,
            );
          });
        }).pipe(
          Effect.provide(
            transportLayer({
              async startNoteMutation() {
                calls++;
                return fixture.reply;
              },
              cancelRequest() {},
            }),
          ),
        );
      },
    );
  }

  for (const synchronous of [false, true]) {
    it.effect(
      `sanitizes ${synchronous ? "thrown" : "rejected"} native failures without replay`,
      () => {
        let calls = 0;
        return Effect.gen(function* () {
          const transport = yield* PrivateNoteFetch;
          const privateFetch = transport.forServer(yield* selectedServer, jwt, {
            signal: yield* Effect.abortSignal,
          });
          const client = new ConvexHttpClient(
            endpoint.replace("/api/mutation", ""),
            {
              skipConvexDeploymentUrlCheck: true,
              logger: false,
              fetch: privateFetch,
            },
          );
          yield* Effect.promise(async () => {
            const error: unknown = await client
              .mutation(
                makeFunctionReference<"mutation">("userNotes:update"),
                {
                  noteId: "note-fixture",
                  content: "private note",
                  contentPlain: "",
                },
                { skipQueue: true },
              )
              .catch((error: unknown) => error);
            expect(error).toMatchObject({
              reason: "network",
              mayHaveDispatched: true,
            });
            expect(JSON.stringify(error)).not.toMatch(
              /synthetic-private-jwt|private note|secret-detail/,
            );
            expect(calls).toBe(1);
          });
        }).pipe(
          Effect.provide(
            transportLayer({
              startNoteMutation() {
                calls++;
                const error = new Error(
                  "synthetic-private-jwt private note secret-detail",
                );
                if (synchronous) throw error;
                return Promise.reject(error);
              },
              cancelRequest() {},
            }),
          ),
        );
      },
    );
  }

  it.effect(
    "aborts before dispatch and during a stalled dispatch and removes both listeners",
    () => {
      const calls: Array<string> = [];
      const cancelled: Array<string> = [];
      const controller = new AbortController();
      const requestController = new AbortController();
      let deliver: (reply: unknown) => void = () => {};
      return Effect.gen(function* () {
        const transport = yield* PrivateNoteFetch;
        const server = yield* selectedServer;
        const privateFetch = transport.forServer(server, jwt, {
          signal: controller.signal,
        });
        yield* Effect.promise(async () => {
          requestController.abort();
          await expect(
            privateFetch(endpoint, {
              ...init,
              signal: requestController.signal,
            }),
          ).rejects.toMatchObject({
            reason: "cancelled",
            mayHaveDispatched: false,
          });
          expect(calls).toHaveLength(0);
          const other = new AbortController();
          const pending = privateFetch(endpoint, {
            ...init,
            signal: other.signal,
          });
          other.abort();
          await expect(pending).rejects.toMatchObject({
            reason: "cancelled",
            mayHaveDispatched: true,
          });
          expect(cancelled).toEqual(calls);
          expect(getEventListeners(controller.signal, "abort")).toHaveLength(0);
          expect(getEventListeners(other.signal, "abort")).toHaveLength(0);
          deliver(response);
          controller.abort();
          await expect(privateFetch(endpoint, init)).rejects.toMatchObject({
            reason: "cancelled",
            mayHaveDispatched: false,
          });
          expect(calls).toHaveLength(1);
        });
      }).pipe(
        Effect.provide(
          transportLayer({
            startNoteMutation(id: string) {
              calls.push(id);
              return new Promise<unknown>((resolve) => {
                deliver = resolve;
              });
            },
            cancelRequest(id: string) {
              cancelled.push(id);
              throw new Error("secret-detail");
            },
          }),
        ),
      );
    },
  );

  it.effect(
    "closes pending and future fetches when the owning layer closes",
    () => {
      const cancelled: Array<string> = [];
      const controller = new AbortController();
      return Effect.gen(function* () {
        const owned = yield* Effect.gen(function* () {
          const transport = yield* PrivateNoteFetch;
          const privateFetch = transport.forServer(yield* selectedServer, jwt, {
            signal: controller.signal,
          });
          const result = privateFetch(endpoint, init).catch(
            (error: unknown) => error,
          );
          return { privateFetch, result };
        }).pipe(
          Effect.provide(
            transportLayer({
              startNoteMutation: () => new Promise<unknown>(() => {}),
              cancelRequest: (id: string) => {
                cancelled.push(id);
              },
            }),
          ),
        );
        yield* Effect.promise(async () => {
          expect(await owned.result).toMatchObject({
            reason: "cancelled",
            mayHaveDispatched: true,
          });
          await expect(
            owned.privateFetch(endpoint, init),
          ).rejects.toMatchObject({
            reason: "cancelled",
            mayHaveDispatched: false,
          });
          expect(cancelled).toHaveLength(1);
          expect(getEventListeners(controller.signal, "abort")).toHaveLength(0);
        });
      });
    },
  );

  for (const fixture of [
    { module: undefined, os: "ios" },
    { module: { startRequest() {}, cancelRequest() {} }, os: "ios" },
    { module: { startNoteMutation() {}, cancelRequest() {} }, os: "android" },
  ]) {
    it.effect(`fails closed without the mutation bridge on ${fixture.os}`, () =>
      Effect.gen(function* () {
        const transport = yield* PrivateNoteFetch;
        const privateFetch = transport.forServer(yield* selectedServer, jwt, {
          signal: yield* Effect.abortSignal,
        });
        yield* Effect.promise(async () => {
          await expect(privateFetch(endpoint, init)).rejects.toMatchObject({
            reason: "unavailable",
            mayHaveDispatched: false,
          });
        });
      }).pipe(Effect.provide(transportLayer(fixture.module, fixture.os))),
    );
  }
});

describe("native private note query fetch", () => {
  it.effect(
    "carries pinned SDK note and access queries through the query-only bridge",
    () => {
      const paths: Array<string> = [];
      const controller = new AbortController();
      const note = { _id: "note-fixture", content: "private note 😀" };
      const text = "é".repeat(40_000);
      const fixtures = [
        {
          path: "userNotes:listByArticle",
          args: { articleId: "article-fixture" },
          value: note,
        },
        {
          path: "userNotes:getBody",
          args: { noteId: "note-fixture" },
          value: note,
        },
        {
          path: "articleMetadata:headers",
          args: { articleIds: ["article-fixture"] },
          value: [
            {
              articleId: "article-fixture",
              article: {
                title: "Synthetic",
                url: `https://example.invalid/${text}`,
              },
            },
          ],
        },
        {
          path: "readerBootstrap:get",
          args: { articleId: "article-fixture", unitIndex: 0 },
          value: {
            article: {
              _id: "article-fixture",
              content: text,
              contentHtml: `<p>${text}</p>`,
            },
            isBook: true,
            unitIndex: 0,
            unitKey: "unit-fixture",
            missingUnit: false,
          },
        },
      ];
      for (const fixture of fixtures.slice(2)) {
        expect(
          new TextEncoder().encode(JSON.stringify(fixture.value)).byteLength,
        ).toBeGreaterThan(65_536);
      }
      return Effect.gen(function* () {
        const transport = yield* PrivateNoteFetch;
        const server = yield* selectedServer;
        const client = new ConvexHttpClient(server.convexUrl, {
          skipConvexDeploymentUrlCheck: true,
          logger: false,
          fetch: transport.forQueries(server, jwt, {
            signal: controller.signal,
          }),
        });
        yield* Effect.promise(async () => {
          for (const fixture of fixtures) {
            const result: unknown = await client.query(
              makeFunctionReference<"query">(fixture.path),
              fixture.args,
            );
            expect(result).toEqual(fixture.value);
            client.setAuth("synthetic-private-jwt");
          }
          expect(paths).toEqual([
            "userNotes:listByArticle",
            "userNotes:getBody",
            "articleMetadata:headers",
            "readerBootstrap:get",
          ]);
          expect(getEventListeners(controller.signal, "abort")).toHaveLength(0);
          controller.abort();
        });
      }).pipe(
        Effect.provide(
          transportLayer({
            async startNoteQuery(
              id: string,
              origin: string,
              authorization: string,
              version: string,
              serialized: string,
              maxBytes: number,
            ) {
              expect(id).toMatch(/^note-\d+$/);
              expect(origin).toBe("http://127.0.0.1:3210");
              expect(authorization).toBe("Bearer synthetic-private-jwt");
              expect(version).toBe("npm-1.46.0");
              expect(maxBytes).toBe(16_777_216);
              const envelope = decodeEnvelope(serialized);
              expect(envelope.format).toBe("convex_encoded_json");
              const fixture = fixtures.find(
                ({ path }) => path === envelope.path,
              );
              expect(envelope.args).toEqual([fixture?.args]);
              paths.push(envelope.path);
              return {
                kind: "response",
                status: 200,
                body: JSON.stringify({
                  status: "success",
                  value: fixture?.value,
                }),
              };
            },
            cancelRequest() {
              throw new Error("settled query must not be cancelled");
            },
          }),
        ),
      );
    },
  );

  it.effect(
    "bounds serialized query requests and replies by UTF-8 bytes",
    () => {
      let replyBody = "é".repeat(MAX_NOTE_QUERY_RESPONSE_BYTES / 2);
      let calls = 0;
      return Effect.gen(function* () {
        const transport = yield* PrivateNoteFetch;
        const privateFetch = transport.forQueries(yield* selectedServer, jwt, {
          signal: yield* Effect.abortSignal,
        });
        yield* Effect.promise(async () => {
          const room = MAX_NOTE_QUERY_REQUEST_BYTES - queryInit.body.length;
          const bounded = queryInit.body.replace(
            "note-fixture",
            `note-fixture${"é".repeat(Math.floor(room / 2))}${"a".repeat(room % 2)}`,
          );
          expect(new TextEncoder().encode(bounded).byteLength).toBe(65_536);
          const response = await privateFetch(queryEndpoint, {
            ...queryInit,
            body: bounded,
          });
          expect(await response.text()).toBe(replyBody);
          expect(calls).toBe(1);
          await expect(
            privateFetch(queryEndpoint, { ...queryInit, body: `${bounded} ` }),
          ).rejects.toMatchObject({
            reason: "request_too_large",
            mayHaveDispatched: false,
          });
          expect(calls).toBe(1);
          replyBody += "a";
          await expect(
            privateFetch(queryEndpoint, queryInit),
          ).rejects.toMatchObject({
            reason: "response_too_large",
            mayHaveDispatched: true,
          });
          expect(calls).toBe(2);
        });
      }).pipe(
        Effect.provide(
          transportLayer({
            async startNoteQuery() {
              calls++;
              return { kind: "response", status: 200, body: replyBody };
            },
            cancelRequest() {},
          }),
        ),
      );
    },
  );

  for (const fixture of [
    { url: endpoint, request: queryInit },
    { url: queryEndpoint, request: init },
    {
      url: queryEndpoint,
      request: {
        ...queryInit,
        body: queryInit.body.replace("userNotes:getBody", "auth:currentReader"),
      },
    },
    ...["articleMetadata:counts", "readerBootstrap:outline"].map((path) => ({
      url: queryEndpoint,
      request: {
        ...queryInit,
        body: queryInit.body.replace("userNotes:getBody", path),
      },
    })),
    {
      url: queryEndpoint,
      request: {
        ...queryInit,
        headers: { ...queryInit.headers, Authorization: "Bearer wrong-secret" },
      },
    },
  ]) {
    it.effect(
      `refuses a query outside its endpoint credentials or note methods ${JSON.stringify(fixture).slice(0, 90)}`,
      () =>
        Effect.gen(function* () {
          const transport = yield* PrivateNoteFetch;
          const privateFetch = transport.forQueries(
            yield* selectedServer,
            jwt,
            { signal: yield* Effect.abortSignal },
          );
          yield* Effect.promise(async () => {
            await expect(
              privateFetch(fixture.url, fixture.request),
            ).rejects.toMatchObject({
              reason: "invalid_request",
              mayHaveDispatched: false,
            });
          });
        }).pipe(
          Effect.provide(
            transportLayer({
              startNoteQuery() {
                throw new Error("must not dispatch");
              },
              cancelRequest() {},
            }),
          ),
        ),
    );
  }

  it.effect(
    "keeps one-query admission rejection as a rejection and cancels the stalled query without replay",
    () => {
      const controller = new AbortController();
      const requestController = new AbortController();
      const calls: Array<string> = [];
      const cancelled: Array<string> = [];
      let deliver: (reply: unknown) => void = () => {};
      return Effect.gen(function* () {
        const transport = yield* PrivateNoteFetch;
        const server = yield* selectedServer;
        const privateFetch = transport.forQueries(server, jwt, {
          signal: controller.signal,
        });
        const client = new ConvexHttpClient(server.convexUrl, {
          skipConvexDeploymentUrlCheck: true,
          logger: false,
          fetch: (input, init) =>
            privateFetch(input, { ...init, signal: requestController.signal }),
        });
        yield* Effect.promise(async () => {
          const pending = client.query(
            makeFunctionReference<"query">("readerBootstrap:get"),
            { articleId: "article-fixture", unitIndex: 0 },
          );
          await expect(
            client.query(makeFunctionReference<"query">("userNotes:getBody"), {
              noteId: "note-fixture",
            }),
          ).rejects.toMatchObject({
            reason: "invalid_request",
            mayHaveDispatched: false,
          });
          expect(calls).toHaveLength(2);
          expect(getEventListeners(controller.signal, "abort")).toHaveLength(1);
          expect(
            getEventListeners(requestController.signal, "abort"),
          ).toHaveLength(1);
          requestController.abort();
          await expect(pending).rejects.toMatchObject({
            reason: "cancelled",
            mayHaveDispatched: true,
          });
          expect(cancelled).toEqual(calls.slice(0, 1));
          expect(getEventListeners(controller.signal, "abort")).toHaveLength(0);
          expect(
            getEventListeners(requestController.signal, "abort"),
          ).toHaveLength(0);
          deliver({
            kind: "response",
            status: 200,
            body: '{"status":"success","value":[]}',
          });
          controller.abort();
          await expect(
            privateFetch(queryEndpoint, queryInit),
          ).rejects.toMatchObject({
            reason: "cancelled",
            mayHaveDispatched: false,
          });
          expect(calls).toHaveLength(2);
        });
      }).pipe(
        Effect.provide(
          transportLayer({
            startNoteQuery(id: string) {
              calls.push(id);
              if (calls.length > 1)
                return Promise.resolve({
                  kind: "error",
                  code: "invalid_request",
                });
              return new Promise<unknown>((resolve) => {
                deliver = resolve;
              });
            },
            cancelRequest(id: string) {
              cancelled.push(id);
            },
          }),
        ),
      );
    },
  );

  for (const reply of [
    { kind: "error", code: "network" },
    { kind: "error", code: "response_too_large" },
    { kind: "error", code: "cancelled" },
    { kind: "response", status: "200", body: "secret-detail" },
  ]) {
    it.effect(
      `rejects native query failure without empty success ${JSON.stringify(reply)}`,
      () =>
        Effect.gen(function* () {
          const transport = yield* PrivateNoteFetch;
          const privateFetch = transport.forQueries(
            yield* selectedServer,
            jwt,
            { signal: yield* Effect.abortSignal },
          );
          yield* Effect.promise(async () => {
            const error = await privateFetch(queryEndpoint, queryInit).catch(
              (error: unknown) => error,
            );
            expect(error).toMatchObject({
              _tag: "NoteFetch.Error",
              reason: reply.kind === "error" ? reply.code : "invalid_response",
              mayHaveDispatched: true,
            });
            expect(JSON.stringify(error)).not.toMatch(
              /secret-detail|synthetic-private-jwt|private note/,
            );
          });
        }).pipe(
          Effect.provide(
            transportLayer({
              startNoteQuery: async () => reply,
              cancelRequest() {},
            }),
          ),
        ),
    );
  }

  it.effect(
    "does not substitute the mutation or identity bridge when queries are unavailable",
    () =>
      Effect.gen(function* () {
        const transport = yield* PrivateNoteFetch;
        const privateFetch = transport.forQueries(yield* selectedServer, jwt, {
          signal: yield* Effect.abortSignal,
        });
        yield* Effect.promise(async () => {
          await expect(
            privateFetch(queryEndpoint, queryInit),
          ).rejects.toMatchObject({
            reason: "unavailable",
            mayHaveDispatched: false,
          });
        });
      }).pipe(
        Effect.provide(
          transportLayer({
            startNoteMutation() {
              throw new Error("must not dispatch");
            },
            startRequest() {
              throw new Error("must not dispatch");
            },
            cancelRequest() {},
          }),
        ),
      ),
  );
});
