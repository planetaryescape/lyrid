import SwiftUI

struct DiagnosticsView: View {
  @State private var report = ReaderDiagnostics.shared.snapshot()
  @State private var copied = false

  var body: some View {
    PaperForm {
      Section {
        Text(
          "Stays on this device. Contains timings, counts and memory figures only — no titles, links, notes or reading text."
        )
        .font(.footnote)
        .foregroundStyle(DeskColor.muted)
        Button("Refresh") { report = ReaderDiagnostics.shared.snapshot() }
        Button(copied ? "Copied JSON report" : "Copy JSON report", systemImage: "doc.on.doc") {
          UIPasteboard.general.string = ReaderDiagnostics.shared.exportJSON()
          copied = true
        }
        ShareLink("Share JSON report", item: ReaderDiagnostics.shared.exportJSON())
        Button("Clear diagnostics", role: .destructive) {
          ReaderDiagnostics.shared.clear()
          report = ReaderDiagnostics.shared.snapshot()
          copied = false
        }
      } header: {
        Text("Report")
      }

      Section("Session & Memory") {
        LabeledContent("Resident memory", value: formatMB(report.currentMemoryMB))
        LabeledContent("Memory warnings", value: "\(report.memoryWarningsThisLaunch)")
        LabeledContent("WebContent kills", value: "\(report.webContentKillsThisLaunch)")
        if let prev = report.previousRun {
          LabeledContent(
            "Previous run ended in reader",
            value: prev.endedWithReaderOpen ? "Yes" : "No")
          if let away = prev.secondsInBackground {
            LabeledContent("Previous time in background", value: "\(away) s")
          }
          LabeledContent("Previous memory warning", value: prev.hadMemoryWarning ? "Yes" : "No")
          LabeledContent("Previous last memory", value: formatMB(prev.lastMemoryMB))
        }
      }

      Section("Reader Scroll Performance") {
        LabeledContent("Scroll hitch rate", value: formatRate(report.metrics.hitchMsPerSecond))
        LabeledContent("Worst scroll frame", value: formatMs(report.metrics.worstFrameMs))
        LabeledContent(
          "Hitched / total frames",
          value: "\(report.metrics.totalHitchedFrames) / \(report.metrics.totalScrollFrames)")
        LabeledContent(
          "Reader.body evals (scrolling / total)",
          value: "\(report.metrics.bodyEvaluationsDuringScroll) / \(report.metrics.bodyEvaluations)")
        LabeledContent("visibleCells updates", value: "\(report.metrics.visibleCellsCallbacks)")
        LabeledContent("onScreen updates", value: "\(report.metrics.onScreenCallbacks)")
        LabeledContent("lineAtFocus updates", value: "\(report.metrics.lineAtFocusCallbacks)")
        LabeledContent("top position updates", value: "\(report.metrics.topPositionCallbacks)")
        LabeledContent(
          "PassageText rebuilds / updates",
          value: "\(report.metrics.passageRebuilds) / \(report.metrics.passageUpdates)")
        LabeledContent(
          "UITextView reused / created (max ms)",
          value:
            "\(report.metrics.passageReused) / \(report.metrics.passageCreated) (\(formatMs(report.metrics.maxPassageCreateMs)))")
        LabeledContent(
          "Max PassageText rebuild",
          value: formatMs(report.metrics.maxPassageRebuildMs))
        LabeledContent(
          "Slow sizeThatFits (>4 ms) / max",
          value:
            "\(report.metrics.slowSizeThatFitsCalls) / \(formatMs(report.metrics.maxSizeThatFitsMs))")
        LabeledContent("Drop-cap layouts", value: "\(report.metrics.dropCapLayouts)")
        LabeledContent(
          "Main-thread SQLite commits / max",
          value:
            "\(report.metrics.mainThreadStoreCommits) / \(formatMs(report.metrics.maxMainThreadCommitMs))")
        LabeledContent(
          "Slow SQLite commits (>16 ms)",
          value: "\(report.metrics.slowMainThreadCommits)")
      }

      if !report.metrics.recentScrollSessions.isEmpty {
        Section("Recent Scroll Sessions") {
          ForEach(Array(report.metrics.recentScrollSessions.prefix(10).enumerated()), id: \.offset) {
            _, session in
            VStack(alignment: .leading, spacing: 4) {
              Text(
                "\(formatRate(session.hitchMsPerSecond)) · worst \(formatMs(session.worstFrameMs)) · \(Int(session.durationMs)) ms"
              )
              .font(.subheadline)
              Text(
                "body=\(session.bodyEvaluations) geom=\(session.geometryCallbacks) rebuilds=\(session.passageRebuilds) ¶=\(session.paragraphCount)"
              )
              .font(.caption.monospaced())
              .foregroundStyle(DeskColor.muted)
            }
          }
        }
      }

      Section("Apple MetricKit (Daily Payloads)") {
        if let received = report.metricKit.receivedAt {
          LabeledContent("Last payload", value: received.formatted(date: .abbreviated, time: .shortened))
          if let ratio = report.metricKit.scrollHitchTimeRatio {
            LabeledContent("System scroll hitch ratio", value: formatRate(ratio))
          }
          if let peak = report.metricKit.peakMemoryMB {
            LabeledContent("Peak memory", value: formatMB(peak))
          }
          LabeledContent(
            "Background jetsam (memory limit)",
            value: "\(report.metricKit.backgroundMemoryLimitExits)")
          LabeledContent(
            "Background memory pressure exits",
            value: "\(report.metricKit.backgroundMemoryPressureExits)")
          LabeledContent(
            "Background locked-file exits",
            value: "\(report.metricKit.backgroundLockedFileExits)")
          LabeledContent("Hang diagnostics", value: "\(report.metricKit.hangDiagnosticCount)")
          LabeledContent("Crash diagnostics", value: "\(report.metricKit.crashDiagnosticCount)")
        } else {
          Text("Waiting for iOS to deliver the first MetricKit payload (typically once per 24 hours on a physical device).")
            .font(.footnote)
            .foregroundStyle(DeskColor.muted)
        }
      }

      if !report.breadcrumbs.isEmpty {
        Section("Recent Lifecycle Events") {
          ForEach(report.breadcrumbs.prefix(25)) { crumb in
            VStack(alignment: .leading, spacing: 2) {
              HStack {
                Text(crumb.event).font(.caption.monospaced().weight(.semibold))
                Spacer()
                Text(
                  "\(crumb.timestamp.formatted(date: .omitted, time: .standard)) · \(formatMB(crumb.memoryMB))"
                )
                .font(.caption2.monospacedDigit())
                .foregroundStyle(DeskColor.muted)
              }
              if !crumb.detail.isEmpty {
                Text(crumb.detail)
                  .font(.caption2.monospaced())
                  .foregroundStyle(DeskColor.muted)
              }
            }
          }
        }
      }
    }
    .navigationTitle("Diagnostics")
    .onAppear { report = ReaderDiagnostics.shared.snapshot() }
  }

  private func formatMB(_ value: Double) -> String {
    "\(value.formatted(.number.precision(.fractionLength(1)))) MB"
  }

  private func formatMs(_ value: Double) -> String {
    "\(value.formatted(.number.precision(.fractionLength(1)))) ms"
  }

  private func formatRate(_ value: Double) -> String {
    "\(value.formatted(.number.precision(.fractionLength(1)))) ms/s"
  }
}
