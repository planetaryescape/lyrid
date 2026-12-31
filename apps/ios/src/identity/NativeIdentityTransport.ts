import { Native } from "@effect/ui-native";
import { Effect, Layer, Match, Option, Schema } from "effect";
import {
  IdentityProtocolError,
  IdentityTransportError,
  IdentityTransportUnavailable,
  MAX_IDENTITY_RESPONSE_BYTES,
  PrivateIdentityTransport,
} from "./ReaderIdentity";

export const NATIVE_IDENTITY_MODULE_NAME = "LyridIdentityTransport";

interface NativeIdentityModule {
  readonly startRequest: (
    requestId: string,
    convexOrigin: string,
    authorization: string,
    clientVersion: string,
    body: string,
    maxBytes: number,
  ) => Promise<unknown>;
  readonly cancelRequest: (requestId: string) => void;
}

function isNativeIdentityModule(value: unknown): value is NativeIdentityModule {
  return (
    typeof value === "object" &&
    value !== null &&
    "startRequest" in value &&
    typeof value.startRequest === "function" &&
    "cancelRequest" in value &&
    typeof value.cancelRequest === "function"
  );
}

const decodeReply = Schema.decodeUnknownOption(
  Schema.Union([
    Schema.Struct({
      kind: Schema.Literal("response"),
      status: Schema.Int.check(
        Schema.isGreaterThanOrEqualTo(200),
        Schema.isLessThanOrEqualTo(599),
      ),
      body: Schema.String,
    }),
    Schema.Struct({
      kind: Schema.Literal("error"),
      code: Schema.Literals([
        "invalid_request",
        "network",
        "cancelled",
        "response_too_large",
      ]),
    }),
  ]),
);

let nextRequestId = 0;

export const NativeIdentityTransportLive = Layer.effect(
  PrivateIdentityTransport,
  Effect.gen(function* () {
    const device = yield* Native.Device;
    const native: unknown =
      device.os === "ios"
        ? device.module(NATIVE_IDENTITY_MODULE_NAME)
        : undefined;
    if (!isNativeIdentityModule(native)) {
      return PrivateIdentityTransport.of({
        capabilities: {
          manualRedirects: false,
          omitAmbientCookies: false,
          disableCache: false,
          abortable: false,
          responseBody: { _tag: "Unsupported" },
        },
        fetch: async () => {
          throw new IdentityTransportUnavailable();
        },
      });
    }

    const pending = new Set<() => void>();
    let closed = false;
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        closed = true;
        for (const abort of pending) abort();
      }),
    );

    return PrivateIdentityTransport.of({
      capabilities: {
        manualRedirects: true,
        omitAmbientCookies: true,
        disableCache: true,
        abortable: true,
        responseBody: {
          _tag: "NativeBounded",
          maxBytes: MAX_IDENTITY_RESPONSE_BYTES,
        },
      },
      fetch: (server, input, init) => {
        const url = input instanceof Request ? input.url : String(input);
        if (
          closed ||
          url !== `${server.convexUrl}/api/query` ||
          init.method !== "POST" ||
          typeof init.body !== "string" ||
          init.maxResponseBytes !== MAX_IDENTITY_RESPONSE_BYTES ||
          init.redirect !== "manual" ||
          init.credentials !== "omit" ||
          init.cache !== "no-store"
        ) {
          return Promise.reject(new IdentityTransportError());
        }
        const headers = new Headers(init.headers);
        const authorization = headers.get("authorization");
        if (authorization === null) {
          return Promise.reject(new IdentityTransportError());
        }
        const body = init.body;
        return new Promise<Response>((resolve, reject) => {
          const requestId = `identity-${++nextRequestId}`;
          let settled = false;
          const finish = (result: Response | Error) => {
            if (settled) return;
            settled = true;
            pending.delete(abort);
            init.signal.removeEventListener("abort", abort);
            if (result instanceof Error) reject(result);
            else resolve(result);
          };
          const abort = () => {
            finish(new IdentityTransportError());
            native.cancelRequest(requestId);
          };
          if (init.signal.aborted) {
            finish(new IdentityTransportError());
            return;
          }
          pending.add(abort);
          init.signal.addEventListener("abort", abort, { once: true });
          try {
            native
              .startRequest(
                requestId,
                server.convexUrl,
                authorization,
                headers.get("convex-client") ?? "",
                body,
                MAX_IDENTITY_RESPONSE_BYTES,
              )
              .then((raw) => {
                if (settled) return;
                const reply = decodeReply(raw);
                if (Option.isNone(reply)) {
                  finish(new IdentityTransportError());
                  return;
                }
                Match.value(reply.value).pipe(
                  Match.when({ kind: "response" }, ({ status, body }) => {
                    finish(
                      new Response(
                        [204, 205, 304].includes(status) ? null : body,
                        {
                          status,
                        },
                      ),
                    );
                  }),
                  Match.when({ kind: "error" }, ({ code }) => {
                    finish(
                      code === "response_too_large"
                        ? new IdentityProtocolError({ reason: "too_large" })
                        : new IdentityTransportError(),
                    );
                  }),
                  Match.exhaustive,
                );
              })
              .catch(abort);
          } catch {
            abort();
          }
        });
      },
    });
  }),
);
