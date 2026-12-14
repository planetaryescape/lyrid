import {
  Clock,
  Context,
  Effect,
  Layer,
  type Redacted,
  Schema,
  type Scope,
  Stream,
} from "effect";
import { HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http";
import {
  receiptSchema,
  type SavedPage,
  safeReadUrl,
  savedLookupSchema,
  strict,
} from "./contract";
import type { Delivery, Pending } from "./outbox";

const DELIVERY_TIMEOUT = 20_000;
const READER_TIMEOUT = 10_000;

export type Lookup =
  | { readonly kind: "found"; readonly page: SavedPage }
  | { readonly kind: "none" }
  | { readonly kind: "auth" }
  | { readonly kind: "failed" };

export type Undone = "deleted" | "has_notes" | "missing" | "auth" | "failed";

export interface ReaderConfig {
  readonly origin: string;
  readonly token: Redacted.Redacted<string>;
}

class NetworkUnavailable extends Schema.TaggedError<NetworkUnavailable>()(
  "Capture.NetworkUnavailable",
  {},
) {}

class InvalidReceipt extends Schema.TaggedError<InvalidReceipt>()(
  "Capture.InvalidReceipt",
  {},
) {}

export class CaptureDelivery extends Context.Service<
  CaptureDelivery,
  {
    readonly send: (
      item: Pending,
      config: ReaderConfig,
      now: number,
    ) => Effect.Effect<Delivery>;
    readonly lookup: (
      config: ReaderConfig,
      url: string,
    ) => Effect.Effect<Lookup>;
    readonly undo: (
      config: ReaderConfig,
      articleId: string,
    ) => Effect.Effect<Undone>;
  }
>()("@marginalia/capture/Delivery") {
  static readonly layer = Layer.effect(
    CaptureDelivery,
    Effect.gen(function* () {
      const client = (yield* HttpClient.HttpClient).pipe(HttpClient.withScope);

      const lookup = Effect.fn("CaptureDelivery.lookup")(function* (
        config: ReaderConfig,
        url: string,
      ): Effect.fn.Return<Lookup> {
        const exchange = Effect.gen(function* (): Effect.fn.Return<
          Lookup,
          NetworkUnavailable | InvalidReceipt,
          Scope.Scope
        > {
          const request = HttpClientRequest.get(
            `${config.origin}/api/v1/saved?url=${encodeURIComponent(url)}`,
          ).pipe(HttpClientRequest.bearerToken(config.token));
          const response = yield* client
            .execute(request)
            .pipe(Effect.mapError(() => new NetworkUnavailable()));
          if (response.status === 401 || response.status === 403)
            return { kind: "auth" };
          if (response.status !== 200) return { kind: "failed" };
          const body = yield* HttpClientResponse.schemaBodyJson(
            savedLookupSchema,
            strict,
          )(response).pipe(Effect.mapError(() => new InvalidReceipt()));
          return body.saved ? { kind: "found", page: body } : { kind: "none" };
        });
        return yield* exchange.pipe(
          Effect.scoped,
          Effect.timeout(READER_TIMEOUT),
          Effect.catchTags({
            "Capture.InvalidReceipt": () =>
              Effect.succeed<Lookup>({ kind: "failed" }),
            "Capture.NetworkUnavailable": () =>
              Effect.succeed<Lookup>({ kind: "failed" }),
            TimeoutError: () => Effect.succeed<Lookup>({ kind: "failed" }),
          }),
        );
      });

      const undo = Effect.fn("CaptureDelivery.undo")(function* (
        config: ReaderConfig,
        articleId: string,
      ): Effect.fn.Return<Undone> {
        const exchange = Effect.gen(function* (): Effect.fn.Return<
          Undone,
          NetworkUnavailable,
          Scope.Scope
        > {
          const request = HttpClientRequest.make("DELETE")(
            `${config.origin}/api/v1/articles/${encodeURIComponent(articleId)}`,
          ).pipe(HttpClientRequest.bearerToken(config.token));
          const response = yield* client
            .execute(request)
            .pipe(Effect.mapError(() => new NetworkUnavailable()));
          if (response.status === 401 || response.status === 403) return "auth";
          if (response.status === 200) return "deleted";
          if (response.status === 409) return "has_notes";
          if (response.status === 404) return "missing";
          return "failed";
        });
        return yield* exchange.pipe(
          Effect.scoped,
          Effect.timeout(READER_TIMEOUT),
          Effect.catchTags({
            "Capture.NetworkUnavailable": () =>
              Effect.succeed<Undone>("failed"),
            TimeoutError: () => Effect.succeed<Undone>("failed"),
          }),
        );
      });

      const send = Effect.fn("CaptureDelivery.send")(function* (
        item: Pending,
        config: ReaderConfig,
        now: number,
      ): Effect.fn.Return<Delivery> {
        const nextAt =
          now + Math.min(3_600_000, 60_000 * 2 ** (item.attempts - 1));
        const request = HttpClientRequest.post(
          `${config.origin}/api/v1/articles`,
        ).pipe(
          HttpClientRequest.bearerToken(config.token),
          HttpClientRequest.bodyText(
            JSON.stringify(item.article),
            "application/json",
          ),
        );
        const exchange = Effect.gen(function* (): Effect.fn.Return<
          Delivery,
          NetworkUnavailable | InvalidReceipt,
          Scope.Scope
        > {
          const response = yield* client
            .execute(request)
            .pipe(Effect.mapError(() => new NetworkUnavailable()));
          if (response.status === 401 || response.status === 403)
            return { kind: "blocked", problem: "auth" };
          if (response.status === 429) {
            const received = yield* Clock.currentTimeMillis;
            const retry = response.headers["retry-after"] ?? "";
            const seconds = /^\d+$/.test(retry)
              ? Number(retry) * 1000
              : Number.NaN;
            const date = Date.parse(retry);
            let deadline = received + (nextAt - now);
            if (Number.isSafeInteger(seconds) && seconds >= 0) {
              if (!Number.isSafeInteger(received + seconds))
                return yield* new InvalidReceipt();
              deadline = Math.max(deadline, received + seconds);
            } else if (Number.isFinite(date)) {
              deadline = Math.max(deadline, date);
            }
            return { kind: "retry", problem: "rate", nextAt: deadline };
          }
          if (response.status === 408 || response.status >= 500)
            return { kind: "retry", problem: "network", nextAt };
          if (response.status !== 200 && response.status !== 201)
            return { kind: "blocked", problem: "rejected" };

          const bytes = new Uint8Array(8192);
          let size = 0;
          yield* response.stream.pipe(
            Stream.mapError((error) =>
              error.reason._tag === "EmptyBodyError"
                ? new InvalidReceipt()
                : new NetworkUnavailable(),
            ),
            Stream.runForEach((chunk) => {
              if (size + chunk.byteLength > bytes.byteLength)
                return Effect.fail(new InvalidReceipt());
              bytes.set(chunk, size);
              size += chunk.byteLength;
              return Effect.void;
            }),
          );
          const receipt = yield* Schema.decodeUnknownEffect(
            Schema.fromJsonString(receiptSchema),
          )(new TextDecoder().decode(bytes.subarray(0, size)), strict).pipe(
            Effect.mapError(() => new InvalidReceipt()),
          );
          if (!safeReadUrl(receipt, config.origin))
            return yield* new InvalidReceipt();
          return { kind: "saved", receipt };
        });
        return yield* exchange.pipe(
          Effect.scoped,
          Effect.timeout(DELIVERY_TIMEOUT),
          Effect.catchTags({
            "Capture.InvalidReceipt": () =>
              Effect.succeed<Delivery>({
                kind: "blocked",
                problem: "response",
              }),
            "Capture.NetworkUnavailable": () =>
              Effect.succeed<Delivery>({
                kind: "retry",
                problem: "network",
                nextAt,
              }),
            TimeoutError: () =>
              Effect.succeed<Delivery>({
                kind: "retry",
                problem: "network",
                nextAt,
              }),
          }),
        );
      });
      return CaptureDelivery.of({
        send,
        lookup,
        undo,
      });
    }),
  );
}
