import { ConvexHttpClient } from "convex/browser";
import { makeFunctionReference } from "convex/server";
import { ConvexError } from "convex/values";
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

const ReaderId = Schema.NonEmptyString.pipe(Schema.brand("ReaderId"));
export const MAX_IDENTITY_RESPONSE_BYTES = 65_536;
const CurrentReader = Schema.NullOr(
  Schema.Struct({
    isOwner: Schema.Boolean,
    email: Schema.String,
    name: Schema.String,
  }),
);

export const AdmittedReader = Schema.Struct({
  readerId: ReaderId,
  isOwner: Schema.Boolean,
});
export interface AdmittedReader extends Schema.Schema.Type<
  typeof AdmittedReader
> {}

export class IdentityTransportUnavailable extends Schema.TaggedError<
  IdentityTransportUnavailable,
  { readonly brand: unique symbol }
>()("Identity.TransportUnavailable", {}) {}

export class IdentityRefused extends Schema.TaggedError<
  IdentityRefused,
  { readonly brand: unique symbol }
>()("Identity.Refused", {}) {}

export class IdentityTransportError extends Schema.TaggedError<
  IdentityTransportError,
  { readonly brand: unique symbol }
>()("Identity.TransportError", {}) {}

export class IdentityHttpError extends Schema.TaggedError<
  IdentityHttpError,
  { readonly brand: unique symbol }
>()("Identity.HttpError", { status: Schema.Int }) {}

export class IdentityProtocolError extends Schema.TaggedError<
  IdentityProtocolError,
  { readonly brand: unique symbol }
>()("Identity.ProtocolError", {
  reason: Schema.Literals(["sdk_response", "reader_payload", "too_large"]),
}) {}

export type IdentityError =
  | IdentityTransportUnavailable
  | IdentityRefused
  | IdentityTransportError
  | IdentityHttpError
  | IdentityProtocolError;

export class PrivateIdentityTransport extends Context.Service<
  PrivateIdentityTransport,
  {
    readonly capabilities: {
      readonly manualRedirects: boolean;
      readonly omitAmbientCookies: boolean;
      readonly disableCache: boolean;
      readonly abortable: boolean;
      readonly responseBody:
        | { readonly _tag: "Streaming" }
        | { readonly _tag: "NativeBounded"; readonly maxBytes: number }
        | { readonly _tag: "Unsupported" };
    };
    readonly fetch: (
      server: DiscoveredServer,
      url: RequestInfo | URL,
      init: RequestInit & {
        readonly signal: AbortSignal;
        readonly maxResponseBytes: number;
      },
    ) => Promise<Response>;
  }
>()("@lyrid/ios/PrivateIdentityTransport") {}

export class ReaderIdentity extends Context.Service<
  ReaderIdentity,
  {
    readonly resolveReader: (
      server: DiscoveredServer,
      convexJwt: Redacted.Redacted<string>,
    ) => Effect.Effect<Option.Option<AdmittedReader>, IdentityError>;
  }
>()("@lyrid/ios/ReaderIdentity") {}

const currentReader = makeFunctionReference<"query", {}, unknown>(
  "auth:currentReader",
);
const readerKey = makeFunctionReference<"query", {}, unknown>(
  "readerBootstrap:readerKey",
);

export const ReaderIdentityLayer = Layer.effect(
  ReaderIdentity,
  Effect.gen(function* () {
    const transport = yield* PrivateIdentityTransport;
    return ReaderIdentity.of({
      resolveReader: Effect.fn("ReaderIdentity.resolveReader")(
        function* (server, convexJwt) {
          const capabilities = transport.capabilities;
          if (
            !capabilities.manualRedirects ||
            !capabilities.omitAmbientCookies ||
            !capabilities.disableCache ||
            !capabilities.abortable ||
            !Match.value(capabilities.responseBody).pipe(
              Match.tagsExhaustive({
                Streaming: () => typeof TextDecoder === "function",
                NativeBounded: ({ maxBytes }) =>
                  maxBytes > 0 && maxBytes <= MAX_IDENTITY_RESPONSE_BYTES,
                Unsupported: () => false,
              }),
            )
          ) {
            return yield* new IdentityTransportUnavailable();
          }

          return yield* Effect.acquireUseRelease(
            Effect.sync(() => {
              const controller = new AbortController();
              const client = new ConvexHttpClient(server.convexUrl, {
                skipConvexDeploymentUrlCheck: true,
                logger: false,
                auth: Redacted.value(convexJwt),
                fetch: async (url, init) => {
                  controller.signal.throwIfAborted();
                  let response: Response;
                  try {
                    response = await transport.fetch(server, url, {
                      ...init,
                      signal: controller.signal,
                      maxResponseBytes: MAX_IDENTITY_RESPONSE_BYTES,
                      redirect: "manual",
                      credentials: "omit",
                      cache: "no-store",
                    });
                  } catch (error) {
                    if (error instanceof IdentityProtocolError) throw error;
                    throw new IdentityTransportError();
                  }
                  if (response.status === 401) {
                    throw new IdentityRefused();
                  }
                  if (!response.ok && response.status !== 560) {
                    throw new IdentityHttpError({ status: response.status });
                  }
                  if (
                    Number(response.headers.get("content-length")) >
                    MAX_IDENTITY_RESPONSE_BYTES
                  ) {
                    controller.abort();
                    throw new IdentityProtocolError({ reason: "too_large" });
                  }
                  let body = "";
                  if (capabilities.responseBody._tag === "NativeBounded") {
                    try {
                      body = await response.text();
                    } catch {
                      throw new IdentityTransportError();
                    }
                  } else {
                    if (typeof response.body?.getReader !== "function") {
                      throw new IdentityTransportUnavailable();
                    }
                    const reader = response.body.getReader();
                    const decoder = new TextDecoder();
                    let bytes = 0;
                    try {
                      while (true) {
                        const chunk = await reader.read().catch(() => {
                          throw new IdentityTransportError();
                        });
                        if (chunk.done) break;
                        bytes += chunk.value.byteLength;
                        if (bytes > MAX_IDENTITY_RESPONSE_BYTES) {
                          controller.abort();
                          try {
                            await reader.cancel();
                          } catch {}
                          throw new IdentityProtocolError({
                            reason: "too_large",
                          });
                        }
                        body += decoder.decode(chunk.value, { stream: true });
                      }
                      body += decoder.decode();
                    } finally {
                      reader.releaseLock();
                    }
                  }
                  return new Response(body, {
                    status: response.status,
                    headers: response.headers,
                  });
                },
              });
              return { controller, client };
            }),
            ({ client }) =>
              Effect.gen(function* () {
                const query = Effect.fn("ReaderIdentity.query")(
                  (reference: typeof currentReader) =>
                    Effect.tryPromise({
                      try: () => client.query(reference, {}),
                      catch: (error): IdentityError => {
                        if (
                          error instanceof IdentityTransportError ||
                          error instanceof IdentityTransportUnavailable ||
                          error instanceof IdentityProtocolError ||
                          error instanceof IdentityRefused ||
                          error instanceof IdentityHttpError
                        ) {
                          return error;
                        }
                        if (
                          error instanceof ConvexError &&
                          error.data === "Sign in to your private reader."
                        ) {
                          return new IdentityRefused();
                        }
                        return new IdentityProtocolError({
                          reason: "sdk_response",
                        });
                      },
                    }),
                );
                const reader = yield* query(currentReader).pipe(
                  Effect.flatMap(Schema.decodeUnknownEffect(CurrentReader)),
                );
                if (reader === null) return Option.none<AdmittedReader>();
                const readerId = yield* query(readerKey).pipe(
                  Effect.flatMap(Schema.decodeUnknownEffect(ReaderId)),
                );
                return Option.some({ readerId, isOwner: reader.isOwner });
              }).pipe(
                Effect.catchTag("SchemaError", () =>
                  Effect.fail(
                    new IdentityProtocolError({ reason: "reader_payload" }),
                  ),
                ),
              ),
            ({ controller, client }) =>
              Effect.sync(() => {
                controller.abort();
                client.clearAuth();
              }),
          );
        },
      ),
    });
  }),
);
