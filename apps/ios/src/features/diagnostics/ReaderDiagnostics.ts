import { Native } from "@effect/ui-native";
import { Effect, Option, Schema } from "effect";
import { Command } from "effect/ui";
import { isFunction } from "../../isFunction";

export const Breadcrumb = Schema.Struct({
  id: Schema.String,
  timestamp: Schema.String,
  launchID: Schema.String,
  event: Schema.String,
  detail: Schema.String,
  memoryMB: Schema.Finite,
});
export type Breadcrumb = typeof Breadcrumb.Type;

export const ScrollSessionSummary = Schema.Struct({
  timestamp: Schema.String,
  durationMs: Schema.Finite,
  frames: Schema.Finite,
  hitchedFrames: Schema.Finite,
  hitchMs: Schema.Finite,
  worstFrameMs: Schema.Finite,
  bodyEvaluations: Schema.Finite,
  geometryCallbacks: Schema.Finite,
  passageRebuilds: Schema.Finite,
  paragraphCount: Schema.Finite,
});
export type ScrollSessionSummary = typeof ScrollSessionSummary.Type;

export const ReaderMetrics = Schema.Struct({
  bodyEvaluations: Schema.Finite,
  bodyEvaluationsDuringScroll: Schema.Finite,
  visibleCellsCallbacks: Schema.Finite,
  onScreenCallbacks: Schema.Finite,
  lineAtFocusCallbacks: Schema.Finite,
  topPositionCallbacks: Schema.Finite,
  passageUpdates: Schema.Finite,
  passageRebuilds: Schema.Finite,
  passageCreated: Schema.Finite,
  passageReused: Schema.Finite,
  maxPassageCreateMs: Schema.Finite,
  maxPassageRebuildMs: Schema.Finite,
  sizeThatFitsCalls: Schema.Finite,
  slowSizeThatFitsCalls: Schema.Finite,
  maxSizeThatFitsMs: Schema.Finite,
  dropCapLayouts: Schema.Finite,
  typesetCalls: Schema.Finite,
  maxTypesetMs: Schema.Finite,
  mainThreadStoreCommits: Schema.Finite,
  backgroundStoreCommits: Schema.Finite,
  slowMainThreadCommits: Schema.Finite,
  maxMainThreadCommitMs: Schema.Finite,
  totalScrollFrames: Schema.Finite,
  totalHitchedFrames: Schema.Finite,
  totalHitchMs: Schema.Finite,
  totalScrollMs: Schema.Finite,
  worstFrameMs: Schema.Finite,
  recentScrollSessions: Schema.Array(ScrollSessionSummary),
});
export type ReaderMetrics = typeof ReaderMetrics.Type;

export const MetricKitSummary = Schema.Struct({
  receivedAt: Schema.NullOr(Schema.String),
  scrollHitchTimeRatio: Schema.NullOr(Schema.Finite),
  peakMemoryMB: Schema.NullOr(Schema.Finite),
  backgroundMemoryLimitExits: Schema.Finite,
  backgroundMemoryPressureExits: Schema.Finite,
  backgroundNormalExits: Schema.Finite,
  backgroundAbnormalExits: Schema.Finite,
  backgroundLockedFileExits: Schema.Finite,
  foregroundMemoryLimitExits: Schema.Finite,
  hangDiagnosticCount: Schema.Finite,
  crashDiagnosticCount: Schema.Finite,
  cpuExceptionCount: Schema.Finite,
});
export type MetricKitSummary = typeof MetricKitSummary.Type;

export const PreviousRunSummary = Schema.Struct({
  launchID: Schema.String,
  endedWithReaderOpen: Schema.Boolean,
  hadMemoryWarning: Schema.Boolean,
  webContentKills: Schema.Finite,
  lastParagraphIndex: Schema.NullOr(Schema.Finite),
  lastParagraphCount: Schema.NullOr(Schema.Finite),
  backgroundedAt: Schema.NullOr(Schema.String),
  secondsInBackground: Schema.NullOr(Schema.Finite),
  lastMemoryMB: Schema.Finite,
});
export type PreviousRunSummary = typeof PreviousRunSummary.Type;

const PersistedState = Schema.Struct({
  launchID: Schema.String,
  readerOpen: Schema.Boolean,
  currentParagraphIndex: Schema.NullOr(Schema.Finite),
  currentParagraphCount: Schema.NullOr(Schema.Finite),
  lastBackgroundAt: Schema.NullOr(Schema.String),
  hadMemoryWarning: Schema.Boolean,
  webContentKills: Schema.Finite,
  lastMemoryMB: Schema.Finite,
  previousRun: Schema.NullOr(PreviousRunSummary),
  metrics: ReaderMetrics,
  metricKit: MetricKitSummary,
  breadcrumbs: Schema.Array(Breadcrumb),
});
type PersistedState = typeof PersistedState.Type;

export const Report = Schema.Struct({
  generatedAt: Schema.String,
  appVersion: Schema.String,
  buildNumber: Schema.String,
  systemVersion: Schema.String,
  deviceModel: Schema.String,
  launchID: Schema.String,
  currentMemoryMB: Schema.Finite,
  readerOpen: Schema.Boolean,
  memoryWarningsThisLaunch: Schema.Finite,
  webContentKillsThisLaunch: Schema.Finite,
  previousRun: Schema.NullOr(PreviousRunSummary),
  metrics: ReaderMetrics,
  metricKit: MetricKitSummary,
  breadcrumbs: Schema.Array(Breadcrumb),
});
export type Report = typeof Report.Type;

const emptyMetrics = (): ReaderMetrics => ({
  bodyEvaluations: 0,
  bodyEvaluationsDuringScroll: 0,
  visibleCellsCallbacks: 0,
  onScreenCallbacks: 0,
  lineAtFocusCallbacks: 0,
  topPositionCallbacks: 0,
  passageUpdates: 0,
  passageRebuilds: 0,
  passageCreated: 0,
  passageReused: 0,
  maxPassageCreateMs: 0,
  maxPassageRebuildMs: 0,
  sizeThatFitsCalls: 0,
  slowSizeThatFitsCalls: 0,
  maxSizeThatFitsMs: 0,
  dropCapLayouts: 0,
  typesetCalls: 0,
  maxTypesetMs: 0,
  mainThreadStoreCommits: 0,
  backgroundStoreCommits: 0,
  slowMainThreadCommits: 0,
  maxMainThreadCommitMs: 0,
  totalScrollFrames: 0,
  totalHitchedFrames: 0,
  totalHitchMs: 0,
  totalScrollMs: 0,
  worstFrameMs: 0,
  recentScrollSessions: [],
});

const emptyMetricKit = (): MetricKitSummary => ({
  receivedAt: null,
  scrollHitchTimeRatio: null,
  peakMemoryMB: null,
  backgroundMemoryLimitExits: 0,
  backgroundMemoryPressureExits: 0,
  backgroundNormalExits: 0,
  backgroundAbnormalExits: 0,
  backgroundLockedFileExits: 0,
  foregroundMemoryLimitExits: 0,
  hangDiagnosticCount: 0,
  crashDiagnosticCount: 0,
  cpuExceptionCount: 0,
});

const emptyState = (): PersistedState => ({
  launchID: "",
  readerOpen: false,
  currentParagraphIndex: null,
  currentParagraphCount: null,
  lastBackgroundAt: null,
  hadMemoryWarning: false,
  webContentKills: 0,
  lastMemoryMB: 0,
  previousRun: null,
  metrics: emptyMetrics(),
  metricKit: emptyMetricKit(),
  breadcrumbs: [],
});

const KEY = "lyridReaderDiagnostics";
const maxBreadcrumbs = 120;
const maxScrollSessions = 20;
const slowLayoutThresholdMs = 4;
const slowCommitThresholdMs = 16;

const SettingsBridge = Schema.Struct({
  getConstants: Schema.Unknown,
  setValues: Schema.Unknown,
});
type SettingsBridge = typeof SettingsBridge.Type;

const decodeConstants = Schema.decodeUnknownOption(
  Schema.Struct({
    settings: Schema.Struct({ [KEY]: Schema.optionalKey(Schema.String) }),
  }),
);
const decodeStored = Schema.decodeUnknownOption(
  Schema.fromJsonString(PersistedState),
);

const settingsModule = Native.Device.useSync((device) => {
  const found: unknown = device.module("SettingsManager");
  return Schema.is(SettingsBridge)(found) ? found : undefined;
});

let launchID = makeID();
let started = false;
let storage: SettingsBridge | undefined;
let state: PersistedState = emptyState();
let memoryWarningsThisLaunch = 0;
let webContentKillsThisLaunch = 0;
let scrolling = false;
let activeScroll:
  | {
      readonly startedAt: number;
      readonly paragraphCount: number;
      readonly startBodyEvaluations: number;
      readonly startGeometryCallbacks: number;
      readonly startPassageRebuilds: number;
    }
  | undefined;

function makeID(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

const iso = (now: number) => new Date(now).toISOString();

const readStored = Effect.gen(function* () {
  const settings = yield* settingsModule;
  if (settings === undefined) return undefined;
  const constants = isFunction(settings.getConstants)
    ? settings.getConstants()
    : undefined;
  const wrapped = decodeConstants(constants);
  if (Option.isNone(wrapped)) return undefined;
  const raw = wrapped.value.settings[KEY];
  if (raw === undefined) return undefined;
  return Option.getOrUndefined(decodeStored(raw));
});

const save = () => {
  if (storage === undefined || !isFunction(storage.setValues)) return;
  storage.setValues({ [KEY]: JSON.stringify(state) });
};

const geometryCallbacks = (metrics: ReaderMetrics) =>
  metrics.visibleCellsCallbacks +
  metrics.onScreenCallbacks +
  metrics.lineAtFocusCallbacks +
  metrics.topPositionCallbacks;

const appendBreadcrumb = (
  event: string,
  detail: string,
  at: string,
  memoryMB: number,
) => {
  const crumb: Breadcrumb = {
    id: makeID(),
    timestamp: at,
    launchID,
    event,
    detail,
    memoryMB: Math.round(memoryMB * 10) / 10,
  };
  state = {
    ...state,
    breadcrumbs: [crumb, ...state.breadcrumbs].slice(0, maxBreadcrumbs),
  };
};

const previousRunDetail = () => {
  const previous = state.previousRun;
  if (previous === null) return "first_recorded_launch";
  const away =
    previous.secondsInBackground === null
      ? "unknown"
      : `${previous.secondsInBackground}s`;
  return `prevReaderOpen=${previous.endedWithReaderOpen} prevAway=${away} prevMemWarn=${previous.hadMemoryWarning} prevWebKills=${previous.webContentKills}`;
};

export const startDiagnostics = Effect.gen(function* () {
  if (started) return;
  const settings = yield* settingsModule;
  storage = settings;
  const loaded = yield* readStored;
  state = loaded === undefined ? emptyState() : loaded;
  started = true;
  const now = Date.now();
  if (state.launchID !== "" && state.launchID !== launchID) {
    const elapsed =
      state.lastBackgroundAt !== null
        ? Math.max(
            0,
            Math.floor((now - Date.parse(state.lastBackgroundAt)) / 1000),
          )
        : null;
    state = {
      ...state,
      previousRun: {
        launchID: state.launchID,
        endedWithReaderOpen: state.readerOpen,
        hadMemoryWarning: state.hadMemoryWarning,
        webContentKills: state.webContentKills,
        lastParagraphIndex: state.currentParagraphIndex,
        lastParagraphCount: state.currentParagraphCount,
        backgroundedAt: state.lastBackgroundAt,
        secondsInBackground:
          elapsed !== null && Number.isFinite(elapsed) ? elapsed : null,
        lastMemoryMB: state.lastMemoryMB,
      },
    };
  }
  memoryWarningsThisLaunch = 0;
  webContentKillsThisLaunch = 0;
  state = {
    ...state,
    launchID,
    readerOpen: false,
    currentParagraphIndex: null,
    currentParagraphCount: null,
    lastBackgroundAt: null,
    hadMemoryWarning: false,
    webContentKills: 0,
    lastMemoryMB: 0,
  };
  appendBreadcrumb("app_launch", previousRunDetail(), iso(now), 0);
  save();
});

export const StartDiagnostics = Command.make(
  "Diagnostics.start",
  {},
  () => startDiagnostics,
);

export function recordScenePhase(phase: string, now = Date.now()) {
  if (!started) return;
  const at = iso(now);
  if (phase === "background") {
    state = { ...state, lastBackgroundAt: at };
  }
  if (phase === "active" && state.lastBackgroundAt !== null) {
    const seconds = Math.max(
      0,
      Math.floor((now - Date.parse(state.lastBackgroundAt)) / 1000),
    );
    appendBreadcrumb(
      `scene_${phase}`,
      `away=${seconds}s readerOpen=${state.readerOpen}`,
      at,
      0,
    );
    state = { ...state, lastBackgroundAt: null };
    save();
    return;
  }
  const place =
    state.currentParagraphIndex === null
      ? "none"
      : String(state.currentParagraphIndex);
  appendBreadcrumb(
    `scene_${phase}`,
    `readerOpen=${state.readerOpen} place=${place}`,
    at,
    0,
  );
  save();
}

export function recordReaderOpened(
  paragraphIndex: number,
  paragraphCount: number,
  savedPosition: number,
  now = Date.now(),
) {
  if (!started) return;
  state = {
    ...state,
    readerOpen: true,
    currentParagraphIndex: paragraphIndex,
    currentParagraphCount: paragraphCount,
  };
  appendBreadcrumb(
    "reader_open",
    `start=${paragraphIndex} saved=${savedPosition} count=${paragraphCount}`,
    iso(now),
    0,
  );
  save();
}

export function recordReaderRemember(
  moved: boolean,
  place: number,
  savedPosition: number,
  scrollingNow: boolean,
  now = Date.now(),
) {
  if (!started) return;
  state = { ...state, currentParagraphIndex: savedPosition };
  appendBreadcrumb(
    "reader_remember",
    `moved=${moved} place=${place} saved=${savedPosition} scrolling=${scrollingNow}`,
    iso(now),
    0,
  );
  save();
}

export function recordReaderClosed(
  paragraphIndex: number,
  paragraphCount: number,
  now = Date.now(),
) {
  if (!started) return;
  state = {
    ...state,
    readerOpen: false,
    currentParagraphIndex: paragraphIndex,
    currentParagraphCount: paragraphCount,
  };
  appendBreadcrumb(
    "reader_close",
    `place=${paragraphIndex}/${paragraphCount}`,
    iso(now),
    0,
  );
  save();
}

export function recordMemoryWarning(now = Date.now()) {
  if (!started) return;
  memoryWarningsThisLaunch += 1;
  state = { ...state, hadMemoryWarning: true };
  appendBreadcrumb(
    "memory_warning",
    `count=${memoryWarningsThisLaunch} readerOpen=${state.readerOpen}`,
    iso(now),
    0,
  );
  save();
}

export function recordWebContentTerminated(now = Date.now()) {
  if (!started) return;
  webContentKillsThisLaunch += 1;
  state = { ...state, webContentKills: state.webContentKills + 1 };
  appendBreadcrumb(
    "web_content_terminated",
    `count=${webContentKillsThisLaunch} readerOpen=${state.readerOpen}`,
    iso(now),
    0,
  );
  save();
}

export function recordAccountReset(
  dismissedReader: boolean,
  signedOut: boolean,
  now = Date.now(),
) {
  if (!started) return;
  if (dismissedReader) state = { ...state, readerOpen: false };
  appendBreadcrumb(
    "account_reset",
    `dismissedReader=${dismissedReader} signedOut=${signedOut}`,
    iso(now),
    0,
  );
  save();
}

export function recordSceneRestored(
  paragraphIndex: number,
  paragraphCount: number,
  now = Date.now(),
) {
  if (!started) return;
  state = {
    ...state,
    readerOpen: true,
    currentParagraphIndex: paragraphIndex,
    currentParagraphCount: paragraphCount,
  };
  appendBreadcrumb(
    "scene_restored",
    `place=${paragraphIndex}/${paragraphCount}`,
    iso(now),
    0,
  );
  save();
}

const changeMetrics = (change: (metrics: ReaderMetrics) => ReaderMetrics) => {
  state = { ...state, metrics: change(state.metrics) };
};

export function recordReaderBodyEvaluation() {
  if (!started) return;
  changeMetrics((metrics) => ({
    ...metrics,
    bodyEvaluations: metrics.bodyEvaluations + 1,
    bodyEvaluationsDuringScroll:
      metrics.bodyEvaluationsDuringScroll + (scrolling ? 1 : 0),
  }));
}

export function recordVisibleCellsUpdate() {
  if (!started) return;
  changeMetrics((metrics) => ({
    ...metrics,
    visibleCellsCallbacks: metrics.visibleCellsCallbacks + 1,
  }));
}

export function recordOnScreenUpdate() {
  if (!started) return;
  changeMetrics((metrics) => ({
    ...metrics,
    onScreenCallbacks: metrics.onScreenCallbacks + 1,
  }));
}

export function recordLineAtFocusUpdate() {
  if (!started) return;
  changeMetrics((metrics) => ({
    ...metrics,
    lineAtFocusCallbacks: metrics.lineAtFocusCallbacks + 1,
  }));
}

export function recordTopPositionUpdate() {
  if (!started) return;
  changeMetrics((metrics) => ({
    ...metrics,
    topPositionCallbacks: metrics.topPositionCallbacks + 1,
  }));
}

export function recordPassageUpdate(rebuilt: boolean, durationMs = 0) {
  if (!started) return;
  changeMetrics((metrics) => ({
    ...metrics,
    passageUpdates: metrics.passageUpdates + 1,
    passageRebuilds: metrics.passageRebuilds + (rebuilt ? 1 : 0),
    maxPassageRebuildMs:
      rebuilt && durationMs > metrics.maxPassageRebuildMs
        ? durationMs
        : metrics.maxPassageRebuildMs,
  }));
}

export function recordPassageCreate(reused: boolean, durationMs: number) {
  if (!started) return;
  changeMetrics((metrics) => ({
    ...metrics,
    passageReused: metrics.passageReused + (reused ? 1 : 0),
    passageCreated: metrics.passageCreated + (reused ? 0 : 1),
    maxPassageCreateMs: Math.max(metrics.maxPassageCreateMs, durationMs),
  }));
}

export function recordSizeThatFits(durationMs: number, dropCap: boolean) {
  if (!started) return;
  changeMetrics((metrics) => ({
    ...metrics,
    sizeThatFitsCalls: metrics.sizeThatFitsCalls + 1,
    dropCapLayouts: metrics.dropCapLayouts + (dropCap ? 1 : 0),
    slowSizeThatFitsCalls:
      metrics.slowSizeThatFitsCalls +
      (durationMs >= slowLayoutThresholdMs ? 1 : 0),
    maxSizeThatFitsMs: Math.max(metrics.maxSizeThatFitsMs, durationMs),
  }));
}

export function recordTypeset(durationMs: number) {
  if (!started) return;
  changeMetrics((metrics) => ({
    ...metrics,
    typesetCalls: metrics.typesetCalls + 1,
    maxTypesetMs: Math.max(metrics.maxTypesetMs, durationMs),
  }));
}

export function recordStoreCommit(durationMs: number, onMainThread: boolean) {
  if (!started) return;
  changeMetrics((metrics) =>
    onMainThread
      ? {
          ...metrics,
          mainThreadStoreCommits: metrics.mainThreadStoreCommits + 1,
          slowMainThreadCommits:
            metrics.slowMainThreadCommits +
            (durationMs >= slowCommitThresholdMs ? 1 : 0),
          maxMainThreadCommitMs: Math.max(
            metrics.maxMainThreadCommitMs,
            durationMs,
          ),
        }
      : {
          ...metrics,
          backgroundStoreCommits: metrics.backgroundStoreCommits + 1,
        },
  );
}

export function beginScrollSession(paragraphCount: number, now = Date.now()) {
  if (!started) return;
  scrolling = true;
  activeScroll = {
    startedAt: now,
    paragraphCount,
    startBodyEvaluations: state.metrics.bodyEvaluations,
    startGeometryCallbacks: geometryCallbacks(state.metrics),
    startPassageRebuilds: state.metrics.passageRebuilds,
  };
}

export function endScrollSession(
  frames: number,
  hitchedFrames: number,
  hitchMs: number,
  worstFrameMs: number,
  now = Date.now(),
) {
  if (!started) return;
  scrolling = false;
  const current = activeScroll;
  activeScroll = undefined;
  if (current === undefined) return;
  const durationMs = Math.max(0, now - current.startedAt);
  const summary: ScrollSessionSummary = {
    timestamp: iso(now),
    durationMs,
    frames,
    hitchedFrames,
    hitchMs,
    worstFrameMs,
    bodyEvaluations: Math.max(
      0,
      state.metrics.bodyEvaluations - current.startBodyEvaluations,
    ),
    geometryCallbacks: Math.max(
      0,
      geometryCallbacks(state.metrics) - current.startGeometryCallbacks,
    ),
    passageRebuilds: Math.max(
      0,
      state.metrics.passageRebuilds - current.startPassageRebuilds,
    ),
    paragraphCount: current.paragraphCount,
  };
  changeMetrics((metrics) => ({
    ...metrics,
    totalScrollFrames: metrics.totalScrollFrames + frames,
    totalHitchedFrames: metrics.totalHitchedFrames + hitchedFrames,
    totalHitchMs: metrics.totalHitchMs + hitchMs,
    totalScrollMs: metrics.totalScrollMs + durationMs,
    worstFrameMs: Math.max(metrics.worstFrameMs, worstFrameMs),
    recentScrollSessions: [summary, ...metrics.recentScrollSessions].slice(
      0,
      maxScrollSessions,
    ),
  }));
  save();
}

export const hitchMsPerSecond = (metrics: ReaderMetrics) =>
  metrics.totalScrollMs > 0
    ? metrics.totalHitchMs / (metrics.totalScrollMs / 1000)
    : 0;

export const sessionHitchMsPerSecond = (session: ScrollSessionSummary) =>
  session.durationMs > 0 ? session.hitchMs / (session.durationMs / 1000) : 0;

export function snapshotDiagnostics(now = Date.now()): Report {
  return {
    generatedAt: iso(now),
    appVersion: "0.1.0",
    buildNumber: "1",
    systemVersion: "iOS",
    deviceModel: "iOS",
    launchID,
    currentMemoryMB: 0,
    readerOpen: state.readerOpen,
    memoryWarningsThisLaunch,
    webContentKillsThisLaunch,
    previousRun: state.previousRun,
    metrics: state.metrics,
    metricKit: state.metricKit,
    breadcrumbs: state.breadcrumbs,
  };
}

const sorted = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(sorted);
  if (typeof value === "object" && value !== null) {
    return Object.fromEntries(
      Object.entries(value)
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([key, item]) => [key, sorted(item)]),
    );
  }
  return value;
};

export function exportDiagnosticsJSON(now = Date.now()): string {
  return JSON.stringify(sorted(snapshotDiagnostics(now)), null, 2);
}

export function clearDiagnostics(now = Date.now()) {
  state = {
    ...state,
    metrics: emptyMetrics(),
    hadMemoryWarning: false,
    webContentKills: 0,
    lastBackgroundAt: null,
    lastMemoryMB: 0,
    ...(state.readerOpen
      ? {}
      : { currentParagraphIndex: null, currentParagraphCount: null }),
    previousRun: null,
    breadcrumbs: [],
    metricKit: emptyMetricKit(),
  };
  memoryWarningsThisLaunch = 0;
  webContentKillsThisLaunch = 0;
  save();
}

export function ingestMetricKit(
  values: {
    readonly scrollHitchTimeRatio: number | null;
    readonly peakMemoryMB: number | null;
    readonly backgroundMemoryLimitExits: number;
    readonly backgroundMemoryPressureExits: number;
    readonly backgroundNormalExits: number;
    readonly backgroundAbnormalExits: number;
    readonly backgroundLockedFileExits: number;
    readonly foregroundMemoryLimitExits: number;
  },
  now = Date.now(),
) {
  if (!started) return;
  const current = state.metricKit;
  state = {
    ...state,
    metricKit: {
      ...current,
      receivedAt: iso(now),
      scrollHitchTimeRatio:
        values.scrollHitchTimeRatio ?? current.scrollHitchTimeRatio,
      peakMemoryMB: values.peakMemoryMB ?? current.peakMemoryMB,
      backgroundMemoryLimitExits:
        current.backgroundMemoryLimitExits + values.backgroundMemoryLimitExits,
      backgroundMemoryPressureExits:
        current.backgroundMemoryPressureExits +
        values.backgroundMemoryPressureExits,
      backgroundNormalExits:
        current.backgroundNormalExits + values.backgroundNormalExits,
      backgroundAbnormalExits:
        current.backgroundAbnormalExits + values.backgroundAbnormalExits,
      backgroundLockedFileExits:
        current.backgroundLockedFileExits + values.backgroundLockedFileExits,
      foregroundMemoryLimitExits:
        current.foregroundMemoryLimitExits + values.foregroundMemoryLimitExits,
    },
  };
  appendBreadcrumb(
    "metrickit_metrics",
    `jetsam=${values.backgroundMemoryLimitExits} pressure=${values.backgroundMemoryPressureExits}`,
    iso(now),
    0,
  );
  save();
}

export function ingestMetricKitDiagnostics(
  values: {
    readonly hangs: number;
    readonly crashes: number;
    readonly cpuExceptions: number;
  },
  now = Date.now(),
) {
  if (!started) return;
  const current = state.metricKit;
  state = {
    ...state,
    metricKit: {
      ...current,
      receivedAt: iso(now),
      hangDiagnosticCount: current.hangDiagnosticCount + values.hangs,
      crashDiagnosticCount: current.crashDiagnosticCount + values.crashes,
      cpuExceptionCount: current.cpuExceptionCount + values.cpuExceptions,
    },
  };
  appendBreadcrumb(
    "metrickit_diagnostics",
    `hangs=${values.hangs} crashes=${values.crashes} cpu=${values.cpuExceptions}`,
    iso(now),
    0,
  );
  save();
}
