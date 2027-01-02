import { Native } from "@effect/ui-native";
import { Context, Effect, Layer, Option, Redacted, Schema } from "effect";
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

type NoteKind = "mutation" | "query";

interface NoteBridge {
  readonly start: NativeStartRequest;
  readonly cancel: (requestId: string) => void;
}

interface FetchConfiguration {
  readonly kind: NoteKind;
  readonly maxRequestBytes: number;
  readonly maxResponseBytes: number;
  readonly paths: ReadonlyArray<string>;
  readonly bridge: (native: unknown) => NoteBridge | undefined;
}

interface NoteRequest {
  readonly body: string;
  readonly authorization: string;
  readonly version: string;
  readonly signals: ReadonlySet<AbortSignal>;
}

const fail = (reason: NoteFetchError["reason"], mayHaveDispatched = false) =>
  new NoteFetchError({ reason, mayHaveDispatched });

const encoder = new TextEncoder();

const byteLength = (value: string) => encoder.encode(value).byteLength;

const NativeStartFunction = Schema.declare(
  (value): value is NativeStartRequest => typeof value === "function",
);
const NativeCancelFunction = Schema.declare(
  (value): value is (requestId: string) => void => typeof value === "function",
);
const isNativeNoteQueryModule = Schema.is(
  Schema.Struct({
    startNoteQuery: NativeStartFunction,
    cancelRequest: NativeCancelFunction,
  }),
);
const isNativeNoteModule = Schema.is(
  Schema.Struct({
    startNoteMutation: NativeStartFunction,
    cancelRequest: NativeCancelFunction,
  }),
);

function queryBridge(native: unknown): NoteBridge | undefined {
  if (!isNativeNoteQueryModule(native)) return undefined;
  return {
    start: native.startNoteQuery.bind(native),
    cancel: native.cancelRequest.bind(native),
  };
}

function mutationBridge(native: unknown): NoteBridge | undefined {
  if (!isNativeNoteModule(native)) return undefined;
  return {
    start: native.startNoteMutation.bind(native),
    cancel: native.cancelRequest.bind(native),
  };
}

const fetchConfigurations: Record<NoteKind, FetchConfiguration> = {
  mutation: {
    kind: "mutation",
    maxRequestBytes: MAX_NOTE_MUTATION_REQUEST_BYTES,
    maxResponseBytes: MAX_IDENTITY_RESPONSE_BYTES,
    paths: ["userNotes:create", "userNotes:update", "userNotes:remove"],
    bridge: mutationBridge,
  },
  query: {
    kind: "query",
    maxRequestBytes: MAX_NOTE_QUERY_REQUEST_BYTES,
    maxResponseBytes: MAX_NOTE_QUERY_RESPONSE_BYTES,
    paths: [
      "userNotes:listByArticle",
      "userNotes:getBody",
      "articleMetadata:headers",
      "readerBootstrap:get",
    ],
    bridge: queryBridge,
  },
};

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

function validateRequest(
  config: FetchConfiguration,
  server: DiscoveredServer,
  convexJwt: Redacted.Redacted<string>,
  optionsSignal: AbortSignal,
  input: RequestInfo | URL,
  init: RequestInit | undefined,
): NoteRequest {
  const method = init?.method;
  const body = init?.body;
  if (
    input instanceof Request ||
    String(input) !== `${server.convexUrl}/api/${config.kind}` ||
    method !== "POST" ||
    typeof body !== "string"
  ) {
    throw fail("invalid_request");
  }
  if (byteLength(body) > config.maxRequestBytes) {
    throw fail("request_too_large");
  }
  const request = decodeRequest(body);
  if (Option.isNone(request) || !config.paths.includes(request.value.path)) {
    throw fail("invalid_request");
  }
  let headers: Headers;
  try {
    headers = new Headers(init?.headers);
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
  const signals = new Set([optionsSignal]);
  if (init?.signal) signals.add(init.signal);
  return { body, authorization, version, signals };
}

function interpretReply(
  config: FetchConfiguration,
  raw: unknown,
): Response | NoteFetchError {
  const reply = decodeReply(raw);
  if (Option.isNone(reply)) return fail("invalid_response", true);
  const value = reply.value;
  const mayHaveDispatched =
    value.kind === "response" || value.code !== "invalid_request";
  if (
    config.kind === "mutation" &&
    value.mayHaveDispatched !== mayHaveDispatched
  ) {
    return fail("invalid_response", true);
  }
  if (value.kind === "error") return fail(value.code, mayHaveDispatched);
  if (byteLength(value.body) > config.maxResponseBytes) {
    return fail("response_too_large", true);
  }
  return new Response(
    [204, 205, 304].includes(value.status) ? null : value.body,
    { status: value.status },
  );
}

function dispatchRequest(
  bridge: NoteBridge,
  config: FetchConfiguration,
  server: DiscoveredServer,
  request: NoteRequest,
  pending: Set<() => void>,
): Promise<Response> {
  return new Promise<Response>((resolve, reject) => {
    const requestId = `note-${++nextRequestId}`;
    let phase: "ready" | "dispatched" | "settled" = "ready";
    const settle = (result: Response | NoteFetchError) => {
      if (phase === "settled") return;
      phase = "settled";
      pending.delete(abort);
      for (const signal of request.signals) {
        signal.removeEventListener("abort", abort);
      }
      if (result instanceof NoteFetchError) reject(result);
      else resolve(result);
    };
    const abort = () => {
      if (phase === "settled") return;
      const dispatched = phase === "dispatched";
      settle(fail("cancelled", dispatched));
      if (dispatched) {
        try {
          bridge.cancel(requestId);
        } catch {}
      }
    };
    pending.add(abort);
    for (const signal of request.signals) {
      signal.addEventListener("abort", abort, { once: true });
    }
    if ([...request.signals].some((signal) => signal.aborted)) {
      abort();
      return;
    }
    try {
      phase = "dispatched";
      bridge
        .start(
          requestId,
          server.convexUrl,
          request.authorization,
          request.version,
          request.body,
          config.maxResponseBytes,
        )
        .then((raw) => {
          if (phase === "settled") return;
          settle(interpretReply(config, raw));
        })
        .catch(() => settle(fail("network", true)));
    } catch {
      settle(fail("network", true));
    }
  });
}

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

    const makeFetch = (kind: NoteKind): PrivateFetchFactory => {
      const config = fetchConfigurations[kind];
      const bridge = config.bridge(native);
      return (server, convexJwt, options) => async (input, init) => {
        if (bridge === undefined) throw fail("unavailable");
        if (closed || options.signal.aborted || init?.signal?.aborted) {
          throw fail("cancelled");
        }
        const request = validateRequest(
          config,
          server,
          convexJwt,
          options.signal,
          input,
          init,
        );
        return dispatchRequest(bridge, config, server, request, pending);
      };
    };
    return PrivateNoteFetch.of({
      forServer: makeFetch("mutation"),
      forQueries: makeFetch("query"),
    });
  }),
);
