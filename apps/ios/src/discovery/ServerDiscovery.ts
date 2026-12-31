import {
  Cause,
  Context,
  type Duration,
  Effect,
  Exit,
  Layer,
  Match,
  Metric,
  Option,
  Schedule,
  Schema,
} from "effect";
import {
  FetchHttpClient,
  HttpClient,
  type HttpClientError,
  HttpClientRequest,
  HttpClientResponse,
} from "effect/http";
import {
  type DiscoveredServer,
  InvalidDiscoveryPayload,
  IOS_HANDOFF_CAPABILITIES_PATH,
  IosHandoffCapabilities,
  MAX_DISCOVERY_RESPONSE_BYTES,
  MOBILE_CONFIG_PATH,
  parseMobileServerConfig,
  UnsupportedServer,
} from "./MobileServerConfig";
import {
  DEFAULT_SERVER_ORIGIN,
  type InvalidServerOrigin,
  parseEnteredServerOrigin,
  type ServerOrigin,
} from "./ServerOrigin";

/** Typed failure returned when a discovery endpoint redirects instead of answering directly. */
export class DiscoveryRedirectRefused extends Schema.TaggedError<
  DiscoveryRedirectRefused,
  { readonly brand: unique symbol }
>()("Discovery.RedirectRefused", { status: Schema.Int }) {}

/** Typed failure returned when a discovery request fails at the network or timeout layer. */
export class DiscoveryTransportError extends Schema.TaggedError<
  DiscoveryTransportError,
  { readonly brand: unique symbol }
>()("Discovery.TransportError", {
  reason: Schema.Literals(["network", "timeout"]),
}) {}

/** Typed failure returned for non-200 HTTP statuses other than redirects and unsupported 404/405. */
export class DiscoveryHttpStatusError extends Schema.TaggedError<
  DiscoveryHttpStatusError,
  { readonly brand: unique symbol }
>()("Discovery.HttpStatusError", { status: Schema.Int }) {}

/** Expected typed failures when discovering a parsed `ServerOrigin` or probing handoff capabilities. */
export type ServerDiscoveryError =
  | DiscoveryRedirectRefused
  | UnsupportedServer
  | DiscoveryTransportError
  | DiscoveryHttpStatusError
  | InvalidDiscoveryPayload;

/** Expected typed failures when parsing and discovering a user-entered server address. */
export type EnteredServerDiscoveryError =
  | InvalidServerOrigin
  | ServerDiscoveryError;

/** Optional overrides when constructing a `ServerDiscovery` Layer. */
export interface ServerDiscoveryOptions {
  readonly defaultOrigin?: ServerOrigin;
  readonly requestTimeout?: Duration.Input;
  readonly maxRetries?: number;
  readonly retryBaseDelay?: Duration.Input;
}

/** Contract for direct hosted and self-hosted server discovery. */
export interface ServerDiscoveryInterface {
  readonly discoverDefault: Effect.Effect<
    DiscoveredServer,
    ServerDiscoveryError
  >;
  readonly discover: (
    origin: ServerOrigin,
  ) => Effect.Effect<DiscoveredServer, ServerDiscoveryError>;
  readonly discoverEntered: (
    rawAddress: string,
  ) => Effect.Effect<DiscoveredServer, EnteredServerDiscoveryError>;
  readonly checkBrowserPasskeyHandoff: (
    server: DiscoveredServer,
  ) => Effect.Effect<IosHandoffCapabilities, ServerDiscoveryError>;
}

/** Effect service tag for direct Lyrid server discovery. */
export class ServerDiscovery extends Context.Service<
  ServerDiscovery,
  ServerDiscoveryInterface
>()("@lyrid/ios/ServerDiscovery") {}

/**
 * Fetch-backed `RequestInit` layer that disables redirect following and
 * ambient cookies for unauthenticated discovery requests.
 */
export const discoveryFetchRequestInitLayer: Layer.Layer<FetchHttpClient.RequestInit> =
  Layer.succeed(FetchHttpClient.RequestInit, {
    redirect: "manual",
    credentials: "omit",
    cache: "no-store",
  });

const requestsMetric = Metric.counter("lyrid.discovery.requests");
const attemptsMetric = Metric.counter("lyrid.discovery.attempts");
const durationMetric = Metric.timer("lyrid.discovery.duration", {
  boundaries: [1, 5, 10, 25, 50, 100, 250, 500, 1000, 2500, 5000],
});
const textEncoder = new TextEncoder();
const decodeHandoff = Schema.decodeUnknownEffect(IosHandoffCapabilities);

function classifyOutcome<A>(
  exit: Exit.Exit<A, EnteredServerDiscoveryError>,
): "success" | "refused" | "cancelled" | "failure" | "defect" {
  return Exit.match(exit, {
    onSuccess: () => "success",
    onFailure: (cause) => {
      if (Cause.hasInterruptsOnly(cause)) return "cancelled";
      const error = Cause.findErrorOption(cause);
      if (Option.isNone(error)) return "defect";
      return Match.value(error.value).pipe(
        Match.tagsExhaustive({
          "Discovery.InvalidServerOrigin": () => "refused" as const,
          "Discovery.RedirectRefused": () => "refused" as const,
          "Discovery.UnsupportedServer": () => "refused" as const,
          "Discovery.InvalidPayload": () => "refused" as const,
          "Discovery.TransportError": () => "failure" as const,
          "Discovery.HttpStatusError": () => "failure" as const,
        }),
      );
    },
  });
}

function isRetryable(error: ServerDiscoveryError): boolean {
  return Match.value(error).pipe(
    Match.tagsExhaustive({
      "Discovery.TransportError": () => true,
      "Discovery.HttpStatusError": ({ status }) =>
        status === 408 ||
        status === 500 ||
        status === 502 ||
        status === 503 ||
        status === 504,
      "Discovery.RedirectRefused": () => false,
      "Discovery.UnsupportedServer": () => false,
      "Discovery.InvalidPayload": () => false,
    }),
  );
}

function mapHttpClientError(
  error: HttpClientError.HttpClientError,
): ServerDiscoveryError {
  return Match.value(error.reason).pipe(
    Match.tagsExhaustive({
      TransportError: () => new DiscoveryTransportError({ reason: "network" }),
      EncodeError: () => new DiscoveryTransportError({ reason: "network" }),
      InvalidUrlError: () => new DiscoveryTransportError({ reason: "network" }),
      EmptyBodyError: () =>
        new InvalidDiscoveryPayload({ reason: "malformed" }),
      DecodeError: () => new InvalidDiscoveryPayload({ reason: "malformed" }),
      StatusCodeError: ({ response }) =>
        new DiscoveryHttpStatusError({ status: response.status }),
    }),
  );
}

const observe = Effect.fnUntraced(function* <
  A,
  E extends EnteredServerDiscoveryError,
>(
  eventName: "discovery.completed" | "discovery.handoff.checked",
  effect: Effect.Effect<A, E>,
) {
  return yield* Effect.uninterruptibleMask((restore) =>
    Effect.gen(function* () {
      const [elapsed, exit] = yield* Effect.timed(Effect.exit(restore(effect)));
      const outcome = classifyOutcome(exit);
      yield* Metric.update(
        Metric.withAttributes(requestsMetric, { outcome }),
        1,
      );
      yield* Metric.update(
        Metric.withAttributes(durationMetric, { outcome }),
        elapsed,
      );
      yield* Effect.annotateCurrentSpan("outcome", outcome);
      yield* Effect.logInfo(eventName).pipe(Effect.annotateLogs({ outcome }));
      return yield* exit;
    }),
  );
});

const readJsonBody = Effect.fnUntraced(function* (
  response: HttpClientResponse.HttpClientResponse,
) {
  const contentType = response.headers["content-type"];
  if (contentType !== undefined) {
    const mediaType = (contentType.split(";", 1)[0] ?? "").trim().toLowerCase();
    if (
      mediaType !== "" &&
      mediaType !== "application/json" &&
      !(mediaType.startsWith("application/") && mediaType.endsWith("+json"))
    ) {
      return yield* new InvalidDiscoveryPayload({ reason: "malformed" });
    }
  }

  const declared = Number(response.headers["content-length"]);
  if (Number.isFinite(declared) && declared > MAX_DISCOVERY_RESPONSE_BYTES) {
    return yield* new InvalidDiscoveryPayload({ reason: "too_large" });
  }

  const text = yield* response.text.pipe(Effect.mapError(mapHttpClientError));
  if (textEncoder.encode(text).byteLength > MAX_DISCOVERY_RESPONSE_BYTES) {
    return yield* new InvalidDiscoveryPayload({ reason: "too_large" });
  }

  return yield* Effect.try({
    try: (): unknown => JSON.parse(text),
    catch: () => new InvalidDiscoveryPayload({ reason: "malformed" }),
  });
});

/** Creates a `ServerDiscovery` Layer backed by the provided `HttpClient`. */
export function makeServerDiscoveryLayer(
  options: ServerDiscoveryOptions = {},
): Layer.Layer<ServerDiscovery, never, HttpClient.HttpClient> {
  const defaultOrigin = options.defaultOrigin ?? DEFAULT_SERVER_ORIGIN;
  const requestTimeout = options.requestTimeout ?? "10 seconds";
  const maxRetries = options.maxRetries ?? 1;
  const retryBaseDelay = options.retryBaseDelay ?? "200 millis";

  return Layer.effect(
    ServerDiscovery,
    Effect.gen(function* () {
      const httpClient = yield* HttpClient.HttpClient;

      const getJson = Effect.fnUntraced(function* (
        targetUrl: string,
        missingReason: "missing_config" | "handoff_unavailable",
      ) {
        const request = HttpClientRequest.get(targetUrl).pipe(
          HttpClientRequest.acceptJson,
          HttpClientRequest.setHeader("cache-control", "no-store"),
        );

        const attempt = Effect.gen(function* () {
          yield* Metric.update(attemptsMetric, 1);

          // Leave traceparent/b3 off unverified discovery targets.
          const responseOption = yield* httpClient
            .execute(request)
            .pipe(
              Effect.provideService(HttpClient.TracerPropagationEnabled, false),
              Effect.mapError(mapHttpClientError),
              Effect.timeoutOption(requestTimeout),
            );
          if (Option.isNone(responseOption)) {
            return yield* new DiscoveryTransportError({ reason: "timeout" });
          }

          const response = responseOption.value;
          const web = HttpClientResponse.toWeb(response);
          if (
            (response.status >= 300 && response.status < 400) ||
            (Option.isSome(web) && web.value.redirected) ||
            (response.url !== "" && response.url !== targetUrl)
          ) {
            return yield* new DiscoveryRedirectRefused({
              status: response.status,
            });
          }

          return yield* HttpClientResponse.matchStatus(response, {
            200: readJsonBody,
            404: (res) =>
              Effect.fail(
                new UnsupportedServer({
                  reason: missingReason,
                  status: res.status,
                }),
              ),
            405: (res) =>
              Effect.fail(
                new UnsupportedServer({
                  reason: missingReason,
                  status: res.status,
                }),
              ),
            orElse: (res) =>
              Effect.fail(new DiscoveryHttpStatusError({ status: res.status })),
          });
        });

        if (maxRetries <= 0) return yield* attempt;
        return yield* Effect.retry(attempt, {
          schedule: Schedule.exponential(retryBaseDelay),
          times: maxRetries,
          while: isRetryable,
        });
      });

      const discoverCore = Effect.fnUntraced(function* (origin: ServerOrigin) {
        const payload = yield* getJson(
          `${origin}${MOBILE_CONFIG_PATH}`,
          "missing_config",
        );
        return yield* parseMobileServerConfig(origin, payload);
      });

      const discover = Effect.fn("ServerDiscovery.discover")(function* (
        origin: ServerOrigin,
      ) {
        return yield* observe("discovery.completed", discoverCore(origin));
      });

      const discoverDefault: Effect.Effect<
        DiscoveredServer,
        ServerDiscoveryError
      > = Effect.withSpan(
        observe("discovery.completed", discoverCore(defaultOrigin)),
        "ServerDiscovery.discoverDefault",
      );

      const discoverEntered = Effect.fn("ServerDiscovery.discoverEntered")(
        function* (rawAddress: string) {
          return yield* observe(
            "discovery.completed",
            Effect.flatMap(parseEnteredServerOrigin(rawAddress), discoverCore),
          );
        },
      );

      const checkBrowserPasskeyHandoff = Effect.fn(
        "ServerDiscovery.checkBrowserPasskeyHandoff",
      )(function* (server: DiscoveredServer) {
        return yield* observe(
          "discovery.handoff.checked",
          Effect.flatMap(
            getJson(
              `${server.authBaseUrl}${IOS_HANDOFF_CAPABILITIES_PATH}`,
              "handoff_unavailable",
            ),
            (payload) =>
              decodeHandoff(payload).pipe(
                Effect.mapError(
                  () => new InvalidDiscoveryPayload({ reason: "malformed" }),
                ),
              ),
          ),
        );
      });

      return ServerDiscovery.of({
        discoverDefault,
        discover,
        discoverEntered,
        checkBrowserPasskeyHandoff,
      });
    }),
  );
}

/** Default live `ServerDiscovery` Layer targeting `https://reader.bhekani.com`. */
export const ServerDiscoveryLive: Layer.Layer<
  ServerDiscovery,
  never,
  HttpClient.HttpClient
> = makeServerDiscoveryLayer();
