import { Native } from "@effect/ui-native";
import { Share } from "@effect/ui-native/kit";
import { Effect, Schema } from "effect";
import { Command, UiSchema } from "effect/ui";
import { isFunction } from "../../isFunction";
import { text } from "../../ui/pieces";
import { theme } from "../../ui/theme";
import { type } from "../../ui/type";
import { cell, infoCell, pressCell, section } from "../settings/rows";
import {
  clearDiagnostics,
  exportDiagnosticsJSON,
  hitchMsPerSecond,
  Report,
  sessionHitchMsPerSecond,
  snapshotDiagnostics,
  startDiagnostics,
} from "./ReaderDiagnostics";

const isClipboard = (
  value: unknown,
): value is { setString: (text: string) => void } =>
  typeof value === "object" &&
  value !== null &&
  "setString" in value &&
  typeof value.setString === "function";

const Message = UiSchema.TaggedEnum({
  Loaded: { report: Report },
  Copied: { copied: Schema.Boolean },
  Cleared: { report: Report },
  Refresh: {},
  Copy: {},
  Share: {},
  Clear: {},
});

const LoadDiagnostics = Command.make("Diagnostics.load", {}, () =>
  startDiagnostics.pipe(
    Effect.map(() => Message.Loaded({ report: snapshotDiagnostics() })),
  ),
);

const RefreshReport = Command.make("Diagnostics.refresh", {}, () =>
  Effect.sync(() => Message.Loaded({ report: snapshotDiagnostics() })),
);

const ClearReport = Command.make("Diagnostics.clear", {}, () =>
  Effect.sync(() => {
    clearDiagnostics();
    return Message.Cleared({ report: snapshotDiagnostics() });
  }),
);

const CopyReport = Command.make("Diagnostics.copy", {}, () =>
  Native.Device.use((device) =>
    Effect.sync(() => {
      const found: unknown = device.module("Clipboard");
      if (!isClipboard(found)) return Message.Copied({ copied: false });
      found.setString(exportDiagnosticsJSON());
      return Message.Copied({ copied: true });
    }),
  ),
);

const formatFixed = (value: number, unit: string) =>
  `${value.toFixed(1)} ${unit}`;

const formatMB = (value: number) => formatFixed(value, "MB");
const formatMs = (value: number) => formatFixed(value, "ms");
const formatRate = (value: number) => formatFixed(value, "ms/s");

const shortDate = (iso: string) => {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
};

const clockTime = (iso: string) => {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleTimeString(undefined, {
    hour: "numeric",
    minute: "2-digit",
    second: "2-digit",
  });
};

export const DiagnosticsPanel = Native.component({
  name: "DiagnosticsPanel",
  props: Schema.Struct({}),
  model: Schema.Struct({
    report: Report,
    copied: Schema.Boolean,
  }),
  message: Message,
  restore: false,
}).make({
  init: ($) =>
    $.set({
      report: snapshotDiagnostics(),
      copied: false,
    }).run(LoadDiagnostics.make({})),
  update: {
    Loaded: ($, { report }) => $.evolve({ report }),
    Copied: ($, { copied }) => $.evolve({ copied }),
    Cleared: ($, { report }) => $.evolve({ report, copied: false }),
    Refresh: ($) => $.run(RefreshReport.make({})),
    Copy: ($) => $.run(CopyReport.make({})),
    Share: ($) =>
      $.run(
        Share.Share.make({ message: exportDiagnosticsJSON() }).pipe(
          Command.asNoop,
        ),
      ),
    Clear: ($) => $.run(ClearReport.make({})),
  },
  view: (h, model) => {
    const report = model.report;
    const metrics = report.metrics;
    const previous = report.previousRun;
    const metricKit = report.metricKit;
    return h.view.style({ gap: 36 }).children(
      section(h, { id: "report", header: "Report" }, [
        cell(h).children(
          text(
            h,
            "Stays on this device. Contains timings, counts and memory figures only, with no titles, links, notes or reading text.",
            type.footnote,
            theme.muted,
          ),
        ),
        pressCell(h, {
          id: "refresh-diagnostics",
          title: "Refresh",
          onPress: { _tag: "Refresh" },
        }),
        pressCell(h, {
          id: "copy-diagnostics",
          title: model.copied ? "Copied JSON report" : "Copy JSON report",
          symbol: "doc.on.doc",
          onPress: { _tag: "Copy" },
        }),
        pressCell(h, {
          id: "share-diagnostics",
          title: "Share JSON report",
          symbol: "square.and.arrow.up",
          onPress: { _tag: "Share" },
        }),
        pressCell(h, {
          id: "clear-diagnostics",
          title: "Clear diagnostics",
          danger: true,
          onPress: { _tag: "Clear" },
        }),
      ]),
      section(h, { id: "session-memory", header: "Session & Memory" }, [
        infoCell(h, "Resident memory", formatMB(report.currentMemoryMB)),
        infoCell(h, "Memory warnings", String(report.memoryWarningsThisLaunch)),
        infoCell(
          h,
          "WebContent kills",
          String(report.webContentKillsThisLaunch),
        ),
        previous !== null &&
          infoCell(
            h,
            "Previous run ended in reader",
            previous.endedWithReaderOpen ? "Yes" : "No",
          ),
        previous !== null &&
          previous.secondsInBackground !== null &&
          infoCell(
            h,
            "Previous time in background",
            `${previous.secondsInBackground} s`,
          ),
        previous !== null &&
          infoCell(
            h,
            "Previous memory warning",
            previous.hadMemoryWarning ? "Yes" : "No",
          ),
        previous !== null &&
          infoCell(h, "Previous last memory", formatMB(previous.lastMemoryMB)),
      ]),
      section(
        h,
        { id: "scroll-performance", header: "Reader Scroll Performance" },
        [
          infoCell(
            h,
            "Scroll hitch rate",
            formatRate(hitchMsPerSecond(metrics)),
          ),
          infoCell(h, "Worst scroll frame", formatMs(metrics.worstFrameMs)),
          infoCell(
            h,
            "Hitched / total frames",
            `${metrics.totalHitchedFrames} / ${metrics.totalScrollFrames}`,
          ),
          infoCell(
            h,
            "Reader.body evals (scrolling / total)",
            `${metrics.bodyEvaluationsDuringScroll} / ${metrics.bodyEvaluations}`,
          ),
          infoCell(
            h,
            "visibleCells updates",
            String(metrics.visibleCellsCallbacks),
          ),
          infoCell(h, "onScreen updates", String(metrics.onScreenCallbacks)),
          infoCell(
            h,
            "lineAtFocus updates",
            String(metrics.lineAtFocusCallbacks),
          ),
          infoCell(
            h,
            "top position updates",
            String(metrics.topPositionCallbacks),
          ),
          infoCell(
            h,
            "PassageText rebuilds / updates",
            `${metrics.passageRebuilds} / ${metrics.passageUpdates}`,
          ),
          infoCell(
            h,
            "UITextView reused / created (max ms)",
            `${metrics.passageReused} / ${metrics.passageCreated} (${formatMs(metrics.maxPassageCreateMs)})`,
          ),
          infoCell(
            h,
            "Max PassageText rebuild",
            formatMs(metrics.maxPassageRebuildMs),
          ),
          infoCell(
            h,
            "Slow sizeThatFits (>4 ms) / max",
            `${metrics.slowSizeThatFitsCalls} / ${formatMs(metrics.maxSizeThatFitsMs)}`,
          ),
          infoCell(h, "Drop-cap layouts", String(metrics.dropCapLayouts)),
          infoCell(
            h,
            "Main-thread SQLite commits / max",
            `${metrics.mainThreadStoreCommits} / ${formatMs(metrics.maxMainThreadCommitMs)}`,
          ),
          infoCell(
            h,
            "Slow SQLite commits (>16 ms)",
            String(metrics.slowMainThreadCommits),
          ),
        ],
      ),
      metrics.recentScrollSessions.length > 0 &&
        section(h, { id: "recent-scroll", header: "Recent Scroll Sessions" }, [
          ...metrics.recentScrollSessions
            .slice(0, 10)
            .map((session) =>
              cell(h).children(
                text(
                  h,
                  `${formatRate(sessionHitchMsPerSecond(session))} · worst ${formatMs(session.worstFrameMs)} · ${Math.trunc(session.durationMs)} ms`,
                  type.subheadline,
                  theme.ink,
                ),
                text(
                  h,
                  `body=${session.bodyEvaluations} geom=${session.geometryCallbacks} rebuilds=${session.passageRebuilds} ¶=${session.paragraphCount}`,
                  type.caption,
                  theme.muted,
                ),
              ),
            ),
        ]),
      section(
        h,
        { id: "metrickit", header: "Apple MetricKit (Daily Payloads)" },
        [
          metricKit.receivedAt === null
            ? cell(h).children(
                text(
                  h,
                  "Waiting for iOS to deliver the first MetricKit payload (typically once per 24 hours on a physical device).",
                  type.footnote,
                  theme.muted,
                ),
              )
            : cell(h).children(
                text(
                  h,
                  `Last payload ${shortDate(metricKit.receivedAt)}`,
                  type.body,
                  theme.ink,
                ),
              ),
          metricKit.receivedAt !== null &&
            metricKit.scrollHitchTimeRatio !== null &&
            infoCell(
              h,
              "System scroll hitch ratio",
              formatRate(metricKit.scrollHitchTimeRatio),
            ),
          metricKit.receivedAt !== null &&
            metricKit.peakMemoryMB !== null &&
            infoCell(h, "Peak memory", formatMB(metricKit.peakMemoryMB)),
          metricKit.receivedAt !== null &&
            infoCell(
              h,
              "Background jetsam (memory limit)",
              String(metricKit.backgroundMemoryLimitExits),
            ),
          metricKit.receivedAt !== null &&
            infoCell(
              h,
              "Background memory pressure exits",
              String(metricKit.backgroundMemoryPressureExits),
            ),
          metricKit.receivedAt !== null &&
            infoCell(
              h,
              "Background locked-file exits",
              String(metricKit.backgroundLockedFileExits),
            ),
          metricKit.receivedAt !== null &&
            infoCell(
              h,
              "Hang diagnostics",
              String(metricKit.hangDiagnosticCount),
            ),
          metricKit.receivedAt !== null &&
            infoCell(
              h,
              "Crash diagnostics",
              String(metricKit.crashDiagnosticCount),
            ),
        ],
      ),
      report.breadcrumbs.length > 0 &&
        section(h, { id: "breadcrumbs", header: "Recent Lifecycle Events" }, [
          ...report.breadcrumbs.slice(0, 25).map((crumb) =>
            cell(h).children(
              h.view
                .style({
                  flexDirection: "row",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 12,
                })
                .children(
                  text(h, crumb.event, type.caption, theme.ink),
                  text(
                    h,
                    `${clockTime(crumb.timestamp)} · ${formatMB(crumb.memoryMB)}`,
                    type.caption,
                    theme.muted,
                  ),
                ),
              crumb.detail.length > 0 &&
                text(h, crumb.detail, type.caption, theme.muted),
            ),
          ),
        ]),
    );
  },
});
