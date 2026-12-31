import { expect, it } from "@effect/vitest";
import { Duration, Effect, Layer, Metric, Schema } from "effect";
import { HttpClient, HttpClientResponse } from "effect/http";
import { OtlpExporter } from "effect/observability";
import { localTelemetry } from "../src/telemetry/Telemetry";

class ProviderFailure extends Schema.TaggedError<
  ProviderFailure,
  { readonly brand: unique symbol }
>()("ProviderFailure", { cause: Schema.Defect() }) {}

it.live(
  "exports correlated signals without private input or nested causes",
  () =>
    Effect.gen(function* () {
      const deliveries: Array<{ url: string; body: string }> = [];
      const client = HttpClient.make((request) =>
        Effect.sync(() => {
          if (request.body._tag !== "Uint8Array") {
            throw new Error("Expected a serialized OTLP request");
          }
          deliveries.push({
            url: request.url,
            body: new TextDecoder().decode(request.body.body),
          });
          return HttpClientResponse.fromWeb(request, new Response("{}"));
        }),
      );
      const secret = "synthetic-private-reading-secret";
      const send = Effect.fn("App.checkRuntime")(function* () {
        yield* Metric.update(Metric.counter("lyrid.runtime.checks"), 1);
        yield* Metric.update(
          Metric.timer("lyrid.runtime.duration"),
          Duration.millis(4),
        );
        yield* Effect.logInfo("runtime.checked");
        yield* Effect.logError({ secret }).pipe(
          Effect.annotateLogs({ "exception.message": secret }),
        );
        return yield* new ProviderFailure({
          cause: new Error(secret, { cause: new Error(secret) }),
        });
      });
      yield* Effect.gen(function* () {
        yield* send().pipe(
          Effect.annotateSpans({ "reading.text": secret }),
          Effect.exit,
        );
        const flusher = yield* OtlpExporter.Flusher;
        yield* flusher.flush;
      }).pipe(
        Effect.provide(
          localTelemetry.pipe(
            Layer.provide(Layer.succeed(HttpClient.HttpClient, client)),
          ),
        ),
        Effect.provideService(Metric.MetricRegistry, new Map()),
      );
      expect(deliveries.some((entry) => entry.url.endsWith("/v1/traces"))).toBe(
        true,
      );
      expect(deliveries.some((entry) => entry.url.endsWith("/v1/logs"))).toBe(
        true,
      );
      expect(
        deliveries.some((entry) => entry.url.endsWith("/v1/metrics")),
      ).toBe(true);
      const payload = deliveries.map((entry) => entry.body).join("\n");
      expect(payload).toContain("App.checkRuntime");
      expect(payload).toContain("runtime.checked");
      expect(payload).toContain("lyrid.runtime.checks");
      expect(payload).toContain("lyrid.runtime.duration");
      expect(payload).toContain("traceId");
      expect(payload).not.toContain(secret);
      expect(payload).not.toContain("reading.text");
      expect(payload).not.toContain("exception.message");
    }).pipe(Effect.scoped),
);
