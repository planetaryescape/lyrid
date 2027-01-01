import { Effect, Layer, Option, Schema } from "effect";
import {
  type OtlpLogger,
  type OtlpMetrics,
  type OtlpResource,
  OtlpSerialization,
  type OtlpTracer,
} from "effect/observability";

const SpanName = Schema.Literals([
  "App.start",
  "App.checkRuntime",
  "App.checkServer",
  "App.selectServer",
  "App.signIn",
  "App.cancelTwoFactor",
  "App.lifecycle",
  "App.selectGuestStory",
  "App.openGuestLink",
  "GuestReadingHost.select",
  "Telemetry.flush",
  "AuthSession.restore",
  "AuthSession.unlockOffline",
  "DeviceOwnerAuthentication.evaluatePolicy",
  "AuthSession.signIn",
  "AuthSession.cancelTwoFactor",
  "AuthSession.acquireToken",
  "AuthSession.invalidateToken",
  "AuthSession.signOut",
  "AuthSession.switchServer",
  "AuthSession.establishSession",
  "AuthSession.renewToken",
  "AuthTransport.signInEmail",
  "AuthTransport.verifyTwoFactor",
  "AuthTransport.redeemIosHandoff",
  "AuthTransport.getSession",
  "AuthTransport.getConvexToken",
  "AuthTransport.resolveReader",
  "AuthTransport.signOut",
  "NativeAuthTransport.make",
  "NativeAuthTransport.send",
  "NativeAuthTransport.clearCredentials",
  "OfflineReaderStore.read",
  "OfflineReaderStore.write",
  "OfflineReaderStore.clear",
  "ServerDiscovery.discover",
  "ServerDiscovery.checkBrowserPasskeyHandoff",
  "ReaderIdentity.resolveReader",
  "ReaderIdentity.query",
  "Library.loadGuest",
  "Library.openGuestStory",
  "Library.openGuestDocument",
  "LibraryPersistence.read",
  "LibraryPersistence.commit",
  "Library.openMarginNote",
  "Library.saveNote",
  "ReadingLibrary.load",
  "ReadingLibrary.list",
  "ReadingLibrary.reload",
  "ReadingLibrary.open",
  "ReadingLibrary.saveNote",
  "ReadingLibrary.activate",
  "ReadingLibrary.listAccount",
  "ReadingLibrary.openAccount",
  "ReadingLibrary.saveAccountNote",
  "ReadingLibrary.unsentChanges",
]);
const EventName = Schema.Literals([
  "app.started",
  "app.lifecycle",
  "runtime.checked",
  "auth.operation.completed",
  "discovery.completed",
  "discovery.handoff.checked",
]);
const Attribute = Schema.Union([
  Schema.Struct({
    key: Schema.Literals(["outcome", "app.state", "time_unit"]),
    value: Schema.Struct({
      stringValue: Schema.Literals([
        "success",
        "refused",
        "cancelled",
        "failure",
        "defect",
        "active",
        "inactive",
        "background",
        "unknown",
        "milliseconds",
      ]),
    }),
  }),
  Schema.Struct({
    key: Schema.Literal("operation"),
    value: Schema.Struct({
      stringValue: Schema.Literals([
        "restore",
        "signIn",
        "cancelTwoFactor",
        "acquireToken",
        "signOut",
        "switchServer",
        "unlockOffline",
      ]),
    }),
  }),
]);
const MetricName = Schema.Literals([
  "lyrid.app.launches",
  "lyrid.runtime.checks",
  "lyrid.runtime.duration",
  "lyrid.auth.operations",
  "lyrid.auth.token_renewals",
  "lyrid.auth.duration",
  "lyrid.discovery.requests",
  "lyrid.discovery.attempts",
  "lyrid.discovery.duration",
]);
const parseAttribute = Schema.decodeUnknownOption(Attribute);
const attributes = (values: ReadonlyArray<OtlpResource.KeyValue>) =>
  values.flatMap((value) => Option.toArray(parseAttribute(value)));

const resource: OtlpResource.Resource = {
  droppedAttributesCount: 0,
  attributes: [
    { key: "service.name", value: { stringValue: "lyrid-ios-effect" } },
    { key: "service.version", value: { stringValue: "0.1.0" } },
    {
      key: "deployment.environment.name",
      value: { stringValue: "development" },
    },
  ],
};
const scope = { name: "@lyrid/ios", version: "0.1.0" };

const trace = (span: OtlpTracer.OtlpSpan): OtlpTracer.OtlpSpan => ({
  traceId: span.traceId,
  spanId: span.spanId,
  parentSpanId: span.parentSpanId,
  name: Schema.is(SpanName)(span.name) ? span.name : "Effect.operation",
  kind: span.kind,
  startTimeUnixNano: span.startTimeUnixNano,
  endTimeUnixNano: span.endTimeUnixNano,
  attributes: attributes(span.attributes),
  droppedAttributesCount: span.droppedAttributesCount,
  events: [],
  droppedEventsCount: span.droppedEventsCount + span.events.length,
  status: { code: span.status.code },
  links: span.links.map((link) => ({
    traceId: link.traceId,
    spanId: link.spanId,
    attributes: [],
    droppedAttributesCount:
      link.droppedAttributesCount + link.attributes.length,
  })),
  droppedLinksCount: span.droppedLinksCount,
});

const log = (record: OtlpLogger.LogRecord): OtlpLogger.LogRecord => {
  const result: OtlpLogger.LogRecord = {
    timeUnixNano: record.timeUnixNano,
    observedTimeUnixNano: record.observedTimeUnixNano,
    body: {
      stringValue: Schema.is(EventName)(record.body?.stringValue)
        ? record.body.stringValue
        : "diagnostic.redacted",
    },
    attributes: attributes(record.attributes),
    droppedAttributesCount: record.droppedAttributesCount,
  };
  if (record.severityNumber !== undefined)
    result.severityNumber = record.severityNumber;
  if (record.traceId !== undefined) result.traceId = record.traceId;
  if (record.spanId !== undefined) result.spanId = record.spanId;
  return result;
};

type NumberPoint = NonNullable<
  OtlpMetrics.OtlpMetric["sum"]
>["dataPoints"][number];
type Histogram = NonNullable<OtlpMetrics.OtlpMetric["histogram"]>;
type HistogramPoint = Histogram["dataPoints"][number];

const numberPoint = (point: NumberPoint): NumberPoint => {
  const result: NumberPoint = { attributes: attributes(point.attributes) };
  if (point.startTimeUnixNano !== undefined)
    result.startTimeUnixNano = point.startTimeUnixNano;
  if (point.timeUnixNano !== undefined)
    result.timeUnixNano = point.timeUnixNano;
  if (point.asDouble !== undefined) result.asDouble = point.asDouble;
  if (point.asInt !== undefined) result.asInt = point.asInt;
  return result;
};

const histogramPoint = (point: HistogramPoint): HistogramPoint => {
  const result: HistogramPoint = {
    attributes: attributes(point.attributes ?? []),
  };
  if (point.startTimeUnixNano !== undefined)
    result.startTimeUnixNano = point.startTimeUnixNano;
  if (point.timeUnixNano !== undefined)
    result.timeUnixNano = point.timeUnixNano;
  if (point.count !== undefined) result.count = point.count;
  if (point.sum !== undefined) result.sum = point.sum;
  if (point.min !== undefined) result.min = point.min;
  if (point.max !== undefined) result.max = point.max;
  if (point.bucketCounts !== undefined)
    result.bucketCounts = point.bucketCounts;
  if (point.explicitBounds !== undefined)
    result.explicitBounds = point.explicitBounds;
  return result;
};

const metric = (value: OtlpMetrics.OtlpMetric): OtlpMetrics.OtlpMetric => {
  const result: OtlpMetrics.OtlpMetric = {
    name: value.name,
    unit:
      value.name === "lyrid.runtime.duration" ||
      value.name === "lyrid.auth.duration" ||
      value.name === "lyrid.discovery.duration"
        ? "ms"
        : "",
  };
  if (value.sum !== undefined) {
    result.sum = {
      aggregationTemporality: value.sum.aggregationTemporality,
      isMonotonic: value.sum.isMonotonic,
      dataPoints: value.sum.dataPoints.map(numberPoint),
    };
  }
  if (value.histogram !== undefined) {
    const histogram: Histogram = {
      dataPoints: value.histogram.dataPoints.map(histogramPoint),
    };
    if (value.histogram.aggregationTemporality !== undefined) {
      histogram.aggregationTemporality = value.histogram.aggregationTemporality;
    }
    result.histogram = histogram;
  }
  return result;
};

export const privacySerialization = Layer.effect(
  OtlpSerialization.OtlpSerialization,
  Effect.gen(function* () {
    const serialization = yield* OtlpSerialization.OtlpSerialization;
    return OtlpSerialization.OtlpSerialization.of({
      traces: (data) =>
        serialization.traces({
          resourceSpans: data.resourceSpans.map((entry) => ({
            resource,
            scopeSpans: entry.scopeSpans.map((entry) => ({
              scope,
              spans: entry.spans.map(trace),
            })),
          })),
        }),
      logs: (data) =>
        serialization.logs({
          resourceLogs: data.resourceLogs.map((entry) => ({
            resource,
            scopeLogs: entry.scopeLogs.map((entry) => ({
              scope,
              logRecords: (entry.logRecords ?? []).map(log),
            })),
          })),
        }),
      metrics: (data) =>
        serialization.metrics({
          resourceMetrics: data.resourceMetrics.map((entry) => ({
            resource,
            scopeMetrics: entry.scopeMetrics.map((entry) => ({
              scope,
              metrics: entry.metrics
                .filter((value) => Schema.is(MetricName)(value.name))
                .map(metric),
            })),
          })),
        }),
      partialSuccess: serialization.partialSuccess,
    });
  }),
).pipe(Layer.provide(OtlpSerialization.layerJson));
