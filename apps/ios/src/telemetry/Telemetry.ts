import { NativeApp, NativeHttpClient } from "@effect/ui-native";
import { AppState } from "@effect/ui-native/kit";
import { Effect, Layer, Schema, Stream } from "effect";
import {
  OtlpExporter,
  OtlpLogger,
  OtlpMetrics,
  OtlpTracer,
} from "effect/observability";
import { privacySerialization } from "./PrivacySerialization";

const options = {
  resource: {
    serviceName: "lyrid-ios-effect",
    serviceVersion: "0.1.0",
    attributes: { "deployment.environment.name": "development" },
  },
  exportInterval: "2 seconds",
  shutdownTimeout: "500 millis",
  maxBatchSize: 64,
  maxQueueSize: 256,
  concurrency: 1,
} as const;

export const localTelemetry = Layer.mergeAll(
  OtlpTracer.layer({
    ...options,
    url: "http://127.0.0.1:14318/v1/traces",
    sampler: { ratio: 1, parentBased: true },
  }),
  OtlpLogger.layer({
    ...options,
    url: "http://127.0.0.1:14320/v1/logs",
    mergeWithExisting: false,
    excludeLogSpans: true,
  }),
  OtlpMetrics.layer({
    ...options,
    url: "http://127.0.0.1:9090/api/v1/otlp/v1/metrics",
  }),
).pipe(Layer.provide(privacySerialization));

const lifecycle = Layer.effectDiscard(
  Effect.gen(function* () {
    const flusher = yield* OtlpExporter.Flusher;
    yield* AppState.changes.pipe(
      Stream.runForEach((state) => {
        if (state === "active") return Effect.void;
        return flusher.flush.pipe(
          Effect.timeoutOption("500 millis"),
          Effect.asVoid,
        );
      }),
      Effect.forkScoped,
    );
  }),
);

const Settings = Schema.Struct({ telemetry: Schema.Boolean });

export const telemetryLayer = Layer.unwrap(
  Effect.gen(function* () {
    const surface = yield* NativeApp.Surface;
    const settings = yield* Schema.decodeUnknownEffect(Settings)(surface.props);
    if (!settings.telemetry) return OtlpExporter.layerFlusher;
    return lifecycle.pipe(
      Layer.provideMerge(localTelemetry),
      Layer.provide(NativeHttpClient.layer),
    );
  }).pipe(Effect.orDie),
);
