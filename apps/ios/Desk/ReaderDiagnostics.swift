import Darwin
import Foundation
import MetricKit
import OSLog
import QuartzCore
import UIKit

/// Privacy-safe, local-only instrumentation for Reader scroll performance and background state loss.
/// Stores strictly numeric timings, counts, memory figures, and lifecycle event names — never
/// article titles, URLs, notes, or reading text.
final class ReaderDiagnostics: NSObject, @unchecked Sendable {
  static let shared = ReaderDiagnostics()

  static let subsystem = "xyz.planetaryescape.Marginalia"
  static let signposter = OSSignposter(subsystem: subsystem, category: "reader-perf")
  private static let log = Logger(subsystem: subsystem, category: "diagnostics")

  struct Breadcrumb: Codable, Equatable, Identifiable, Sendable {
    let id: UUID
    let timestamp: Date
    let launchID: String
    let event: String
    let detail: String
    let memoryMB: Double
  }

  struct ScrollSessionSummary: Codable, Equatable, Sendable {
    let timestamp: Date
    let durationMs: Double
    let frames: Int
    let hitchedFrames: Int
    let hitchMs: Double
    let worstFrameMs: Double
    let bodyEvaluations: Int
    let geometryCallbacks: Int
    let passageRebuilds: Int
    let paragraphCount: Int

    var hitchMsPerSecond: Double {
      guard durationMs > 0 else { return 0 }
      return hitchMs / (durationMs / 1000.0)
    }
  }

  struct ReaderMetrics: Codable, Equatable, Sendable {
    var bodyEvaluations = 0
    var bodyEvaluationsDuringScroll = 0
    var visibleCellsCallbacks = 0
    var onScreenCallbacks = 0
    var lineAtFocusCallbacks = 0
    var topPositionCallbacks = 0
    var passageUpdates = 0
    var passageRebuilds = 0
    var passageCreated = 0
    var passageReused = 0
    var maxPassageCreateMs = 0.0
    var maxPassageRebuildMs = 0.0
    var sizeThatFitsCalls = 0
    var slowSizeThatFitsCalls = 0
    var maxSizeThatFitsMs = 0.0
    var dropCapLayouts = 0
    var typesetCalls = 0
    var maxTypesetMs = 0.0
    var mainThreadStoreCommits = 0
    var backgroundStoreCommits = 0
    var slowMainThreadCommits = 0
    var maxMainThreadCommitMs = 0.0
    var totalScrollFrames = 0
    var totalHitchedFrames = 0
    var totalHitchMs = 0.0
    var totalScrollMs = 0.0
    var worstFrameMs = 0.0
    var recentScrollSessions: [ScrollSessionSummary] = []

    var hitchMsPerSecond: Double {
      guard totalScrollMs > 0 else { return 0 }
      return totalHitchMs / (totalScrollMs / 1000.0)
    }

    init() {}

    init(from decoder: Decoder) throws {
      let c = try decoder.container(keyedBy: CodingKeys.self)
      bodyEvaluations = try c.decodeIfPresent(Int.self, forKey: .bodyEvaluations) ?? 0
      bodyEvaluationsDuringScroll =
        try c.decodeIfPresent(Int.self, forKey: .bodyEvaluationsDuringScroll) ?? 0
      visibleCellsCallbacks = try c.decodeIfPresent(Int.self, forKey: .visibleCellsCallbacks) ?? 0
      onScreenCallbacks = try c.decodeIfPresent(Int.self, forKey: .onScreenCallbacks) ?? 0
      lineAtFocusCallbacks = try c.decodeIfPresent(Int.self, forKey: .lineAtFocusCallbacks) ?? 0
      topPositionCallbacks = try c.decodeIfPresent(Int.self, forKey: .topPositionCallbacks) ?? 0
      passageUpdates = try c.decodeIfPresent(Int.self, forKey: .passageUpdates) ?? 0
      passageRebuilds = try c.decodeIfPresent(Int.self, forKey: .passageRebuilds) ?? 0
      passageCreated = try c.decodeIfPresent(Int.self, forKey: .passageCreated) ?? 0
      passageReused = try c.decodeIfPresent(Int.self, forKey: .passageReused) ?? 0
      maxPassageCreateMs = try c.decodeIfPresent(Double.self, forKey: .maxPassageCreateMs) ?? 0
      maxPassageRebuildMs = try c.decodeIfPresent(Double.self, forKey: .maxPassageRebuildMs) ?? 0
      sizeThatFitsCalls = try c.decodeIfPresent(Int.self, forKey: .sizeThatFitsCalls) ?? 0
      slowSizeThatFitsCalls = try c.decodeIfPresent(Int.self, forKey: .slowSizeThatFitsCalls) ?? 0
      maxSizeThatFitsMs = try c.decodeIfPresent(Double.self, forKey: .maxSizeThatFitsMs) ?? 0
      dropCapLayouts = try c.decodeIfPresent(Int.self, forKey: .dropCapLayouts) ?? 0
      typesetCalls = try c.decodeIfPresent(Int.self, forKey: .typesetCalls) ?? 0
      maxTypesetMs = try c.decodeIfPresent(Double.self, forKey: .maxTypesetMs) ?? 0
      mainThreadStoreCommits =
        try c.decodeIfPresent(Int.self, forKey: .mainThreadStoreCommits) ?? 0
      backgroundStoreCommits =
        try c.decodeIfPresent(Int.self, forKey: .backgroundStoreCommits) ?? 0
      slowMainThreadCommits = try c.decodeIfPresent(Int.self, forKey: .slowMainThreadCommits) ?? 0
      maxMainThreadCommitMs =
        try c.decodeIfPresent(Double.self, forKey: .maxMainThreadCommitMs) ?? 0
      totalScrollFrames = try c.decodeIfPresent(Int.self, forKey: .totalScrollFrames) ?? 0
      totalHitchedFrames = try c.decodeIfPresent(Int.self, forKey: .totalHitchedFrames) ?? 0
      totalHitchMs = try c.decodeIfPresent(Double.self, forKey: .totalHitchMs) ?? 0
      totalScrollMs = try c.decodeIfPresent(Double.self, forKey: .totalScrollMs) ?? 0
      worstFrameMs = try c.decodeIfPresent(Double.self, forKey: .worstFrameMs) ?? 0
      recentScrollSessions =
        try c.decodeIfPresent([ScrollSessionSummary].self, forKey: .recentScrollSessions) ?? []
    }
  }

  struct MetricKitSummary: Codable, Equatable, Sendable {
    var receivedAt: Date?
    var scrollHitchTimeRatio: Double?
    var peakMemoryMB: Double?
    var backgroundMemoryLimitExits: Int = 0
    var backgroundMemoryPressureExits: Int = 0
    var backgroundNormalExits: Int = 0
    var backgroundAbnormalExits: Int = 0
    var backgroundLockedFileExits: Int = 0
    var foregroundMemoryLimitExits: Int = 0
    var hangDiagnosticCount: Int = 0
    var crashDiagnosticCount: Int = 0
    var cpuExceptionCount: Int = 0
  }

  struct PreviousRunSummary: Codable, Equatable, Sendable {
    let launchID: String
    let endedWithReaderOpen: Bool
    let hadMemoryWarning: Bool
    let webContentKills: Int
    let lastParagraphIndex: Int?
    let lastParagraphCount: Int?
    let backgroundedAt: Date?
    let secondsInBackground: Int?
    let lastMemoryMB: Double
  }

  struct PersistedState: Codable, Equatable, Sendable {
    var launchID: String = ""
    var readerOpen: Bool = false
    var currentParagraphIndex: Int?
    var currentParagraphCount: Int?
    var lastBackgroundAt: Date?
    var hadMemoryWarning: Bool = false
    var webContentKills: Int = 0
    var lastMemoryMB: Double = 0
    var previousRun: PreviousRunSummary?
    var metrics: ReaderMetrics = ReaderMetrics()
    var metricKit: MetricKitSummary = MetricKitSummary()
    var breadcrumbs: [Breadcrumb] = []
  }

  struct Report: Codable, Equatable, Sendable {
    let generatedAt: Date
    let appVersion: String
    let buildNumber: String
    let systemVersion: String
    let deviceModel: String
    let launchID: String
    let currentMemoryMB: Double
    let readerOpen: Bool
    let memoryWarningsThisLaunch: Int
    let webContentKillsThisLaunch: Int
    let previousRun: PreviousRunSummary?
    let metrics: ReaderMetrics
    let metricKit: MetricKitSummary
    let breadcrumbs: [Breadcrumb]
  }

  private struct ActiveScroll {
    let startedAt: Date
    let paragraphCount: Int
    let startBodyEvaluations: Int
    let startGeometryCallbacks: Int
    let startPassageRebuilds: Int
    let signpostState: OSSignpostIntervalState
  }

  private static let maxBreadcrumbs = 120
  private static let maxScrollSessions = 20
  private static let slowLayoutThresholdMs = 4.0
  private static let slowCommitThresholdMs = 16.0

  private let lock = NSLock()
  private let fileURL: URL
  private let launchID: String
  private let endpoint: URL?
  private var started = false
  private var scrolling = false
  private var activeScroll: ActiveScroll?
  private var metrics = ReaderMetrics()
  private var persisted: PersistedState
  private var memoryWarningsThisLaunch = 0
  private var webContentKillsThisLaunch = 0

  init(
    directory: URL = .applicationSupportDirectory,
    launchID: String = String(UUID().uuidString.prefix(8)),
    endpoint: URL? = ReaderDiagnostics.configuredEndpoint(),
    subscribeMetricKit: Bool = false
  ) {
    self.fileURL = directory.appending(path: "ReaderDiagnostics.json")
    self.launchID = launchID
    self.endpoint = endpoint
    self.persisted = Self.loadPersisted(from: fileURL)
    super.init()
    if subscribeMetricKit {
      MXMetricManager.shared.add(self)
    }
  }

  private static func configuredEndpoint() -> URL? {
    guard let raw = Bundle.main.object(forInfoDictionaryKey: "DiagnosticsEndpoint") as? String,
      !raw.isEmpty,
      let url = URL(string: raw),
      let scheme = url.scheme?.lowercased(),
      scheme == "http" || scheme == "https"
    else { return nil }
    return url
  }

  func start() {
    let shouldSubscribe: Bool = lock.withLock {
      guard !started else { return false }
      started = true
      let now = Date()
      let mem = Self.currentMemoryMB()
      if !persisted.launchID.isEmpty, persisted.launchID != launchID {
        let elapsed = persisted.lastBackgroundAt.map { max(0, Int(now.timeIntervalSince($0))) }
        persisted.previousRun = PreviousRunSummary(
          launchID: persisted.launchID,
          endedWithReaderOpen: persisted.readerOpen,
          hadMemoryWarning: persisted.hadMemoryWarning,
          webContentKills: persisted.webContentKills,
          lastParagraphIndex: persisted.currentParagraphIndex,
          lastParagraphCount: persisted.currentParagraphCount,
          backgroundedAt: persisted.lastBackgroundAt,
          secondsInBackground: elapsed,
          lastMemoryMB: persisted.lastMemoryMB)
      }
      persisted.launchID = launchID
      persisted.readerOpen = false
      persisted.currentParagraphIndex = nil
      persisted.currentParagraphCount = nil
      persisted.lastBackgroundAt = nil
      persisted.hadMemoryWarning = false
      persisted.webContentKills = 0
      persisted.lastMemoryMB = mem
      appendBreadcrumbLocked(
        event: "app_launch",
        detail: previousRunDetailLocked(),
        memoryMB: mem,
        at: now)
      saveLocked()
      return true
    }
    if shouldSubscribe {
      #if !targetEnvironment(simulator)
        MXMetricManager.shared.add(self)
      #endif
    }
    Self.signposter.emitEvent("app_launch")
    shipAsync(trigger: "app_launch")
  }

  // MARK: - Lifecycle & state-loss tracking

  func recordScenePhase(_ phase: String, now: Date = .now) {
    let mem = Self.currentMemoryMB()
    lock.withLock {
      persisted.lastMemoryMB = mem
      if phase == "background" {
        persisted.lastBackgroundAt = now
      } else if phase == "active" {
        if let backgrounded = persisted.lastBackgroundAt {
          let seconds = max(0, Int(now.timeIntervalSince(backgrounded)))
          appendBreadcrumbLocked(
            event: "scene_\(phase)",
            detail: "away=\(seconds)s readerOpen=\(persisted.readerOpen)",
            memoryMB: mem,
            at: now)
          persisted.lastBackgroundAt = nil
          saveLocked()
          return
        }
      }
      appendBreadcrumbLocked(
        event: "scene_\(phase)",
        detail: "readerOpen=\(persisted.readerOpen) place=\(persisted.currentParagraphIndex.map(String.init) ?? "none")",
        memoryMB: mem,
        at: now)
      saveLocked()
    }
    Self.signposter.emitEvent("scene_phase")
    if phase == "background" || phase == "active" {
      shipAsync(trigger: "scene_\(phase)")
    }
  }

  func recordReaderOpened(paragraphIndex: Int, paragraphCount: Int, savedPosition: Int, now: Date = .now) {
    let mem = Self.currentMemoryMB()
    lock.withLock {
      persisted.readerOpen = true
      persisted.currentParagraphIndex = paragraphIndex
      persisted.currentParagraphCount = paragraphCount
      persisted.lastMemoryMB = mem
      appendBreadcrumbLocked(
        event: "reader_open",
        detail: "start=\(paragraphIndex) saved=\(savedPosition) count=\(paragraphCount)",
        memoryMB: mem,
        at: now)
      saveLocked()
    }
    Self.signposter.emitEvent("reader_open")
  }

  func recordReaderRemember(moved: Bool, place: Int, savedPosition: Int, scrolling: Bool, now: Date = .now) {
    let mem = Self.currentMemoryMB()
    lock.withLock {
      persisted.currentParagraphIndex = savedPosition
      persisted.lastMemoryMB = mem
      appendBreadcrumbLocked(
        event: "reader_remember",
        detail: "moved=\(moved) place=\(place) saved=\(savedPosition) scrolling=\(scrolling)",
        memoryMB: mem,
        at: now)
      saveLocked()
    }
  }

  func recordReaderClosed(paragraphIndex: Int, paragraphCount: Int, now: Date = .now) {
    let mem = Self.currentMemoryMB()
    lock.withLock {
      persisted.readerOpen = false
      persisted.currentParagraphIndex = paragraphIndex
      persisted.currentParagraphCount = paragraphCount
      persisted.lastMemoryMB = mem
      appendBreadcrumbLocked(
        event: "reader_close",
        detail: "place=\(paragraphIndex)/\(paragraphCount)",
        memoryMB: mem,
        at: now)
      saveLocked()
    }
    Self.signposter.emitEvent("reader_close")
  }

  func recordMemoryWarning(now: Date = .now) {
    let mem = Self.currentMemoryMB()
    lock.withLock {
      memoryWarningsThisLaunch += 1
      persisted.hadMemoryWarning = true
      persisted.lastMemoryMB = mem
      appendBreadcrumbLocked(
        event: "memory_warning",
        detail: "count=\(memoryWarningsThisLaunch) readerOpen=\(persisted.readerOpen)",
        memoryMB: mem,
        at: now)
      saveLocked()
    }
    Self.log.warning("Memory warning at \(mem, format: .fixed(precision: 1), privacy: .public) MB")
    Self.signposter.emitEvent("memory_warning")
    shipAsync(trigger: "memory_warning")
  }

  func recordWebContentTerminated(now: Date = .now) {
    let mem = Self.currentMemoryMB()
    lock.withLock {
      webContentKillsThisLaunch += 1
      persisted.webContentKills += 1
      persisted.lastMemoryMB = mem
      appendBreadcrumbLocked(
        event: "web_content_terminated",
        detail: "count=\(webContentKillsThisLaunch) readerOpen=\(persisted.readerOpen)",
        memoryMB: mem,
        at: now)
      saveLocked()
    }
    Self.log.warning("WKWebView WebContent process terminated")
    Self.signposter.emitEvent("web_content_terminated")
    shipAsync(trigger: "web_content_terminated")
  }

  func recordAccountReset(dismissedReader: Bool, signedOut: Bool, now: Date = .now) {
    let mem = Self.currentMemoryMB()
    lock.withLock {
      if dismissedReader { persisted.readerOpen = false }
      persisted.lastMemoryMB = mem
      appendBreadcrumbLocked(
        event: "account_reset",
        detail: "dismissedReader=\(dismissedReader) signedOut=\(signedOut)",
        memoryMB: mem,
        at: now)
      saveLocked()
    }
    Self.signposter.emitEvent("account_reset")
    shipAsync(trigger: "account_reset")
  }

  func recordSceneRestored(paragraphIndex: Int, paragraphCount: Int, now: Date = .now) {
    let mem = Self.currentMemoryMB()
    lock.withLock {
      persisted.readerOpen = true
      persisted.currentParagraphIndex = paragraphIndex
      persisted.currentParagraphCount = paragraphCount
      persisted.lastMemoryMB = mem
      appendBreadcrumbLocked(
        event: "scene_restored",
        detail: "place=\(paragraphIndex)/\(paragraphCount)",
        memoryMB: mem,
        at: now)
      saveLocked()
    }
    Self.signposter.emitEvent("scene_restored")
    shipAsync(trigger: "scene_restored")
  }

  // MARK: - Reader render & scroll counters (non-reactive, safe inside View.body)

  func recordReaderBodyEvaluation() {
    lock.withLock {
      metrics.bodyEvaluations += 1
      if scrolling { metrics.bodyEvaluationsDuringScroll += 1 }
    }
  }

  func recordVisibleCellsUpdate() {
    lock.withLock { metrics.visibleCellsCallbacks += 1 }
  }

  func recordOnScreenUpdate() {
    lock.withLock { metrics.onScreenCallbacks += 1 }
  }

  func recordLineAtFocusUpdate() {
    lock.withLock { metrics.lineAtFocusCallbacks += 1 }
  }

  func recordTopPositionUpdate() {
    lock.withLock { metrics.topPositionCallbacks += 1 }
  }

  func recordPassageUpdate(rebuilt: Bool, durationMs: Double = 0) {
    lock.withLock {
      metrics.passageUpdates += 1
      if rebuilt {
        metrics.passageRebuilds += 1
        if durationMs > metrics.maxPassageRebuildMs { metrics.maxPassageRebuildMs = durationMs }
      }
    }
  }

  func recordPassageCreate(reused: Bool, durationMs: Double) {
    lock.withLock {
      if reused { metrics.passageReused += 1 } else { metrics.passageCreated += 1 }
      if durationMs > metrics.maxPassageCreateMs { metrics.maxPassageCreateMs = durationMs }
    }
  }

  func recordSizeThatFits(durationMs: Double, dropCap: Bool) {
    lock.withLock {
      metrics.sizeThatFitsCalls += 1
      if dropCap { metrics.dropCapLayouts += 1 }
      if durationMs >= Self.slowLayoutThresholdMs { metrics.slowSizeThatFitsCalls += 1 }
      if durationMs > metrics.maxSizeThatFitsMs { metrics.maxSizeThatFitsMs = durationMs }
    }
  }

  func recordTypeset(durationMs: Double) {
    lock.withLock {
      metrics.typesetCalls += 1
      if durationMs > metrics.maxTypesetMs { metrics.maxTypesetMs = durationMs }
    }
  }

  func recordStoreCommit(durationMs: Double, onMainThread: Bool) {
    lock.withLock {
      if onMainThread {
        metrics.mainThreadStoreCommits += 1
        if durationMs >= Self.slowCommitThresholdMs { metrics.slowMainThreadCommits += 1 }
        if durationMs > metrics.maxMainThreadCommitMs { metrics.maxMainThreadCommitMs = durationMs }
      } else {
        metrics.backgroundStoreCommits += 1
      }
    }
    if onMainThread && durationMs >= Self.slowCommitThresholdMs {
      Self.log.notice(
        "Slow main-thread StoryStore commit: \(durationMs, format: .fixed(precision: 1), privacy: .public) ms"
      )
    }
  }

  func beginScrollSession(paragraphCount: Int, now: Date = .now) {
    let state = Self.signposter.beginInterval("reader_scroll")
    lock.withLock {
      scrolling = true
      let geom =
        metrics.visibleCellsCallbacks + metrics.onScreenCallbacks + metrics.lineAtFocusCallbacks
        + metrics.topPositionCallbacks
      activeScroll = ActiveScroll(
        startedAt: now,
        paragraphCount: paragraphCount,
        startBodyEvaluations: metrics.bodyEvaluations,
        startGeometryCallbacks: geom,
        startPassageRebuilds: metrics.passageRebuilds,
        signpostState: state)
    }
  }

  func endScrollSession(
    frames: Int, hitchedFrames: Int, hitchMs: Double, worstFrameMs: Double, now: Date = .now
  ) {
    let finished: ActiveScroll? = lock.withLock {
      scrolling = false
      let current = activeScroll
      activeScroll = nil
      guard let current else { return nil }
      let durationMs = max(0, now.timeIntervalSince(current.startedAt) * 1000.0)
      let geom =
        metrics.visibleCellsCallbacks + metrics.onScreenCallbacks + metrics.lineAtFocusCallbacks
        + metrics.topPositionCallbacks
      let summary = ScrollSessionSummary(
        timestamp: now,
        durationMs: durationMs,
        frames: frames,
        hitchedFrames: hitchedFrames,
        hitchMs: hitchMs,
        worstFrameMs: worstFrameMs,
        bodyEvaluations: max(0, metrics.bodyEvaluations - current.startBodyEvaluations),
        geometryCallbacks: max(0, geom - current.startGeometryCallbacks),
        passageRebuilds: max(0, metrics.passageRebuilds - current.startPassageRebuilds),
        paragraphCount: current.paragraphCount)
      metrics.totalScrollFrames += frames
      metrics.totalHitchedFrames += hitchedFrames
      metrics.totalHitchMs += hitchMs
      metrics.totalScrollMs += durationMs
      if worstFrameMs > metrics.worstFrameMs { metrics.worstFrameMs = worstFrameMs }
      metrics.recentScrollSessions.insert(summary, at: 0)
      if metrics.recentScrollSessions.count > Self.maxScrollSessions {
        metrics.recentScrollSessions.removeLast(
          metrics.recentScrollSessions.count - Self.maxScrollSessions)
      }
      saveLocked()
      return current
    }
    if let finished {
      Self.signposter.endInterval("reader_scroll", finished.signpostState)
      shipAsync(trigger: "scroll_session")
    }
  }

  // MARK: - Snapshot, Export, Reset

  func snapshot(now: Date = .now) -> Report {
    let mem = Self.currentMemoryMB()
    return lock.withLock {
      let info = Bundle.main.infoDictionary
      let version = info?["CFBundleShortVersionString"] as? String ?? "—"
      let build = info?["CFBundleVersion"] as? String ?? "—"
      return Report(
        generatedAt: now,
        appVersion: version,
        buildNumber: build,
        systemVersion: Self.osVersionString(),
        deviceModel: Self.hardwareModel(),
        launchID: launchID,
        currentMemoryMB: mem,
        readerOpen: persisted.readerOpen,
        memoryWarningsThisLaunch: memoryWarningsThisLaunch,
        webContentKillsThisLaunch: webContentKillsThisLaunch,
        previousRun: persisted.previousRun,
        metrics: metrics,
        metricKit: persisted.metricKit,
        breadcrumbs: persisted.breadcrumbs)
    }
  }

  func exportJSON(now: Date = .now) -> String {
    let encoder = JSONEncoder()
    encoder.outputFormatting = [.prettyPrinted, .sortedKeys]
    encoder.dateEncodingStrategy = .iso8601
    guard let data = try? encoder.encode(snapshot(now: now)),
      let text = String(data: data, encoding: .utf8)
    else { return "{}" }
    return text
  }

  func clear() {
    let mem = Self.currentMemoryMB()
    lock.withLock {
      metrics = ReaderMetrics()
      memoryWarningsThisLaunch = 0
      webContentKillsThisLaunch = 0
      persisted.hadMemoryWarning = false
      persisted.webContentKills = 0
      persisted.lastBackgroundAt = nil
      persisted.lastMemoryMB = mem
      if !persisted.readerOpen {
        persisted.currentParagraphIndex = nil
        persisted.currentParagraphCount = nil
      }
      persisted.previousRun = nil
      persisted.breadcrumbs = []
      persisted.metricKit = MetricKitSummary()
      saveLocked()
    }
  }

  // MARK: - MetricKit ingestion (pure helper + delegate)

  func ingestMetricKit(
    scrollHitchTimeRatio: Double?,
    peakMemoryMB: Double?,
    backgroundMemoryLimitExits: Int,
    backgroundMemoryPressureExits: Int,
    backgroundNormalExits: Int,
    backgroundAbnormalExits: Int,
    backgroundLockedFileExits: Int,
    foregroundMemoryLimitExits: Int,
    at now: Date = .now
  ) {
    lock.withLock {
      var mk = persisted.metricKit
      mk.receivedAt = now
      if let scrollHitchTimeRatio { mk.scrollHitchTimeRatio = scrollHitchTimeRatio }
      if let peakMemoryMB { mk.peakMemoryMB = peakMemoryMB }
      mk.backgroundMemoryLimitExits += backgroundMemoryLimitExits
      mk.backgroundMemoryPressureExits += backgroundMemoryPressureExits
      mk.backgroundNormalExits += backgroundNormalExits
      mk.backgroundAbnormalExits += backgroundAbnormalExits
      mk.backgroundLockedFileExits += backgroundLockedFileExits
      mk.foregroundMemoryLimitExits += foregroundMemoryLimitExits
      persisted.metricKit = mk
      appendBreadcrumbLocked(
        event: "metrickit_metrics",
        detail: "jetsam=\(backgroundMemoryLimitExits) pressure=\(backgroundMemoryPressureExits)",
        memoryMB: Self.currentMemoryMB(),
        at: now)
      saveLocked()
    }
  }

  func ingestMetricKitDiagnostics(hangs: Int, crashes: Int, cpuExceptions: Int, at now: Date = .now) {
    lock.withLock {
      var mk = persisted.metricKit
      mk.receivedAt = now
      mk.hangDiagnosticCount += hangs
      mk.crashDiagnosticCount += crashes
      mk.cpuExceptionCount += cpuExceptions
      persisted.metricKit = mk
      appendBreadcrumbLocked(
        event: "metrickit_diagnostics",
        detail: "hangs=\(hangs) crashes=\(crashes) cpu=\(cpuExceptions)",
        memoryMB: Self.currentMemoryMB(),
        at: now)
      saveLocked()
    }
  }

  // MARK: - Helpers

  private func previousRunDetailLocked() -> String {
    guard let prev = persisted.previousRun else { return "first_recorded_launch" }
    let away = prev.secondsInBackground.map { "\($0)s" } ?? "unknown"
    return
      "prevReaderOpen=\(prev.endedWithReaderOpen) prevAway=\(away) prevMemWarn=\(prev.hadMemoryWarning) prevWebKills=\(prev.webContentKills)"
  }

  private func appendBreadcrumbLocked(event: String, detail: String, memoryMB: Double, at now: Date) {
    persisted.breadcrumbs.insert(
      Breadcrumb(
        id: UUID(), timestamp: now, launchID: launchID, event: event, detail: detail,
        memoryMB: (memoryMB * 10).rounded() / 10),
      at: 0)
    if persisted.breadcrumbs.count > Self.maxBreadcrumbs {
      persisted.breadcrumbs.removeLast(persisted.breadcrumbs.count - Self.maxBreadcrumbs)
    }
  }

  private func saveLocked() {
    persisted.metrics = metrics
    do {
      let directory = fileURL.deletingLastPathComponent()
      try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
      let data = try JSONEncoder().encode(persisted)
      try data.write(to: fileURL, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
      var copy = fileURL
      var values = URLResourceValues()
      values.isExcludedFromBackup = true
      try? copy.setResourceValues(values)
    } catch {
      Self.log.error("Failed to save diagnostics: \(error.localizedDescription, privacy: .public)")
    }
  }

  private func shipAsync(trigger: String) {
    guard let endpoint else { return }
    let report = snapshot()
    let encoder = JSONEncoder()
    encoder.dateEncodingStrategy = .iso8601
    guard let body = try? encoder.encode(report) else { return }
    var request = URLRequest(url: endpoint)
    request.httpMethod = "POST"
    request.timeoutInterval = 3
    request.setValue("application/json", forHTTPHeaderField: "Content-Type")
    request.setValue(trigger, forHTTPHeaderField: "X-Lyrid-Diagnostics-Trigger")
    request.httpBody = body
    URLSession.shared.dataTask(with: request) { _, _, _ in }.resume()
  }

  private static func loadPersisted(from url: URL) -> PersistedState {
    guard let data = try? Data(contentsOf: url),
      let decoded = try? JSONDecoder().decode(PersistedState.self, from: data)
    else { return PersistedState() }
    return decoded
  }

  static func currentMemoryMB() -> Double {
    var info = task_vm_info_data_t()
    var count = mach_msg_type_number_t(MemoryLayout<task_vm_info_data_t>.size) / 4
    let result = withUnsafeMutablePointer(to: &info) { pointer in
      pointer.withMemoryRebound(to: integer_t.self, capacity: Int(count)) { rebound in
        task_info(mach_task_self_, task_flavor_t(TASK_VM_INFO), rebound, &count)
      }
    }
    guard result == KERN_SUCCESS else { return 0 }
    return Double(info.phys_footprint) / 1_048_576.0
  }

  private static func osVersionString() -> String {
    let v = ProcessInfo.processInfo.operatingSystemVersion
    return "\(v.majorVersion).\(v.minorVersion).\(v.patchVersion)"
  }

  private static func hardwareModel() -> String {
    var size = 0
    sysctlbyname("hw.machine", nil, &size, nil, 0)
    guard size > 0 else { return "iOS" }
    var machine = [CChar](repeating: 0, count: size)
    sysctlbyname("hw.machine", &machine, &size, nil, 0)
    return String(cString: machine)
  }
}

extension ReaderDiagnostics: MXMetricManagerSubscriber {
  func didReceive(_ payloads: [MXMetricPayload]) {
    for payload in payloads {
      let hitchRatio = payload.animationMetrics?.scrollHitchTimeRatio.value
      let peakMemoryMB = payload.memoryMetrics?.peakMemoryUsage.converted(to: .megabytes).value
      let bg = payload.applicationExitMetrics?.backgroundExitData
      let fg = payload.applicationExitMetrics?.foregroundExitData
      ingestMetricKit(
        scrollHitchTimeRatio: hitchRatio,
        peakMemoryMB: peakMemoryMB,
        backgroundMemoryLimitExits: bg?.cumulativeMemoryResourceLimitExitCount ?? 0,
        backgroundMemoryPressureExits: bg?.cumulativeMemoryPressureExitCount ?? 0,
        backgroundNormalExits: bg?.cumulativeNormalAppExitCount ?? 0,
        backgroundAbnormalExits: bg?.cumulativeAbnormalExitCount ?? 0,
        backgroundLockedFileExits: bg?.cumulativeSuspendedWithLockedFileExitCount ?? 0,
        foregroundMemoryLimitExits: fg?.cumulativeMemoryResourceLimitExitCount ?? 0)
    }
  }

  func didReceive(_ payloads: [MXDiagnosticPayload]) {
    for payload in payloads {
      ingestMetricKitDiagnostics(
        hangs: payload.hangDiagnostics?.count ?? 0,
        crashes: payload.crashDiagnostics?.count ?? 0,
        cpuExceptions: payload.cpuExceptionDiagnostics?.count ?? 0)
    }
  }
}

/// Samples frame intervals via CADisplayLink strictly while Reader is actively scrolling.
@MainActor final class ScrollFrameSampler: NSObject {
  private var link: CADisplayLink?
  private var lastTimestamp: CFTimeInterval?
  private var frames = 0
  private var hitchedFrames = 0
  private var hitchMs = 0.0
  private var worstFrameMs = 0.0

  var isRunning: Bool { link != nil }

  func start() {
    guard link == nil else { return }
    lastTimestamp = nil
    frames = 0
    hitchedFrames = 0
    hitchMs = 0
    worstFrameMs = 0
    let displayLink = CADisplayLink(target: self, selector: #selector(tick(_:)))
    displayLink.add(to: .main, forMode: .common)
    link = displayLink
  }

  func stop() -> (frames: Int, hitchedFrames: Int, hitchMs: Double, worstFrameMs: Double) {
    link?.invalidate()
    link = nil
    lastTimestamp = nil
    return (frames, hitchedFrames, hitchMs, worstFrameMs)
  }

  @objc private func tick(_ link: CADisplayLink) {
    defer { lastTimestamp = link.timestamp }
    guard let previous = lastTimestamp else { return }
    let deltaMs = max(0, (link.timestamp - previous) * 1000.0)
    let nominalMs = max(4.0, (link.targetTimestamp - link.timestamp) * 1000.0)
    frames += 1
    if deltaMs > worstFrameMs { worstFrameMs = deltaMs }
    if deltaMs > nominalMs * 1.5 {
      hitchedFrames += 1
      hitchMs += max(0, deltaMs - nominalMs)
    }
  }
}
