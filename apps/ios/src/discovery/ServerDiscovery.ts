import { LOCAL_SERVERS } from "./LocalServers";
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
  Stream,
} from "effect";
import {
  HttpClient,
  type HttpClientError,
  HttpClientRequest,
  HttpClientResponse,
} from "effect/http";
import { DiscoveryTransport } from "./DiscoveryTransport";
import {
  type DiscoveredServer,
  IOS_HANDOFF_CAPABILITIES_PATH,
  InvalidDiscoveryPayload,
  IosHandoffCapabilities,
  MAX_DISCOVERY_RESPONSE_BYTES,
  MOBILE_CONFIG_PATH,
  parseMobileServerConfig,
  UnsupportedServer,
} from "./MobileServerConfig";
import { DEFAULT_SERVER_ORIGIN, type ServerOrigin } from "./ServerOrigin";

/** Typed failure returned when a discovery endpoint redirects instead of answering directly. */
export class DiscoveryRedirectRefused extends Schema.TaggedError<
  DiscoveryRedirectRefused,
  { readonly brand: unique symbol }
>()("Discovery.RedirectRefused", { status: Schema.Int }) {}

/** Typed failure returned when a discovery request fails at the network, timeout, or transport-capability layer. */
export class DiscoveryTransportError extends Schema.TaggedError<
  DiscoveryTransportError,
  { readonly brand: unique symbol }
>()("Discovery.TransportError", {
  reason: Schema.Literals(["network", "timeout", "unsupported_transport"]),
}) {}

/** Typed failure returned for non-200 HTTP statuses other than redirects and unsupported 404/405. */
export class DiscoveryHttpStatusError extends Schema.TaggedError<
  DiscoveryHttpStatusError,
  { readonly brand: unique symbol }
>()("Discovery.HttpStatusError", { status: Schema.Int }) {}

/** Expected typed failures when discovering a server or probing handoff capabilities. */
export type ServerDiscoveryError =
  | DiscoveryRedirectRefused
  | UnsupportedServer
  | DiscoveryTransportError
  | DiscoveryHttpStatusError
  | InvalidDiscoveryPayload;

/** Optional overrides when constructing a `ServerDiscovery` Layer. */
export interface ServerDiscoveryOptions {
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
  readonly checkBrowserPasskeyHandoff: (
    server: DiscoveredServer,
  ) => Effect.Effect<IosHandoffCapabilities, ServerDiscoveryError>;
}

/** Effect service tag for direct Lyrid server discovery. */
export class ServerDiscovery extends Context.Service<
  ServerDiscovery,
  ServerDiscoveryInterface
>()("@lyrid/ios/ServerDiscovery") {}

const requestsMetric = Metric.counter("lyrid.discovery.requests");
const attemptsMetric = Metric.counter("lyrid.discovery.attempts");
const durationMetric = Metric.timer("lyrid.discovery.duration", {
  boundaries: [1, 5, 10, 25, 50, 100, 250, 500, 1000, 2500, 5000],
});
const decodeHandoff = Schema.decodeUnknownEffect(IosHandoffCapabilities);

function classifyOutcome<A>(
  exit: Exit.Exit<A, ServerDiscoveryError>,
): "success" | "refused" | "cancelled" | "failure" | "defect" {
  return Exit.match(exit, {
    onSuccess: () => "success",
    onFailure: (cause) => {
      if (Cause.hasInterruptsOnly(cause)) return "cancelled";
      const error = Cause.findErrorOption(cause);
      if (Option.isNone(error)) return "defect";
      return Match.value(error.value).pipe(
        Match.tagsExhaustive({
          "Discovery.RedirectRefused": () => "refused" as const,
          "Discovery.UnsupportedServer": () => "refused" as const,
          "Discovery.InvalidPayload": () => "refused" as const,
          "Discovery.TransportError": ({ reason }) =>
            reason === "unsupported_transport"
              ? ("refused" as const)
              : ("failure" as const),
          "Discovery.HttpStatusError": () => "failure" as const,
        }),
      );
    },
  });
}

function isRetryable(error: ServerDiscoveryError): boolean {
  return Match.value(error).pipe(
    Match.tagsExhaustive({
      "Discovery.TransportError": ({ reason }) =>
        reason !== "unsupported_transport",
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

const observe = Effect.fnUntraced(function* <A, E extends ServerDiscoveryError>(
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

  const decoder = new TextDecoder("utf-8", { fatal: true });
  let text = "";
  let totalBytes = 0;

  yield* Stream.runForEach(response.stream, (chunk) => {
    totalBytes += chunk.byteLength;
    if (totalBytes > MAX_DISCOVERY_RESPONSE_BYTES) {
      return Effect.fail(new InvalidDiscoveryPayload({ reason: "too_large" }));
    }
    return Effect.try({
      try: () => {
        text += decoder.decode(chunk, { stream: true });
      },
      catch: () => new InvalidDiscoveryPayload({ reason: "malformed" }),
    });
  }).pipe(
    Effect.mapError((error) =>
      error._tag === "Discovery.InvalidPayload"
        ? error
        : mapHttpClientError(error),
    ),
  );

  return yield* Effect.try({
    try: (): unknown => JSON.parse(text + decoder.decode()),
    catch: () => new InvalidDiscoveryPayload({ reason: "malformed" }),
  });
});

/** Creates a `ServerDiscovery` Layer backed by the provided `DiscoveryTransport`. */
export function makeServerDiscoveryLayer(
  options: ServerDiscoveryOptions = {},
): Layer.Layer<ServerDiscovery, never, DiscoveryTransport> {
  const requestTimeout = options.requestTimeout ?? "10 seconds";
  const maxRetries = options.maxRetries ?? 1;
  const retryBaseDelay = options.retryBaseDelay ?? "200 millis";

  return Layer.effect(
    ServerDiscovery,
    Effect.gen(function* () {
      const transport = yield* DiscoveryTransport;
      const transportSupported =
        transport.capabilities.manualRedirects &&
        transport.capabilities.omitAmbientCookies &&
        transport.capabilities.disableCache &&
        transport.capabilities.streamingAbort;
      const scopedClient = HttpClient.withScope(transport.client);

      const getJson = Effect.fnUntraced(function* (
        targetUrl: string,
        missingReason: "missing_config" | "handoff_unavailable",
      ) {
        if (!transportSupported) {
          return yield* new DiscoveryTransportError({
            reason: "unsupported_transport",
          });
        }

        const request = HttpClientRequest.get(targetUrl).pipe(
          HttpClientRequest.acceptJson,
          HttpClientRequest.setHeader("cache-control", "no-store"),
        );

        const attempt = Effect.gen(function* () {
          yield* Metric.update(attemptsMetric, 1);

          const outcome = yield* Effect.scoped(
            Effect.gen(function* () {
              // Leave traceparent/b3 off unverified discovery targets.
              const response = yield* scopedClient
                .execute(request)
                .pipe(
                  Effect.provideService(
                    HttpClient.TracerPropagationEnabled,
                    false,
                  ),
                  Effect.mapError(mapHttpClientError),
                );

              if (
                response.status === 0 ||
                (response.status >= 300 && response.status < 400) ||
                (response.url !== "" && response.url !== targetUrl) ||
                Option.exists(
                  HttpClientResponse.toWeb(response),
                  (web) => web.redirected || web.type === "opaqueredirect",
                )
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
                  Effect.fail(
                    new DiscoveryHttpStatusError({ status: res.status }),
                  ),
              });
            }),
          ).pipe(Effect.timeoutOption(requestTimeout));

          if (Option.isNone(outcome)) {
            return yield* new DiscoveryTransportError({ reason: "timeout" });
          }

          return outcome.value;
        });

        if (maxRetries <= 0) return yield* attempt;
        return yield* Effect.retry(attempt, {
          schedule: Schedule.exponential(retryBaseDelay),
          times: maxRetries,
          while: isRetryable,
        });
      });

      const discover = Effect.fn("ServerDiscovery.discover")(function* (
        origin: ServerOrigin,
      ) {
        return yield* observe(
          "discovery.completed",
          Effect.flatMap(
            LOCAL_SERVERS[origin] === undefined
              ? getJson(`${origin}${MOBILE_CONFIG_PATH}`, "missing_config")
              : Effect.succeed(LOCAL_SERVERS[origin]),
            (payload) => parseMobileServerConfig(origin, payload),
          ),
        );
      });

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
        discoverDefault: discover(DEFAULT_SERVER_ORIGIN),
        discover,
        checkBrowserPasskeyHandoff,
      });
    }),
  );
}

/** Default live `ServerDiscovery` Layer targeting `https://reader.bhekani.com`. */
export const ServerDiscoveryLive: Layer.Layer<
  ServerDiscovery,
  never,
  DiscoveryTransport
> = makeServerDiscoveryLayer();
