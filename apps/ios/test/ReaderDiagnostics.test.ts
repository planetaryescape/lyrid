import { Native } from "@effect/ui-native";
import { TestDevice } from "@effect/ui-native/testing";
import { expect, it } from "@effect/vitest";
import { Effect, Layer, Schema, Struct } from "effect";
import {
  beginScrollSession,
  clearDiagnostics,
  endScrollSession,
  exportDiagnosticsJSON,
  hitchMsPerSecond,
  ingestMetricKit,
  ingestMetricKitDiagnostics,
  recordLineAtFocusUpdate,
  recordMemoryWarning,
  recordOnScreenUpdate,
  recordPassageUpdate,
  recordReaderBodyEvaluation,
  recordReaderClosed,
  recordReaderOpened,
  recordReaderRemember,
  recordScenePhase,
  recordSizeThatFits,
  recordStoreCommit,
  recordTopPositionUpdate,
  recordTypeset,
  recordVisibleCellsUpdate,
  recordWebContentTerminated,
  Report,
  sessionHitchMsPerSecond,
  snapshotDiagnostics,
  startDiagnostics,
} from "../src/features/diagnostics/ReaderDiagnostics";

it.effect(
  "records lifecycle, metrics, export and clear with local storage",
  () => {
    const stored: Record<string, unknown> = {};
    const settings = {
      getConstants: () => ({ settings: stored }),
      setValues: (values: Record<string, unknown>) =>
        Object.assign(stored, values),
    };
    const device = Layer.effect(
      Native.Device,
      Effect.map(Native.Device, (base): Native.Device =>
        Struct.assign(base, {
          module: (name: string): unknown =>
            name === "SettingsManager" ? settings : base.module(name),
        }),
      ),
    ).pipe(Layer.provideMerge(TestDevice.layer("ios")));
    return Effect.gen(function* () {
      yield* startDiagnostics;
      const launch = snapshotDiagnostics();
      expect(launch.breadcrumbs[0]?.event).toBe("app_launch");
      expect(launch.previousRun).toBeNull();
      expect(stored.lyridReaderDiagnostics).toBeTypeOf("string");

      recordReaderOpened(12, 40, 12, 1_000);
      recordReaderRemember(true, 18, 18, false, 2_000);
      recordMemoryWarning(3_000);
      recordWebContentTerminated(4_000);
      recordScenePhase("background", 5_000);
      recordScenePhase("active", 8_000);
      let report = snapshotDiagnostics(9_000);
      expect(report.readerOpen).toBe(true);
      expect(report.memoryWarningsThisLaunch).toBe(1);
      expect(report.webContentKillsThisLaunch).toBe(1);
      expect(
        report.breadcrumbs.find((crumb) => crumb.event === "scene_active")
          ?.detail,
      ).toBe("away=3s readerOpen=true");
      expect(
        report.breadcrumbs.find((crumb) => crumb.event === "reader_open")
          ?.detail,
      ).toBe("start=12 saved=12 count=40");
      expect(
        report.breadcrumbs.find((crumb) => crumb.event === "memory_warning")
          ?.detail,
      ).toBe("count=1 readerOpen=true");

      const json = exportDiagnosticsJSON(9_000);
      expect(json.indexOf('"appVersion"')).toBeLessThan(
        json.indexOf('"breadcrumbs"'),
      );
      const decoded = yield* Schema.decodeUnknownEffect(Report)(
        JSON.parse(json),
      ).pipe(Effect.orDie);
      expect(decoded.launchID).toBe(report.launchID);
      expect(decoded.breadcrumbs.length).toBe(report.breadcrumbs.length);

      clearDiagnostics();
      report = snapshotDiagnostics(10_000);
      expect(report.readerOpen).toBe(true);
      expect(report.previousRun).toBeNull();
      expect(report.memoryWarningsThisLaunch).toBe(0);
      expect(report.webContentKillsThisLaunch).toBe(0);
      expect(report.breadcrumbs).toEqual([]);
      expect(report.metrics.bodyEvaluations).toBe(0);

      recordReaderClosed(19, 40, 11_000);
      expect(snapshotDiagnostics().readerOpen).toBe(false);

      const start = 1_700_001_000_000;
      recordReaderBodyEvaluation();
      beginScrollSession(55, start);
      for (let index = 0; index < 6; index += 1) recordReaderBodyEvaluation();
      for (let index = 0; index < 10; index += 1) recordVisibleCellsUpdate();
      for (let index = 0; index < 4; index += 1) recordOnScreenUpdate();
      recordLineAtFocusUpdate();
      recordTopPositionUpdate();
      recordPassageUpdate(true);
      recordPassageUpdate(false);
      recordSizeThatFits(2, false);
      recordSizeThatFits(7.5, true);
      recordTypeset(1.8);
      recordStoreCommit(22.4, true);
      recordStoreCommit(5, false);
      endScrollSession(120, 4, 48, 34.5, start + 2_000);
      const measured = snapshotDiagnostics(start + 2_500).metrics;
      expect(measured.bodyEvaluations).toBe(7);
      expect(measured.bodyEvaluationsDuringScroll).toBe(6);
      expect(measured.visibleCellsCallbacks).toBe(10);
      expect(measured.onScreenCallbacks).toBe(4);
      expect(measured.lineAtFocusCallbacks).toBe(1);
      expect(measured.topPositionCallbacks).toBe(1);
      expect(measured.passageUpdates).toBe(2);
      expect(measured.passageRebuilds).toBe(1);
      expect(measured.sizeThatFitsCalls).toBe(2);
      expect(measured.slowSizeThatFitsCalls).toBe(1);
      expect(measured.dropCapLayouts).toBe(1);
      expect(measured.maxSizeThatFitsMs).toBe(7.5);
      expect(measured.mainThreadStoreCommits).toBe(1);
      expect(measured.backgroundStoreCommits).toBe(1);
      expect(measured.slowMainThreadCommits).toBe(1);
      expect(measured.maxMainThreadCommitMs).toBe(22.4);
      expect(hitchMsPerSecond(measured)).toBeCloseTo(24, 5);
      const session = measured.recentScrollSessions[0];
      expect(session?.bodyEvaluations).toBe(6);
      expect(session?.geometryCallbacks).toBe(16);
      expect(session?.passageRebuilds).toBe(1);
      expect(session?.paragraphCount).toBe(55);
      expect(session && sessionHitchMsPerSecond(session)).toBeCloseTo(24, 5);

      ingestMetricKit(
        {
          scrollHitchTimeRatio: 12.5,
          peakMemoryMB: 412,
          backgroundMemoryLimitExits: 3,
          backgroundMemoryPressureExits: 1,
          backgroundNormalExits: 2,
          backgroundAbnormalExits: 0,
          backgroundLockedFileExits: 0,
          foregroundMemoryLimitExits: 0,
        },
        start,
      );
      ingestMetricKitDiagnostics(
        { hangs: 2, crashes: 0, cpuExceptions: 1 },
        start,
      );
      const metricKit = snapshotDiagnostics().metricKit;
      expect(metricKit.scrollHitchTimeRatio).toBe(12.5);
      expect(metricKit.peakMemoryMB).toBe(412);
      expect(metricKit.backgroundMemoryLimitExits).toBe(3);
      expect(metricKit.hangDiagnosticCount).toBe(2);
      expect(metricKit.cpuExceptionCount).toBe(1);
    }).pipe(Effect.provide(device));
  },
);
