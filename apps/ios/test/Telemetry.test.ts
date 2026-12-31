import { expect, it } from "@effect/vitest";
import { Duration, Effect, Layer, Metric, Schema } from "effect";
import { HttpClient, HttpClientResponse } from "effect/http";
import { OtlpExporter } from "effect/observability";
import { localTelemetry } from "../src/telemetry/Telemetry";

class ProviderFailure extends Schema.TaggedError<
  ProviderFailure,
  { readonly brand: unique symbol }
>()("ProviderFailure", { cause: Schema.Defect() }) {}

function captureOtlp<A, E>(effect: Effect.Effect<A, E>) {
  return Effect.gen(function* () {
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
    yield* effect.pipe(
      Effect.andThen(Effect.flatMap(OtlpExporter.Flusher, (f) => f.flush)),
      Effect.provide(
        localTelemetry.pipe(
          Layer.provide(Layer.succeed(HttpClient.HttpClient, client)),
        ),
      ),
      Effect.provideService(Metric.MetricRegistry, new Map()),
    );
    return deliveries;
  });
}

it.live(
  "exports correlated signals without private input or nested causes",
  () =>
    Effect.gen(function* () {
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
      const deliveries = yield* captureOtlp(
        send().pipe(
          Effect.annotateSpans({ "reading.text": secret }),
          Effect.exit,
        ),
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

it.live(
  "exports allowlisted auth spans, logs, attributes, and metrics while dropping unsafe values",
  () =>
    Effect.gen(function* () {
      const secret = "synthetic-auth-token-secret";
      const run = Effect.fn("AuthSession.signIn")(function* () {
        yield* Effect.annotateCurrentSpan("operation", "signIn");
        yield* Effect.annotateCurrentSpan("outcome", "success");
        yield* Effect.annotateCurrentSpan("user.email", secret);
        yield* Metric.update(
          Metric.withAttributes(Metric.counter("lyrid.auth.operations"), {
            operation: "signIn",
            outcome: "success",
          }),
          1,
        );
        yield* Metric.update(Metric.counter("lyrid.auth.token_renewals"), 1);
        yield* Metric.update(
          Metric.timer("lyrid.auth.duration"),
          Duration.millis(7),
        );
        yield* Effect.logInfo("auth.operation.completed").pipe(
          Effect.annotateLogs({
            operation: "signIn",
            outcome: "success",
            token: secret,
          }),
        );
      });
      const deliveries = yield* captureOtlp(run());
      const byPath = (suffix: string) =>
        deliveries
          .filter((entry) => entry.url.endsWith(suffix))
          .map((entry) => entry.body)
          .join("\n");
      const traces = byPath("/v1/traces");
      const logs = byPath("/v1/logs");
      const metrics = byPath("/v1/metrics");
      expect(traces).toContain('"name":"AuthSession.signIn"');
      expect(traces).toContain('"key":"operation"');
      expect(traces).toContain('"stringValue":"signIn"');
      expect(logs).toContain('"stringValue":"auth.operation.completed"');
      expect(logs).toContain('"key":"operation"');
      expect(metrics).toContain('"name":"lyrid.auth.operations"');
      expect(metrics).toContain('"name":"lyrid.auth.token_renewals"');
      expect(metrics).toContain('"name":"lyrid.auth.duration"');
      expect(metrics).toContain('"unit":"ms"');
      const all = [traces, logs, metrics].join("\n");
      expect(all).not.toContain(secret);
      expect(all).not.toContain("user.email");
      expect(all).not.toContain('"key":"token"');
    }).pipe(Effect.scoped),
);
