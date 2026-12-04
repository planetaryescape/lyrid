import {
  Context,
  Effect,
  Layer,
  type Redacted,
  Schema,
  type Scope,
  Stream,
} from "effect";
import { HttpClient, HttpClientRequest } from "effect/http";
import { receiptSchema, safeReadUrl, strict } from "./contract";
import type { Delivery, Pending } from "./outbox";

const DELIVERY_TIMEOUT = 20_000;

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
      config: {
        readonly origin: string;
        readonly token: Redacted.Redacted<string>;
      },
      now: number,
    ) => Effect.Effect<Delivery>;
  }
>()("@marginalia/capture/Delivery") {
  static readonly layer = Layer.effect(
    CaptureDelivery,
    Effect.gen(function* () {
      const client = (yield* HttpClient.HttpClient).pipe(HttpClient.withScope);

      const send = Effect.fn("CaptureDelivery.send")(function* (
        item: Pending,
        config: {
          readonly origin: string;
          readonly token: Redacted.Redacted<string>;
        },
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
            const retry = response.headers["retry-after"] ?? "";
            const seconds = /^\d+$/.test(retry)
              ? Number(retry) * 1000
              : Number.NaN;
            const date = Date.parse(retry);
            let deadline = nextAt;
            if (Number.isSafeInteger(seconds) && seconds >= 0) {
              if (!Number.isSafeInteger(now + seconds))
                return yield* new InvalidReceipt();
              deadline = Math.max(nextAt, now + seconds);
            } else if (Number.isFinite(date)) {
              deadline = Math.max(nextAt, date);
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
      return CaptureDelivery.of({ send });
    }),
  );
}
