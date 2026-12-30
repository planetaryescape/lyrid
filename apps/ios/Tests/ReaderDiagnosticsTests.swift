import XCTest

@testable import Marginalia

final class ReaderDiagnosticsTests: XCTestCase {
  private func tempDirectory() throws -> URL {
    let url = FileManager.default.temporaryDirectory.appending(path: "diag-\(UUID().uuidString)")
    try FileManager.default.createDirectory(at: url, withIntermediateDirectories: true)
    addTeardownBlock { try? FileManager.default.removeItem(at: url) }
    return url
  }

  func testDetectsBackgroundExitWhileReaderWasOpenAcrossLaunches() throws {
    let dir = try tempDirectory()
    let t0 = Date(timeIntervalSince1970: 1_700_000_000)

    let firstRun = ReaderDiagnostics(directory: dir, launchID: "run-1")
    firstRun.start()
    firstRun.recordReaderOpened(paragraphIndex: 12, paragraphCount: 40, savedPosition: 12, now: t0)
    firstRun.recordReaderRemember(
      moved: true, place: 18, savedPosition: 18, scrolling: false, now: t0.addingTimeInterval(30))
    firstRun.recordMemoryWarning(now: t0.addingTimeInterval(40))
    firstRun.recordWebContentTerminated(now: t0.addingTimeInterval(45))
    firstRun.recordScenePhase("background", now: t0.addingTimeInterval(50))

    // Simulate OS jetsam: new process launch starts without recordReaderClosed ever firing.
    let secondRun = ReaderDiagnostics(directory: dir, launchID: "run-2")
    secondRun.start()
    let report = secondRun.snapshot(now: t0.addingTimeInterval(230))

    let previous = try XCTUnwrap(report.previousRun)
    XCTAssertEqual(previous.launchID, "run-1")
    XCTAssertTrue(previous.endedWithReaderOpen)
    XCTAssertTrue(previous.hadMemoryWarning)
    XCTAssertEqual(previous.webContentKills, 1)
    XCTAssertEqual(previous.lastParagraphIndex, 18)
    XCTAssertEqual(previous.lastParagraphCount, 40)
    XCTAssertNotNil(previous.backgroundedAt)
    XCTAssertFalse(report.readerOpen)
    XCTAssertTrue(report.breadcrumbs.contains { $0.event == "app_launch" && $0.launchID == "run-2" })
    XCTAssertTrue(report.breadcrumbs.contains { $0.event == "memory_warning" })
    XCTAssertTrue(report.breadcrumbs.contains { $0.event == "web_content_terminated" })
  }

  func testClearForgetsLifecycleEvidenceButKeepsAnOpenReader() throws {
    let dir = try tempDirectory()
    let t0 = Date(timeIntervalSince1970: 1_700_000_000)

    let closed = ReaderDiagnostics(directory: dir, launchID: "closed-1")
    closed.start()
    closed.recordReaderOpened(paragraphIndex: 7, paragraphCount: 30, savedPosition: 7, now: t0)
    closed.recordMemoryWarning(now: t0.addingTimeInterval(5))
    closed.recordWebContentTerminated(now: t0.addingTimeInterval(6))
    closed.recordReaderClosed(paragraphIndex: 9, paragraphCount: 30, now: t0.addingTimeInterval(7))
    closed.recordScenePhase("background", now: t0.addingTimeInterval(8))
    closed.clear()

    let afterClosed = ReaderDiagnostics(directory: dir, launchID: "closed-2")
    afterClosed.start()
    let previous = try XCTUnwrap(afterClosed.snapshot().previousRun)
    XCTAssertFalse(previous.endedWithReaderOpen)
    XCTAssertFalse(previous.hadMemoryWarning)
    XCTAssertEqual(previous.webContentKills, 0)
    XCTAssertNil(previous.lastParagraphIndex)
    XCTAssertNil(previous.lastParagraphCount)
    XCTAssertNil(previous.backgroundedAt)
    let launch = try XCTUnwrap(
      afterClosed.snapshot().breadcrumbs.first { $0.event == "app_launch" })
    XCTAssertTrue(launch.detail.contains("prevMemWarn=false"))
    XCTAssertTrue(launch.detail.contains("prevWebKills=0"))

    afterClosed.recordReaderOpened(
      paragraphIndex: 12, paragraphCount: 30, savedPosition: 12, now: t0)
    afterClosed.recordMemoryWarning(now: t0.addingTimeInterval(5))
    afterClosed.clear()

    let afterOpen = ReaderDiagnostics(directory: dir, launchID: "closed-3")
    afterOpen.start()
    let killed = try XCTUnwrap(afterOpen.snapshot().previousRun)
    XCTAssertTrue(killed.endedWithReaderOpen)
    XCTAssertEqual(killed.lastParagraphIndex, 12)
    XCTAssertFalse(killed.hadMemoryWarning)
  }

  @MainActor func testEndingAScrollStopsTheSamplerAndSessionOnce() {
    let diagnostics = ReaderDiagnostics.shared
    diagnostics.clear()
    let state = ReaderScrollState()
    XCTAssertFalse(state.endScrolling())

    state.scrolling = true
    state.sampler.start()
    diagnostics.beginScrollSession(paragraphCount: 3)
    XCTAssertTrue(state.endScrolling())
    XCTAssertFalse(state.scrolling)
    XCTAssertFalse(state.sampler.isRunning)
    XCTAssertFalse(state.endScrolling())

    diagnostics.recordReaderBodyEvaluation()
    XCTAssertEqual(diagnostics.snapshot().metrics.bodyEvaluationsDuringScroll, 0)
    diagnostics.clear()
  }

  @MainActor func testVisibleCellsChangedDuringAScrollApplyWhenItEnds() {
    let state = ReaderScrollState()
    state.setVisibleCells(0..<4, at: 1)
    state.setVisibleCells(0..<2, at: 5)
    XCTAssertEqual(state.visibleCells, [1: 0..<4, 5: 0..<2])

    state.scrolling = true
    state.setVisibleCells(2..<6, at: 1)
    state.setVisibleCells(0..<3, at: 2)
    state.setVisibleCells(0..<0, at: 5)
    state.setVisibleCells(1..<2, at: 9)
    state.forgetVisibleCells(at: 9)
    XCTAssertEqual(state.visibleCells, [1: 0..<4, 5: 0..<2])

    state.scrolling = false
    XCTAssertEqual(state.visibleCells, [1: 2..<6, 2: 0..<3])

    state.setVisibleCells(3..<6, at: 1)
    XCTAssertEqual(state.visibleCells[1], 3..<6)
  }

  func testTracksScrollPerformanceMetricsAndSessionDeltas() throws {
    let dir = try tempDirectory()
    let diagnostics = ReaderDiagnostics(directory: dir, launchID: "scroll-run")
    diagnostics.start()

    let start = Date(timeIntervalSince1970: 1_700_001_000)
    diagnostics.recordReaderBodyEvaluation()
    diagnostics.beginScrollSession(paragraphCount: 55, now: start)
    for _ in 0..<6 { diagnostics.recordReaderBodyEvaluation() }
    for _ in 0..<10 { diagnostics.recordVisibleCellsUpdate() }
    for _ in 0..<4 { diagnostics.recordOnScreenUpdate() }
    diagnostics.recordLineAtFocusUpdate()
    diagnostics.recordTopPositionUpdate()
    diagnostics.recordPassageUpdate(rebuilt: true)
    diagnostics.recordPassageUpdate(rebuilt: false)
    diagnostics.recordSizeThatFits(durationMs: 2.0, dropCap: false)
    diagnostics.recordSizeThatFits(durationMs: 7.5, dropCap: true)
    diagnostics.recordTypeset(durationMs: 1.8)
    diagnostics.recordStoreCommit(durationMs: 22.4, onMainThread: true)
    diagnostics.recordStoreCommit(durationMs: 5.0, onMainThread: false)
    diagnostics.endScrollSession(
      frames: 120, hitchedFrames: 4, hitchMs: 48.0, worstFrameMs: 34.5,
      now: start.addingTimeInterval(2.0))

    let report = diagnostics.snapshot(now: start.addingTimeInterval(2.5))
    XCTAssertEqual(report.metrics.bodyEvaluations, 7)
    XCTAssertEqual(report.metrics.bodyEvaluationsDuringScroll, 6)
    XCTAssertEqual(report.metrics.visibleCellsCallbacks, 10)
    XCTAssertEqual(report.metrics.onScreenCallbacks, 4)
    XCTAssertEqual(report.metrics.lineAtFocusCallbacks, 1)
    XCTAssertEqual(report.metrics.topPositionCallbacks, 1)
    XCTAssertEqual(report.metrics.passageUpdates, 2)
    XCTAssertEqual(report.metrics.passageRebuilds, 1)
    XCTAssertEqual(report.metrics.sizeThatFitsCalls, 2)
    XCTAssertEqual(report.metrics.slowSizeThatFitsCalls, 1)
    XCTAssertEqual(report.metrics.dropCapLayouts, 1)
    XCTAssertEqual(report.metrics.maxSizeThatFitsMs, 7.5, accuracy: 0.01)
    XCTAssertEqual(report.metrics.mainThreadStoreCommits, 1)
    XCTAssertEqual(report.metrics.backgroundStoreCommits, 1)
    XCTAssertEqual(report.metrics.slowMainThreadCommits, 1)
    XCTAssertEqual(report.metrics.maxMainThreadCommitMs, 22.4, accuracy: 0.01)
    XCTAssertEqual(report.metrics.hitchMsPerSecond, 24.0, accuracy: 0.1)

    let session = try XCTUnwrap(report.metrics.recentScrollSessions.first)
    XCTAssertEqual(session.bodyEvaluations, 6)
    XCTAssertEqual(session.geometryCallbacks, 16)
    XCTAssertEqual(session.passageRebuilds, 1)
    XCTAssertEqual(session.paragraphCount, 55)
    XCTAssertEqual(session.hitchMsPerSecond, 24.0, accuracy: 0.1)

    let json = diagnostics.exportJSON(now: start.addingTimeInterval(2.5))
    let decoder = JSONDecoder()
    decoder.dateDecodingStrategy = .iso8601
    let decoded = try decoder.decode(ReaderDiagnostics.Report.self, from: Data(json.utf8))
    XCTAssertEqual(decoded.launchID, "scroll-run")
    XCTAssertEqual(decoded.metrics, report.metrics)

    diagnostics.clear()
    let cleared = diagnostics.snapshot()
    XCTAssertEqual(cleared.metrics.bodyEvaluations, 0)
    XCTAssertTrue(cleared.breadcrumbs.isEmpty)
    XCTAssertNil(cleared.previousRun)
  }

  func testPersistsMetricKitPayloadsAcrossRestarts() throws {
    let dir = try tempDirectory()
    let t0 = Date(timeIntervalSince1970: 1_700_002_000)

    let first = ReaderDiagnostics(directory: dir, launchID: "mk-1")
    first.start()
    first.ingestMetricKit(
      scrollHitchTimeRatio: 12.5,
      peakMemoryMB: 412.0,
      backgroundMemoryLimitExits: 3,
      backgroundMemoryPressureExits: 1,
      backgroundNormalExits: 2,
      backgroundAbnormalExits: 0,
      backgroundLockedFileExits: 0,
      foregroundMemoryLimitExits: 0,
      at: t0)
    first.ingestMetricKitDiagnostics(hangs: 2, crashes: 0, cpuExceptions: 1, at: t0)

    let second = ReaderDiagnostics(directory: dir, launchID: "mk-2")
    second.start()
    let mk = second.snapshot().metricKit
    XCTAssertEqual(mk.scrollHitchTimeRatio, 12.5)
    XCTAssertEqual(mk.peakMemoryMB, 412.0)
    XCTAssertEqual(mk.backgroundMemoryLimitExits, 3)
    XCTAssertEqual(mk.backgroundMemoryPressureExits, 1)
    XCTAssertEqual(mk.hangDiagnosticCount, 2)
    XCTAssertEqual(mk.cpuExceptionCount, 1)
  }

  func testEdgeSwipeBackThresholdsMatchNativeFeel() {
    XCTAssertFalse(EdgeSwipeBackModifier.shouldDismiss(translationX: 40, velocityX: 100, width: 390))
    XCTAssertTrue(EdgeSwipeBackModifier.shouldDismiss(translationX: 140, velocityX: 10, width: 390))
    XCTAssertTrue(EdgeSwipeBackModifier.shouldDismiss(translationX: 40, velocityX: 700, width: 390))
    XCTAssertFalse(EdgeSwipeBackModifier.shouldDismiss(translationX: 10, velocityX: 800, width: 390))
    XCTAssertFalse(EdgeSwipeBackModifier.shouldDismiss(translationX: 200, velocityX: 800, width: 0))
  }

  @MainActor func testReaderScrollStateTracksVisibilityAndCurrentLine() {
    let state = ReaderScrollState()
    XCTAssertNil(state.currentLine(follow: false))
    XCTAssertNil(state.inView)
    state.lineAtFocus = 8
    XCTAssertNil(state.currentLine(follow: false))
    XCTAssertEqual(state.currentLine(follow: true), 8)
    state.scrolling = true
    XCTAssertEqual(state.currentLine(follow: false), 8)
    state.onScreen = [4, 7, 5]
    XCTAssertEqual(state.inView, 4...7)
    state.scrollTo(id: 14)
    XCTAssertEqual(state.commandNonce, 1)
    XCTAssertEqual(state.pendingCommand, .id(14))
  }

  func testStoryIndexMatchesLinearProgressAndMinutesCalculations() {
    let longParagraph = String(repeating: "harbour ", count: 35)
    let story = Story(
      title: "Harbour",
      paragraphs: ["Short intro.", longParagraph, String(repeating: "tide ", count: 120)])
    let index = StoryIndex(story: story)
    XCTAssertEqual(index.paragraphCount, 3)
    XCTAssertEqual(index.firstLine, 1)
    XCTAssertEqual(index.rows, [[0], [1], [2]])
    for i in 0...story.paragraphs.count {
      XCTAssertEqual(index.share(before: i), story.share(before: i), accuracy: 0.0001)
      XCTAssertEqual(index.minutes(from: i), story.minutes(from: i))
    }
  }

  @MainActor func testPassageTextPoolReusesAndDrainsTextViews() {
    let pool = PassageTextPool.shared
    pool.drain()
    let first = pool.dequeue()
    XCTAssertFalse(first.reused)
    XCTAssertFalse(first.view.scrollsToTop)
    XCTAssertFalse(first.view.isScrollEnabled)
    first.view.textContainer.exclusionPaths = [
      UIBezierPath(rect: CGRect(x: 0, y: 0, width: 20, height: 20))
    ]
    let initial = UILabel()
    initial.tag = Typesetter.initialTag
    first.view.addSubview(initial)
    pool.enqueue(first.view)
    XCTAssertEqual(pool.idleCount, 1)
    let second = pool.dequeue()
    XCTAssertTrue(second.reused)
    XCTAssertTrue(second.view === first.view)
    XCTAssertNil(second.view.textLayoutManager)
    XCTAssertTrue(second.view.textContainer.exclusionPaths.isEmpty)
    XCTAssertNil(second.view.viewWithTag(Typesetter.initialTag))
    pool.enqueue(second.view)
    pool.drain()
    XCTAssertEqual(pool.idleCount, 0)
  }

  @MainActor func testPassageLabelPoolReusesAndDrainsLabels() {
    let pool = PassageLabelPool.shared
    pool.drain()
    let first = pool.dequeue()
    XCTAssertFalse(first.reused)
    XCTAssertEqual(first.view.numberOfLines, 0)
    XCTAssertTrue(first.view.isUserInteractionEnabled)
    first.view.attributedText = NSAttributedString(string: "Old paragraph")
    pool.enqueue(first.view)
    XCTAssertEqual(pool.idleCount, 1)
    let second = pool.dequeue()
    XCTAssertTrue(second.reused)
    XCTAssertTrue(second.view === first.view)
    XCTAssertNil(second.view.attributedText)
    pool.enqueue(second.view)
    PassageTextPool.shared.drain()
    XCTAssertEqual(pool.idleCount, 0)
  }

  @MainActor func testDrainStopsPrewarmFromRefillingThePool() async {
    let pool = PassageTextPool()
    pool.prewarm(count: 4)
    pool.drain()
    for _ in 0..<20 { await Task.yield() }
    XCTAssertEqual(pool.idleCount, 0)
    pool.prewarm(count: 2)
    for _ in 0..<20 { await Task.yield() }
    XCTAssertEqual(pool.idleCount, 2)
    pool.drain()
  }

  @MainActor func testLayoutCacheEvictsOldestEntryWhenFull() {
    let cache = PassageLayoutCache()
    func key(_ i: Int) -> PassageLayoutCache.Key {
      .init(
        line: "line \(i)", look: nil, choice: TypeChoice(), size: 17, opening: false,
        isLabel: true, width: 320)
    }
    for i in 0...400 { cache.store(CGSize(width: 320, height: CGFloat(i)), for: key(i)) }
    XCTAssertEqual(cache.count, 400)
    XCTAssertNil(cache.size(for: key(0)))
    XCTAssertEqual(cache.size(for: key(1))?.height, 1)
    XCTAssertEqual(cache.size(for: key(400))?.height, 400)
  }
}
