import { Context, Effect, Layer } from "effect";
import { FetchHttpClient, HttpClient, HttpClientError } from "effect/http";

/**
 * Pre-send safety guarantees required from a discovery HTTP transport before
 * any request leaves the process.
 *
 * Neither React Native's polyfilled `fetch` nor `@effect/ui-native`'s
 * `NativeHttpClient` satisfies these guarantees on iOS because both delegate
 * to `NSURLSession` with automatic redirect following and shared cookies.
 *
 * Remaining Mac/iOS work for a thin native `URLSession` adapter:
 * - Build an ephemeral `URLSessionConfiguration.ephemeral` with
 *   `httpShouldSetCookies = false`, `httpCookieStorage = nil`,
 *   `urlCache = nil`, `urlCredentialStorage = nil`, and
 *   `waitsForConnectivity = false`.
 * - Attach a `URLSessionTaskDelegate` whose
 *   `urlSession(_:task:willPerformHTTPRedirection:newRequest:completionHandler:)`
 *   calls `completionHandler(nil)` so 3xx responses return without following
 *   `Location`.
 * - Stream response bytes incrementally through `URLSessionDataDelegate` into
 *   `HttpClientResponse.stream` and call `task.cancel()` immediately when the
 *   Effect `AbortSignal` aborts.
 * - Wrap that native module in `HttpClient.make` and provide it via
 *   `DiscoveryTransport` with all four capabilities set to `true`.
 */
export interface DiscoveryTransportCapabilities {
  readonly manualRedirects: boolean;
  readonly omitAmbientCookies: boolean;
  readonly disableCache: boolean;
  readonly streamingAbort: boolean;
}

/** Contract for an HTTP transport that enforces discovery safety before sending. */
export interface DiscoveryTransportInterface {
  readonly capabilities: DiscoveryTransportCapabilities;
  readonly client: HttpClient.HttpClient;
}

/**
 * Effect service tag for a discovery-safe HTTP transport.
 *
 * Requiring `DiscoveryTransport` instead of general `HttpClient.HttpClient`
 * keeps unconfigured Fetch or cookie-bearing native transports from being
 * wired into discovery accidentally.
 */
export class DiscoveryTransport extends Context.Service<
  DiscoveryTransport,
  DiscoveryTransportInterface
>()("@lyrid/ios/DiscoveryTransport") {}

const DISCOVERY_FETCH_REQUEST_INIT: globalThis.RequestInit = {
  redirect: "manual",
  credentials: "omit",
  cache: "no-store",
};

/**
 * Fetch-backed `DiscoveryTransport` Layer for standard Web, Node, and Bun
 * runtimes.
 *
 * Forces `{ redirect: "manual", credentials: "omit", cache: "no-store" }`
 * before every fetch call regardless of outer `FetchHttpClient.RequestInit`.
 * On React Native or runtimes missing streaming and abort primitives, reports
 * unsupported capabilities and refuses to send rather than faking guarantees.
 */
export const FetchDiscoveryTransportLive: Layer.Layer<DiscoveryTransport> =
  Layer.effect(
    DiscoveryTransport,
    Effect.gen(function* () {
      const isReactNative =
        typeof globalThis.navigator === "object" &&
        globalThis.navigator !== null &&
        "product" in globalThis.navigator &&
        globalThis.navigator.product === "ReactNative";
      const supported =
        !isReactNative &&
        typeof globalThis.fetch === "function" &&
        typeof globalThis.AbortController === "function" &&
        typeof globalThis.ReadableStream === "function";
      const capabilities: DiscoveryTransportCapabilities = {
        manualRedirects: supported,
        omitAmbientCookies: supported,
        disableCache: supported,
        streamingAbort: supported,
      };

      if (!supported) {
        return DiscoveryTransport.of({
          capabilities,
          client: HttpClient.make((request) =>
            Effect.fail(
              new HttpClientError.HttpClientError({
                reason: new HttpClientError.TransportError({
                  request,
                  description:
                    "Discovery transport is not supported in this runtime",
                }),
              }),
            ),
          ),
        });
      }

      const fetchClient = yield* HttpClient.HttpClient;
      const client = HttpClient.transformResponse(fetchClient, (effect) =>
        effect.pipe(
          Effect.provideService(
            FetchHttpClient.RequestInit,
            DISCOVERY_FETCH_REQUEST_INIT,
          ),
        ),
      );

      return DiscoveryTransport.of({ capabilities, client });
    }),
  ).pipe(Layer.provide(FetchHttpClient.layer));
