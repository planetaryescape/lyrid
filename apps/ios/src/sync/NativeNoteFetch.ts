import { Native } from "@effect/ui-native";
import {
  Context,
  Effect,
  Layer,
  Match,
  Option,
  Redacted,
  Schema,
} from "effect";
import type { DiscoveredServer } from "../discovery/MobileServerConfig";
import { NATIVE_IDENTITY_MODULE_NAME } from "../identity/NativeIdentityTransport";
import { MAX_IDENTITY_RESPONSE_BYTES } from "../identity/ReaderIdentity";

export const MAX_NOTE_MUTATION_REQUEST_BYTES = 2_097_152;
export const MAX_NOTE_QUERY_REQUEST_BYTES = 65_536;
export const MAX_NOTE_QUERY_RESPONSE_BYTES = 16_777_216;

export class NoteFetchError extends Schema.TaggedError<
  NoteFetchError,
  { readonly brand: unique symbol }
>()("NoteFetch.Error", {
  reason: Schema.Literals([
    "unavailable",
    "invalid_request",
    "request_too_large",
    "network",
    "cancelled",
    "response_too_large",
    "invalid_response",
  ]),
  mayHaveDispatched: Schema.Boolean,
}) {}

type PrivateFetchFactory = (
  server: DiscoveredServer,
  convexJwt: Redacted.Redacted<string>,
  options: { readonly signal: AbortSignal },
) => typeof globalThis.fetch;

export class PrivateNoteFetch extends Context.Service<
  PrivateNoteFetch,
  {
    readonly forServer: PrivateFetchFactory;
    readonly forQueries: PrivateFetchFactory;
  }
>()("@lyrid/ios/PrivateNoteFetch") {}

type NativeStartRequest = (
  requestId: string,
  convexOrigin: string,
  authorization: string,
  clientVersion: string,
  body: string,
  maxBytes: number,
) => Promise<unknown>;

interface NativeNoteModule {
  readonly startNoteMutation: NativeStartRequest;
  readonly cancelRequest: (requestId: string) => void;
}

interface NativeNoteQueryModule {
  readonly startNoteQuery: NativeStartRequest;
  readonly cancelRequest: (requestId: string) => void;
}

function isNativeNoteQueryModule(
  value: unknown,
): value is NativeNoteQueryModule {
  return (
    typeof value === "object" &&
    value !== null &&
    "startNoteQuery" in value &&
    typeof value.startNoteQuery === "function" &&
    "cancelRequest" in value &&
    typeof value.cancelRequest === "function"
  );
}

function isNativeNoteModule(value: unknown): value is NativeNoteModule {
  return (
    typeof value === "object" &&
    value !== null &&
    "startNoteMutation" in value &&
    typeof value.startNoteMutation === "function" &&
    "cancelRequest" in value &&
    typeof value.cancelRequest === "function"
  );
}

const decodeRequest = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      path: Schema.String,
      format: Schema.Literal("convex_encoded_json"),
      args: Schema.Tuple([Schema.Record(Schema.String, Schema.Unknown)]),
    }),
  ),
);
const decodeReply = Schema.decodeUnknownOption(
  Schema.Union([
    Schema.Struct({
      kind: Schema.Literal("response"),
      status: Schema.Int.check(
        Schema.isGreaterThanOrEqualTo(200),
        Schema.isLessThanOrEqualTo(599),
      ),
      body: Schema.String,
      mayHaveDispatched: Schema.optionalKey(Schema.Boolean),
    }),
    Schema.Struct({
      kind: Schema.Literal("error"),
      code: Schema.Literals([
        "invalid_request",
        "network",
        "cancelled",
        "response_too_large",
      ]),
      mayHaveDispatched: Schema.optionalKey(Schema.Boolean),
    }),
  ]),
);

let nextRequestId = 0;

export const NativeNoteFetchLive = Layer.effect(
  PrivateNoteFetch,
  Effect.gen(function* () {
    const device = yield* Native.Device;
    const native: unknown =
      device.os === "ios"
        ? device.module(NATIVE_IDENTITY_MODULE_NAME)
        : undefined;
    const pending = new Set<() => void>();
    let closed = false;
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        closed = true;
        for (const abort of pending) abort();
      }),
    );

    const makeFetch = (kind: "mutation" | "query"): PrivateFetchFactory => {
      const isQuery = kind === "query";
      const bridge = isQuery
        ? isNativeNoteQueryModule(native) && {
            start: native.startNoteQuery.bind(native),
            cancel: native.cancelRequest.bind(native),
          }
        : isNativeNoteModule(native) && {
            start: native.startNoteMutation.bind(native),
            cancel: native.cancelRequest.bind(native),
          };
      const maxRequestBytes = isQuery
        ? MAX_NOTE_QUERY_REQUEST_BYTES
        : MAX_NOTE_MUTATION_REQUEST_BYTES;
      const maxResponseBytes = isQuery
        ? MAX_NOTE_QUERY_RESPONSE_BYTES
        : MAX_IDENTITY_RESPONSE_BYTES;
      const paths = isQuery
        ? [
            "userNotes:listByArticle",
            "userNotes:getBody",
            "articleMetadata:headers",
            "readerBootstrap:get",
          ]
        : ["userNotes:create", "userNotes:update", "userNotes:remove"];
      return (server, convexJwt, options) => async (input, init) => {
        const fail = (
          reason: NoteFetchError["reason"],
          mayHaveDispatched = false,
        ) => new NoteFetchError({ reason, mayHaveDispatched });
        if (!bridge) throw fail("unavailable");
        if (closed || options.signal.aborted || init?.signal?.aborted) {
          throw fail("cancelled");
        }
        if (
          input instanceof Request ||
          String(input) !== `${server.convexUrl}/api/${kind}` ||
          init?.method !== "POST" ||
          typeof init.body !== "string"
        ) {
          throw fail("invalid_request");
        }
        const body = init.body;
        const encoder = new TextEncoder();
        if (encoder.encode(body).byteLength > maxRequestBytes) {
          throw fail("request_too_large");
        }
        const request = decodeRequest(body);
        if (Option.isNone(request) || !paths.includes(request.value.path)) {
          throw fail("invalid_request");
        }
        let headers: Headers;
        try {
          headers = new Headers(init.headers);
        } catch {
          throw fail("invalid_request");
        }
        const authorization = `Bearer ${Redacted.value(convexJwt)}`;
        const suppliedAuthorization = headers.get("authorization");
        const version = headers.get("convex-client");
        if (
          (suppliedAuthorization !== null &&
            suppliedAuthorization !== authorization) ||
          /[\r\n]/.test(authorization) ||
          authorization === "Bearer " ||
          !version ||
          headers.get("content-type") !== "application/json"
        ) {
          throw fail("invalid_request");
        }
        const signals = new Set([options.signal]);
        if (init.signal) signals.add(init.signal);
        return new Promise<Response>((resolve, reject) => {
          const requestId = `note-${++nextRequestId}`;
          let settled = false;
          let dispatched = false;
          const finish = (result: Response | NoteFetchError) => {
            if (settled) return;
            settled = true;
            pending.delete(abort);
            for (const signal of signals) {
              signal.removeEventListener("abort", abort);
            }
            if (result instanceof NoteFetchError) reject(result);
            else resolve(result);
          };
          const abort = () => {
            if (settled) return;
            finish(fail("cancelled", dispatched));
            if (dispatched) {
              try {
                bridge.cancel(requestId);
              } catch {}
            }
          };
          pending.add(abort);
          for (const signal of signals) {
            signal.addEventListener("abort", abort, { once: true });
          }
          if ([...signals].some((signal) => signal.aborted)) {
            abort();
            return;
          }
          try {
            dispatched = true;
            bridge
              .start(
                requestId,
                server.convexUrl,
                authorization,
                version,
                body,
                maxResponseBytes,
              )
              .then((raw) => {
                if (settled) return;
                const reply = decodeReply(raw);
                if (Option.isNone(reply)) {
                  finish(fail("invalid_response", true));
                  return;
                }
                const mayHaveDispatched =
                  reply.value.kind === "response" ||
                  reply.value.code !== "invalid_request";
                if (
                  !isQuery &&
                  reply.value.mayHaveDispatched !== mayHaveDispatched
                ) {
                  finish(fail("invalid_response", true));
                  return;
                }
                Match.value(reply.value).pipe(
                  Match.when({ kind: "response" }, ({ status, body }) => {
                    if (encoder.encode(body).byteLength > maxResponseBytes) {
                      finish(fail("response_too_large", true));
                      return;
                    }
                    finish(
                      new Response(
                        [204, 205, 304].includes(status) ? null : body,
                        { status },
                      ),
                    );
                  }),
                  Match.when({ kind: "error" }, ({ code }) =>
                    finish(fail(code, mayHaveDispatched)),
                  ),
                  Match.exhaustive,
                );
              })
              .catch(() => finish(fail("network", true)));
          } catch {
            finish(fail("network", true));
          }
        });
      };
    };
    return PrivateNoteFetch.of({
      forServer: makeFetch("mutation"),
      forQueries: makeFetch("query"),
    });
  }),
);
