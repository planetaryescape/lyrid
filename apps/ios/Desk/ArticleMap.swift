import SwiftUI

struct ArticleMap: View {
  let story: Story
  let position: Int
  let jump: (Int) -> Void
  @Environment(\.dismiss) private var dismiss
  @State private var query = ""
  @State private var onlyMarks = false
  @State private var results: [Int]?
  @State private var searching = false

  nonisolated static func matches(_ term: String, in story: Story, onlyMarks: Bool) -> [Int] {
    let needle = term.trimmingCharacters(in: .whitespacesAndNewlines)
    let marked = story.markedParagraphs.union(story.notes.keys).union(
      (story.keptAnswers ?? [:]).keys
    ).union(story.sync?.otherNotes.keys.map { $0 } ?? [])
    var found = [Int]()
    for i in story.paragraphs.indices {
      if Task.isCancelled { return [] }
      if onlyMarks && !marked.contains(i) { continue }
      if needle.isEmpty
        || [
          story.paragraphs[i], story.notes[i], story.keptAnswers?[i],
          story.sync?.otherNotes[i]?.joined(separator: " "),
        ].compactMap({ $0 }).contains(where: { $0.localizedStandardContains(needle) })
      {
        found.append(i)
      }
    }
    return found
  }

  var body: some View {
    NavigationStack {
      ScrollViewReader { proxy in
        PaperList {
          Picker("Show", selection: $onlyMarks) {
            Text("All passages").tag(false)
            Text("Marked").tag(true)
          }.pickerStyle(.segmented)
          if searching {
            ProgressView("Searching…")
          } else if let results, results.isEmpty {
            ContentUnavailableView("No matching passages", systemImage: "magnifyingglass")
          } else {
            ForEach(results ?? Array(story.paragraphs.indices), id: \.self) { i in
              Button {
                dismiss()
                jump(i)
              } label: {
                VStack(alignment: .leading, spacing: 5) {
                  HStack {
                    Text("¶ \(i+1)")
                    if let pages = story.pdfPages, pages.indices.contains(i) {
                      Text("Page \(pages[i])")
                    }
                    if i == position { Text("Your place") }
                    if story.markedParagraphs.contains(i) {
                      Image(systemName: "highlighter").accessibilityLabel("Marked")
                    }
                  }.font(.caption).foregroundStyle(DeskColor.muted)
                  Text(story.paragraphs[i]).font(.system(.body, design: .serif)).lineLimit(3)
                  if let note = story.notes[i] { Text(note).font(.callout).lineLimit(2) }
                  if let answer = story.keptAnswers?[i] {
                    Text(answer).font(.footnote).foregroundStyle(DeskColor.muted).lineLimit(2)
                  }
                }
              }.buttonStyle(.plain).id(i)
            }
          }
        }
        .onAppear { if position > 0 { proxy.scrollTo(position, anchor: .center) } }
        .task(id: "\(onlyMarks):\(query)") {
          if !onlyMarks && query.isEmpty {
            results = nil
            searching = false
            return
          }
          searching = true
          if !query.isEmpty {
            do { try await Task.sleep(for: .milliseconds(180)) } catch { return }
          }
          let lookup = Task.detached(priority: .userInitiated) { [query, story, onlyMarks] in
            Self.matches(query, in: story, onlyMarks: onlyMarks)
          }
          let found = await withTaskCancellationHandler {
            await lookup.value
          } onCancel: {
            lookup.cancel()
          }
          if !Task.isCancelled {
            results = found
            searching = false
          }
        }
      }
      .navigationTitle("Article map").navigationBarTitleDisplayMode(.inline)
      .searchable(text: $query, prompt: "Find in text and notes")
      .toolbar { Button("Close") { dismiss() } }
    }
  }
}
