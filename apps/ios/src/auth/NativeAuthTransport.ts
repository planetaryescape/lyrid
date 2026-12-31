import { Native } from "@effect/ui-native";
import {
  Effect,
  Inspectable,
  Option,
  Pipeable,
  Result,
  Schema,
  Stream,
} from "effect";
import { Base64 } from "effect/encoding";
import {
  Cookies,
  Headers,
  HttpClientError,
  HttpClientRequest,
  HttpClientResponse,
  HttpIncomingMessage,
  UrlParams,
} from "effect/http";
import type { DiscoveredServer } from "../discovery/MobileServerConfig";
import {
  AuthStorageError,
  MAX_AUTH_RESPONSE_BYTES,
  type SessionHandle,
} from "./AuthModels";
import {
  AUTH_PATHS,
  type PrivateAuthTransportInterface,
} from "./AuthTransport";

export const NATIVE_AUTH_MODULE_NAME = "LyridAuthTransport";

export type NativeAuthCapabilities = Pick<
  PrivateAuthTransportInterface,
  "send" | "clearCredentials"
>;

interface NativeAuthModule {
  readonly sendRequest: (
    requestId: string,
    serverOrigin: string,
    sessionHandle: string,
    authBase: string,
    url: string,
    method: string,
    body: string | null,
  ) => Promise<unknown>;
  readonly cancelRequest: (requestId: string) => Promise<unknown>;
  readonly clearCredentials: (
    serverOrigin: string,
    sessionHandle: string,
    authBase: string,
  ) => Promise<unknown>;
}

function isNativeAuthModule(value: unknown): value is NativeAuthModule {
  return (
    typeof value === "object" &&
    value !== null &&
    "sendRequest" in value &&
    typeof value.sendRequest === "function" &&
    "cancelRequest" in value &&
    typeof value.cancelRequest === "function" &&
    "clearCredentials" in value &&
    typeof value.clearCredentials === "function"
  );
}

const decodeResponseHead = Schema.decodeUnknownOption(
  Schema.Struct({
    version: Schema.Literal(1),
    status: Schema.Int.check(
      Schema.isGreaterThanOrEqualTo(200),
      Schema.isLessThanOrEqualTo(599),
    ),
    url: Schema.String,
    headers: Schema.Struct({
      "content-type": Schema.optionalKey(Schema.String),
      "content-length": Schema.optionalKey(Schema.String),
    }),
  }),
);

const decodeResponseBody = Schema.decodeUnknownOption(
  Schema.Struct({
    bodyBase64: Schema.String.check(
      Schema.isMaxLength(4 * Math.ceil(MAX_AUTH_RESPONSE_BYTES / 3)),
    ),
  }),
);

let nextRequestId = 0;

class BufferedAuthResponse
  extends Inspectable.Class
  implements HttpClientResponse.HttpClientResponse
{
  readonly [HttpIncomingMessage.TypeId]: typeof HttpIncomingMessage.TypeId =
    HttpIncomingMessage.TypeId;
  readonly [HttpClientResponse.TypeId]: typeof HttpClientResponse.TypeId =
    HttpClientResponse.TypeId;
  readonly cookies = Cookies.empty;
  readonly remoteAddress = Option.none<string>();

  constructor(
    readonly request: HttpClientRequest.HttpClientRequest,
    readonly status: number,
    readonly url: string,
    readonly headers: Headers.Headers,
    private readonly bytes: Uint8Array,
  ) {
    super();
  }

  decodeError(): HttpClientError.HttpClientError {
    return new HttpClientError.HttpClientError({
      reason: new HttpClientError.DecodeError({
        request: this.request,
        response: this,
        description: "Private auth response could not be decoded",
      }),
    });
  }

  get stream() {
    return Stream.succeed(this.bytes);
  }

  get arrayBuffer() {
    return Effect.sync(() => this.bytes.slice().buffer);
  }

  get text() {
    return Effect.try({
      try: () => new TextDecoder("utf-8", { fatal: true }).decode(this.bytes),
      catch: () => this.decodeError(),
    });
  }

  get json() {
    return this.text.pipe(
      Effect.flatMap(
        Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Json)),
      ),
      Effect.mapError(() => this.decodeError()),
    );
  }

  get urlParamsBody() {
    return Effect.map(this.text, (text) =>
      UrlParams.fromInput(new URLSearchParams(text)),
    );
  }

  get formData(): Effect.Effect<FormData, HttpClientError.HttpClientError> {
    return Effect.fail(this.decodeError());
  }

  get upgrade(): HttpClientResponse.HttpClientResponse["upgrade"] {
    return Effect.fail(this.decodeError());
  }

  toJSON(): unknown {
    return { _id: "PrivateAuthResponse", status: this.status };
  }

  pipe() {
    return Pipeable.pipeArguments(this, arguments);
  }
}

export const makeNativeAuthTransport = Effect.fn("NativeAuthTransport.make")(
  function* (server: DiscoveredServer) {
    const device = yield* Native.Device;
    const native: unknown =
      device.os === "ios" ? device.module(NATIVE_AUTH_MODULE_NAME) : undefined;
    if (
      !isNativeAuthModule(native) ||
      !server.authBaseUrl.startsWith("https://")
    ) {
      return yield* new AuthStorageError({ reason: "unavailable" });
    }

    return {
      send: Effect.fn("NativeAuthTransport.send")(function* (
        sessionHandle: SessionHandle,
        request: HttpClientRequest.HttpClientRequest,
      ) {
        const safeRequest = HttpClientRequest.get(server.authBaseUrl);
        const failure = () =>
          new HttpClientError.HttpClientError({
            reason: new HttpClientError.TransportError({
              request: safeRequest,
              description: "Private native auth request failed",
            }),
          });
        const path = request.url.slice(server.authBaseUrl.length);
        const expectedMethod =
          path === AUTH_PATHS.getSession || path === AUTH_PATHS.convexToken
            ? "GET"
            : "POST";
        if (
          sessionHandle !== server.sessionContainerKey ||
          !Object.values(AUTH_PATHS).some(
            (allowed) => request.url === server.authBaseUrl + allowed,
          ) ||
          request.method !== expectedMethod ||
          request.urlParams.params.length !== 0 ||
          Option.isSome(request.hash) ||
          (request.body._tag !== "Empty" &&
            request.body._tag !== "Uint8Array") ||
          (request.method === "GET" && request.body._tag !== "Empty")
        ) {
          return yield* failure();
        }
        let body: string | null = null;
        if (request.body._tag === "Uint8Array") {
          const bytes = request.body.body;
          if (bytes.byteLength > MAX_AUTH_RESPONSE_BYTES) {
            return yield* failure();
          }
          body = yield* Effect.try({
            try: () => new TextDecoder("utf-8", { fatal: true }).decode(bytes),
            catch: failure,
          });
        }
        if (request.method === "POST" && body === null) {
          return yield* failure();
        }
        nextRequestId += 1;
        const id = `auth-${nextRequestId}`;
        yield* Effect.acquireRelease(Effect.void, () =>
          Effect.promise(() => native.cancelRequest(id)),
        );
        const raw = yield* Effect.tryPromise({
          try: () =>
            native.sendRequest(
              id,
              server.serverOrigin,
              sessionHandle,
              server.authBaseUrl,
              request.url,
              request.method,
              body,
            ),
          catch: failure,
        });
        const decoded = decodeResponseHead(raw);
        if (Option.isNone(decoded) || decoded.value.url !== request.url) {
          return yield* failure();
        }
        const wire = decoded.value;
        const decodeFailure = () =>
          new BufferedAuthResponse(
            safeRequest,
            wire.status,
            wire.url,
            Headers.fromInput(wire.headers),
            new Uint8Array(),
          ).decodeError();
        const bodyWire = decodeResponseBody(raw);
        if (Option.isNone(bodyWire)) return yield* decodeFailure();
        const bytes = Base64.decode(bodyWire.value.bodyBase64);
        if (
          Result.isFailure(bytes) ||
          bytes.success.byteLength > MAX_AUTH_RESPONSE_BYTES
        ) {
          return yield* decodeFailure();
        }
        return new BufferedAuthResponse(
          safeRequest,
          wire.status,
          wire.url,
          Headers.fromInput(wire.headers),
          bytes.success,
        );
      }),
      clearCredentials: Effect.fn("NativeAuthTransport.clearCredentials")(
        function* (sessionHandle: SessionHandle) {
          if (sessionHandle !== server.sessionContainerKey) {
            return yield* new AuthStorageError({ reason: "unavailable" });
          }
          yield* Effect.tryPromise({
            try: () =>
              native.clearCredentials(
                server.serverOrigin,
                sessionHandle,
                server.authBaseUrl,
              ),
            catch: () => new AuthStorageError({ reason: "unavailable" }),
          });
        },
      ),
    } satisfies NativeAuthCapabilities;
  },
);
