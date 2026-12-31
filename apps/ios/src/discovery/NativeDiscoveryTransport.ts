import { Native } from "@effect/ui-native";
import {
  Cause,
  Effect,
  Inspectable,
  Layer,
  Match,
  Option,
  Pipeable,
  Queue,
  Result,
  Schema,
  Stream,
} from "effect";
import { Base64 } from "effect/encoding";
import {
  Cookies,
  Headers,
  HttpClient,
  HttpClientError,
  type HttpClientRequest,
  HttpClientResponse,
  HttpIncomingMessage,
  UrlParams,
} from "effect/http";
import {
  DiscoveryTransport,
  type DiscoveryTransportCapabilities,
} from "./DiscoveryTransport";
import {
  IOS_HANDOFF_CAPABILITIES_PATH,
  MAX_DISCOVERY_RESPONSE_BYTES,
  MOBILE_CONFIG_PATH,
} from "./MobileServerConfig";

/** React Native native module name registered by the EffectHost iOS target. */
export const NATIVE_DISCOVERY_MODULE_NAME = "LyridDiscoveryTransport";

/** Event name emitted by the native iOS discovery transport module. */
export const NATIVE_DISCOVERY_EVENT_NAME = "lyridDiscoveryEvent";

/** Wire protocol version shared between Swift `DiscoveryTransportEngine` and this adapter. */
export const NATIVE_DISCOVERY_PROTOCOL_VERSION = 1 as const;

const MAX_BUFFERED_BYTES = MAX_DISCOVERY_RESPONSE_BYTES + 1;
let nextRequestId = 0;

interface NativeDiscoveryModule {
  readonly startRequest: (
    requestId: string,
    url: string,
    maxBytes: number,
  ) => void;
  readonly cancelRequest: (requestId: string) => void;
  readonly addListener: (eventName: string) => void;
  readonly removeListeners: (count: number) => void;
}

function isNativeDiscoveryModule(
  value: unknown,
): value is NativeDiscoveryModule {
  if (typeof value !== "object" || value === null) return false;
  return (
    "startRequest" in value &&
    typeof value.startRequest === "function" &&
    "cancelRequest" in value &&
    typeof value.cancelRequest === "function" &&
    "addListener" in value &&
    typeof value.addListener === "function" &&
    "removeListeners" in value &&
    typeof value.removeListeners === "function"
  );
}

const NativeDiscoveryErrorCode = Schema.Literals([
  "invalid_request",
  "network",
  "cancelled",
  "response_too_large",
]);

type NativeDiscoveryErrorCode = typeof NativeDiscoveryErrorCode.Type;

const NativeDiscoveryEvent = Schema.Union([
  Schema.Struct({
    version: Schema.Literal(NATIVE_DISCOVERY_PROTOCOL_VERSION),
    requestId: Schema.NonEmptyString,
    kind: Schema.Literal("response"),
    status: Schema.Int,
    url: Schema.String,
    headers: Schema.Record(Schema.String, Schema.String),
  }),
  Schema.Struct({
    version: Schema.Literal(NATIVE_DISCOVERY_PROTOCOL_VERSION),
    requestId: Schema.NonEmptyString,
    kind: Schema.Literal("chunk"),
    dataBase64: Schema.String,
  }),
  Schema.Struct({
    version: Schema.Literal(NATIVE_DISCOVERY_PROTOCOL_VERSION),
    requestId: Schema.NonEmptyString,
    kind: Schema.Literal("complete"),
  }),
  Schema.Struct({
    version: Schema.Literal(NATIVE_DISCOVERY_PROTOCOL_VERSION),
    requestId: Schema.NonEmptyString,
    kind: Schema.Literal("error"),
    code: NativeDiscoveryErrorCode,
  }),
]);

const decodeNativeEvent = Schema.decodeUnknownOption(NativeDiscoveryEvent);
const decodeJsonText = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Json),
);

type ExchangeError = NativeDiscoveryErrorCode | "invalid_chunk";

const EXCHANGE_ERROR_DESCRIPTIONS: Readonly<Record<ExchangeError, string>> = {
  invalid_request: "Discovery request rejected by native transport",
  network: "Native discovery network failure",
  cancelled: "Native discovery request cancelled",
  response_too_large: "Native discovery response exceeded byte limit",
  invalid_chunk: "Native discovery transport emitted invalid chunk",
};

interface ResponseHead {
  readonly status: number;
  readonly url: string;
  readonly headers: Headers.Headers;
}

class Exchange {
  head: ResponseHead | undefined = undefined;
  readonly chunks: Array<Uint8Array> = [];
  receivedBytes = 0;
  done = false;
  error: ExchangeError | undefined = undefined;
  streamed = false;
  readonly listeners = new Set<() => void>();

  private readonly requestId: string;
  private readonly native: NativeDiscoveryModule;
  private readonly exchanges: Map<string, Exchange>;
  private readonly signal: AbortSignal;

  constructor(
    requestId: string,
    native: NativeDiscoveryModule,
    exchanges: Map<string, Exchange>,
    signal: AbortSignal,
  ) {
    this.requestId = requestId;
    this.native = native;
    this.exchanges = exchanges;
    this.signal = signal;
    this.exchanges.set(requestId, this);
    this.signal.addEventListener("abort", this.abort, { once: true });
  }

  private notify(): void {
    for (const listener of Array.from(this.listeners)) {
      listener();
    }
  }

  private detach(): void {
    this.exchanges.delete(this.requestId);
    this.signal.removeEventListener("abort", this.abort);
  }

  receiveResponse(head: ResponseHead): void {
    if (this.done || this.head !== undefined) return;
    this.head = head;
    this.notify();
  }

  receiveChunk(dataBase64: string): void {
    if (this.done || this.head === undefined) return;
    const decoded = Base64.decode(dataBase64);
    if (Result.isFailure(decoded)) {
      this.fail("invalid_chunk", true);
      return;
    }
    const bytes = decoded.success;
    if (bytes.byteLength === 0) return;

    const remaining = MAX_BUFFERED_BYTES - this.receivedBytes;
    if (bytes.byteLength <= remaining) {
      this.receivedBytes += bytes.byteLength;
      this.chunks.push(bytes);
      this.notify();
      return;
    }

    if (remaining > 0) {
      this.receivedBytes = MAX_BUFFERED_BYTES;
      this.chunks.push(bytes.subarray(0, remaining));
    }
    this.fail("response_too_large", true);
  }

  complete(): void {
    if (this.done) return;
    this.done = true;
    this.detach();
    this.notify();
  }

  fail(code: ExchangeError, cancelNative = false): void {
    if (this.done) return;
    this.done = true;
    this.error = code;
    if (code !== "response_too_large") {
      this.chunks.length = 0;
    }
    this.detach();
    if (cancelNative) {
      this.native.cancelRequest(this.requestId);
    }
    this.notify();
  }

  readonly abort = (): void => {
    this.fail("cancelled", true);
  };
}

class NativeDiscoveryResponse
  extends Inspectable.Class
  implements HttpClientResponse.HttpClientResponse
{
  readonly [HttpIncomingMessage.TypeId]: typeof HttpIncomingMessage.TypeId =
    HttpIncomingMessage.TypeId;
  readonly [HttpClientResponse.TypeId]: typeof HttpClientResponse.TypeId =
    HttpClientResponse.TypeId;
  readonly cookies: Cookies.Cookies = Cookies.empty;
  readonly remoteAddress: Option.Option<string> = Option.none();
  readonly request: HttpClientRequest.HttpClientRequest;
  readonly status: number;
  readonly headers: Headers.Headers;
  readonly url: string;
  private readonly exchange: Exchange;

  constructor(
    request: HttpClientRequest.HttpClientRequest,
    head: ResponseHead,
    exchange: Exchange,
  ) {
    super();
    this.request = request;
    this.status = head.status;
    this.headers = head.headers;
    this.url = head.url;
    this.exchange = exchange;
  }

  private decodeError(
    description: string,
    cause?: unknown,
  ): HttpClientError.HttpClientError {
    return new HttpClientError.HttpClientError({
      reason: new HttpClientError.DecodeError({
        request: this.request,
        response: this,
        description,
        cause,
      }),
    });
  }

  private streamError(code: ExchangeError): HttpClientError.HttpClientError {
    const description = EXCHANGE_ERROR_DESCRIPTIONS[code];
    if (code === "invalid_chunk") {
      return this.decodeError(description);
    }
    return new HttpClientError.HttpClientError({
      reason: new HttpClientError.TransportError({
        request: this.request,
        description,
      }),
    });
  }

  get stream(): Stream.Stream<Uint8Array, HttpClientError.HttpClientError> {
    return Stream.callback<Uint8Array, HttpClientError.HttpClientError>(
      (queue) =>
        Effect.acquireRelease(
          Effect.sync(() => {
            if (this.exchange.streamed) {
              Queue.failCauseUnsafe(
                queue,
                Cause.fail(
                  this.decodeError("The body was already read as a stream"),
                ),
              );
              return undefined;
            }
            this.exchange.streamed = true;
            const flush = () => {
              const chunks = this.exchange.chunks;
              for (const chunk of chunks) {
                Queue.offerUnsafe(queue, chunk);
              }
              chunks.length = 0;
              if (!this.exchange.done) return;
              if (this.exchange.error === undefined) {
                Queue.endUnsafe(queue);
              } else {
                Queue.failCauseUnsafe(
                  queue,
                  Cause.fail(this.streamError(this.exchange.error)),
                );
              }
            };
            this.exchange.listeners.add(flush);
            flush();
            return flush;
          }),
          (flush) =>
            Effect.sync(() => {
              if (flush !== undefined) {
                this.exchange.listeners.delete(flush);
              }
              if (!this.exchange.done) {
                this.exchange.abort();
              }
            }),
        ),
    );
  }

  get arrayBuffer(): Effect.Effect<
    ArrayBuffer,
    HttpClientError.HttpClientError
  > {
    return Effect.map(
      Stream.mkUint8Array(this.stream),
      (bytes) => bytes.slice().buffer,
    );
  }

  get text(): Effect.Effect<string, HttpClientError.HttpClientError> {
    return Effect.map(Stream.mkUint8Array(this.stream), (bytes) =>
      new TextDecoder("utf-8").decode(bytes),
    );
  }

  get json(): Effect.Effect<Schema.Json, HttpClientError.HttpClientError> {
    return Effect.flatMap(this.text, (text) =>
      text === ""
        ? Effect.succeed(null)
        : decodeJsonText(text).pipe(
            Effect.mapError((cause) =>
              this.decodeError("The body is not JSON", cause),
            ),
          ),
    );
  }

  get urlParamsBody(): Effect.Effect<
    UrlParams.UrlParams,
    HttpClientError.HttpClientError
  > {
    return Effect.map(this.text, (text) =>
      UrlParams.fromInput(new URLSearchParams(text)),
    );
  }

  get formData(): Effect.Effect<FormData, HttpClientError.HttpClientError> {
    return Effect.fail(
      this.decodeError("Discovery transport does not read multipart bodies"),
    );
  }

  get upgrade(): HttpClientResponse.HttpClientResponse["upgrade"] {
    return Effect.fail(
      new HttpClientError.HttpClientError({
        reason: new HttpClientError.StatusCodeError({
          request: this.request,
          response: this,
          description: "Discovery transport does not support HTTP upgrades",
        }),
      }),
    );
  }

  toJSON(): unknown {
    return HttpIncomingMessage.inspect(this, {
      _id: "HttpClientResponse",
      request: this.request.toJSON(),
      status: this.status,
    });
  }

  pipe() {
    return Pipeable.pipeArguments(this, arguments);
  }
}

function isAllowedDiscoveryUrl(url: URL): boolean {
  const host = url.hostname;
  const schemeAllowed =
    url.protocol === "https:" ||
    (url.protocol === "http:" &&
      (host === "localhost" || host === "127.0.0.1" || host === "[::1]"));
  if (
    !schemeAllowed ||
    host.includes("*") ||
    url.port === "0" ||
    url.username !== "" ||
    url.password !== "" ||
    url.search !== "" ||
    url.hash !== ""
  ) {
    return false;
  }

  const path = url.pathname;
  if (
    path.includes("//") ||
    path.includes("\\") ||
    path.includes("%") ||
    path.includes("*")
  ) {
    return false;
  }

  if (path === MOBILE_CONFIG_PATH) return true;
  if (path.endsWith(IOS_HANDOFF_CAPABILITIES_PATH)) {
    return path.length - IOS_HANDOFF_CAPABILITIES_PATH.length > 1;
  }
  return false;
}

function dispatchNativeEvent(
  exchanges: Map<string, Exchange>,
  raw: unknown,
): void {
  const decoded = decodeNativeEvent(raw);
  if (Option.isNone(decoded)) return;
  const event = decoded.value;
  const exchange = exchanges.get(event.requestId);
  if (exchange === undefined) return;

  Match.value(event).pipe(
    Match.when({ kind: "response" }, ({ status, url, headers }) => {
      exchange.receiveResponse({
        status,
        url,
        headers: Headers.fromInput(headers),
      });
    }),
    Match.when({ kind: "chunk" }, ({ dataBase64 }) => {
      exchange.receiveChunk(dataBase64);
    }),
    Match.when({ kind: "complete" }, () => {
      exchange.complete();
    }),
    Match.when({ kind: "error" }, ({ code }) => {
      exchange.fail(code);
    }),
    Match.exhaustive,
  );
}

const makeCapabilities = (
  supported: boolean,
): DiscoveryTransportCapabilities => ({
  manualRedirects: supported,
  omitAmbientCookies: supported,
  disableCache: supported,
  streamingAbort: supported,
});

/**
 * Native iOS `DiscoveryTransport` Layer backed by the isolated
 * `LyridDiscoveryTransport` `URLSession` module.
 *
 * Enforces ephemeral cookie/credential/cache isolation, manual redirects,
 * discovery-only GET endpoints, bounded response bytes, incremental streaming,
 * immediate abort cancellation, and scoped listener/request cleanup. On
 * non-iOS devices or when the native module is absent, reports unsupported
 * capabilities and refuses to send.
 */
export const NativeDiscoveryTransportLive: Layer.Layer<DiscoveryTransport> =
  Layer.effect(
    DiscoveryTransport,
    Effect.gen(function* () {
      const device = yield* Native.Device;
      const rawModule: unknown =
        device.os === "ios"
          ? device.module(NATIVE_DISCOVERY_MODULE_NAME)
          : undefined;
      if (
        typeof globalThis.AbortController !== "function" ||
        !isNativeDiscoveryModule(rawModule)
      ) {
        return DiscoveryTransport.of({
          capabilities: makeCapabilities(false),
          client: HttpClient.make((request) =>
            Effect.fail(
              new HttpClientError.HttpClientError({
                reason: new HttpClientError.TransportError({
                  request,
                  description:
                    "Native iOS discovery transport is not available in this runtime",
                }),
              }),
            ),
          ),
        });
      }

      const exchanges = new Map<string, Exchange>();

      yield* Effect.acquireRelease(
        Effect.sync(() => {
          rawModule.addListener(NATIVE_DISCOVERY_EVENT_NAME);
          return device.on(NATIVE_DISCOVERY_EVENT_NAME, (raw: unknown) => {
            dispatchNativeEvent(exchanges, raw);
          });
        }),
        (off) =>
          Effect.sync(() => {
            for (const exchange of Array.from(exchanges.values())) {
              exchange.abort();
            }
            exchanges.clear();
            off();
            rawModule.removeListeners(1);
          }),
      );

      const client = HttpClient.make((request, url, signal) => {
        const transportError = (description: string) =>
          new HttpClientError.HttpClientError({
            reason: new HttpClientError.TransportError({
              request,
              description,
            }),
          });

        if (signal.aborted) {
          return Effect.fail(
            transportError("Native discovery request cancelled"),
          );
        }

        if (
          request.method !== "GET" ||
          request.body._tag !== "Empty" ||
          !isAllowedDiscoveryUrl(url)
        ) {
          return Effect.fail(
            transportError(
              "Discovery transport only permits GET requests to discovery endpoints",
            ),
          );
        }

        return Effect.callback<
          HttpClientResponse.HttpClientResponse,
          HttpClientError.HttpClientError
        >((resume) => {
          nextRequestId += 1;
          const requestId = `d-${nextRequestId}`;
          const exchange = new Exchange(
            requestId,
            rawModule,
            exchanges,
            signal,
          );
          let settled = false;

          const onHead = () => {
            if (settled) return;
            if (exchange.head !== undefined) {
              settled = true;
              exchange.listeners.delete(onHead);
              resume(
                Effect.succeed(
                  new NativeDiscoveryResponse(request, exchange.head, exchange),
                ),
              );
              return;
            }
            if (exchange.done) {
              settled = true;
              exchange.listeners.delete(onHead);
              resume(
                Effect.fail(
                  transportError(
                    EXCHANGE_ERROR_DESCRIPTIONS[exchange.error ?? "network"],
                  ),
                ),
              );
            }
          };

          exchange.listeners.add(onHead);
          rawModule.startRequest(
            requestId,
            url.href,
            MAX_DISCOVERY_RESPONSE_BYTES,
          );
          onHead();

          return Effect.sync(() => {
            exchange.listeners.delete(onHead);
            if (!settled && !exchange.done) {
              settled = true;
              exchange.abort();
            }
          });
        });
      });

      return DiscoveryTransport.of({
        capabilities: makeCapabilities(true),
        client,
      });
    }),
  );
