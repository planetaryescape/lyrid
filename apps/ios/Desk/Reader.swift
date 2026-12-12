import SwiftUI

struct Passage: Identifiable {
  let id: Int
}

struct Reader: View {
  @Binding var story: Story
  @Environment(Library.self) var library
  @Environment(Narrator.self) var player
  @Environment(\.dismiss) var dismiss
  @AppStorage("serif") private var serif = true
  @AppStorage("scale") private var scale = 1.0
  @AppStorage("warm") private var warm = false
  @ScaledMetric private var base = 20.0
  @State private var top: Int?
  @State private var passage: Passage?
  @State private var style = false
  @State private var follow = false
  @State private var summary = false
  @State private var ready = false

  var body: some View {
    ScrollView {
      LazyVStack(alignment: .leading, spacing: 22) {
        header.id(-1)
        ForEach(story.paragraphs.indices, id: \.self) { index in
          paragraph(index).id(index)
        }
        Button(
          story.finished ? "Read again" : "Finish reading",
          systemImage: story.finished ? "arrow.uturn.backward" : "checkmark"
        ) {
          story.finished.toggle()
          if !story.finished { story.position = 0 }
          library.save()
          dismiss()
        }.buttonStyle(.glassProminent).frame(maxWidth: .infinity).padding(.vertical, 24)
      }
      .scrollTargetLayout().frame(maxWidth: 660).padding(.horizontal, 23).padding(.vertical, 16)
    }
    .background(warm ? Color.orange.opacity(0.08) : .clear)
    .scrollPosition(id: $top, anchor: .top)
    .onScrollPhaseChange { _, phase in
      if phase == .interacting {
        follow = false
        ready = true
      }
      if phase == .idle && ready { remember() }
    }
    .onAppear { top = story.position > 0 ? story.position : -1 }
    .onDisappear { library.save() }
    .onChange(of: player.index) { _, value in
      if follow && player.story?.id == story.id { top = value }
    }
    .navigationBarTitleDisplayMode(.inline)
    .toolbar {
      ToolbarItemGroup(placement: .primaryAction) {
        Button("Reading style", systemImage: "textformat.size") { style = true }
        Button(
          story.favorite ? "Remove favorite" : "Favorite",
          systemImage: story.favorite ? "heart.fill" : "heart"
        ) {
          story.favorite.toggle()
          library.save()
        }.sensoryFeedback(.selection, trigger: story.favorite)
        if let url = story.url {
          ShareLink(item: url)
        } else {
          ShareLink(item: story.paragraphs.joined(separator: "\n\n"))
        }
        Menu {
          Button("Summarize on device", systemImage: "text.alignleft") { summary = true }
          if let url = story.url { Link("Open original", destination: url) }
          Button("Listen from this page", systemImage: "headphones") {
            follow = true
            player.start(story, at: max(0, top ?? story.position))
            top = player.index
          }
          Button("Beginning", systemImage: "arrow.up.to.line") {
            top = -1
            story.position = 0
          }
          ForEach(story.marks.union(story.notes.keys).sorted(), id: \.self) { index in
            Button("¶ \(index + 1)  " + String(story.paragraphs[index].prefix(30))) {
              top = index
              ready = true
            }
          }
        } label: {
          Label("Article options", systemImage: "ellipsis")
        }
      }
    }
    .sheet(item: $passage) { item in Margin(story: $story, index: item.id) }
    .sheet(isPresented: $summary) { Margin(story: $story, index: nil) }
    .sheet(isPresented: $style) {
      Form {
        LabeledContent("Type size") {
          Slider(value: $scale, in: 0.8...1.6, step: 0.1).frame(maxWidth: 190)
        }
        Toggle("Serif type", isOn: $serif)
        Toggle("Warm paper", isOn: $warm)
      }.presentationDetents([.height(245)]).presentationDragIndicator(.visible)
    }
  }

  var header: some View {
    VStack(alignment: .leading, spacing: 16) {
      Text(story.source).font(.subheadline.weight(.semibold)).foregroundStyle(.secondary)
      Text(story.title).font(.system(.largeTitle, design: .serif, weight: .bold))
      HStack {
        Button(player.story?.id == story.id ? "Follow along" : "Listen", systemImage: "headphones")
        {
          follow = true
          if player.story?.id != story.id {
            player.start(story, at: story.audioPosition)
          } else {
            player.resume()
          }
          top = player.index
        }.buttonStyle(.glassProminent)
        Text("\(story.minutes) min read").foregroundStyle(.secondary).font(.subheadline)
      }
      Divider()
    }
  }

  func paragraph(_ i: Int) -> some View {
    let marked = story.marks.contains(i)
    let speaking = player.story?.id == story.id && player.index == i
    return VStack(alignment: .leading, spacing: 10) {
      Text(story.paragraphs[i])
        .font(.system(size: base * scale, design: serif ? .serif : .default))
        .lineSpacing(base * scale * 0.32)
        .fixedSize(horizontal: false, vertical: true)
        .background(
          (marked
            ? Color.yellow.opacity(0.25) : speaking ? Color.accentColor.opacity(0.12) : .clear)
            .padding(-5))
      if let note = story.notes[i] {
        Text(note).font(.callout).foregroundStyle(.secondary).padding(.leading, 12)
          .overlay(alignment: .leading) { Rectangle().fill(.tint).frame(width: 2) }
      }
    }
    .contentShape(Rectangle())
    .onTapGesture { passage = Passage(id: i) }
    .accessibilityAddTraits(.isButton)
    .accessibilityHint("Add a note, highlight or ask about this passage")
    .contextMenu {
      Button(marked ? "Remove highlight" : "Highlight", systemImage: "highlighter") {
        if marked { story.marks.remove(i) } else { story.marks.insert(i) }
        library.save()
      }
      Button("Listen from here", systemImage: "headphones") {
        follow = true
        player.start(story, at: i)
        top = i
      }
      Button("Copy", systemImage: "doc.on.doc") {
        UIPasteboard.general.string = story.paragraphs[i]
      }
      ShareLink(item: story.paragraphs[i])
    }
  }

  func remember() {
    guard let top, top < story.paragraphs.count else { return }
    story.position = max(0, top)
    library.save()
  }
}

struct Margin: View {
  @Binding var story: Story
  let index: Int?
  @Environment(Library.self) var library
  @Environment(\.dismiss) var dismiss
  @State private var question = ""
  @State private var answer = ""
  @State private var working = false
  @State private var failure = ""
  @State private var job: Task<Void, Never>?

  var body: some View {
    NavigationStack {
      Form {
        if let index {
          Section {
            Text(story.paragraphs[index]).font(.system(.body, design: .serif)).textSelection(
              .enabled)
            Toggle(
              "Highlight",
              isOn: Binding(
                get: { story.marks.contains(index) },
                set: { value in
                  if value { story.marks.insert(index) } else { story.marks.remove(index) }
                }))
            TextField(
              "Write a margin note",
              text: Binding(
                get: { story.notes[index] ?? "" },
                set: {
                  story.notes[index] = $0.isEmpty ? nil : $0
                }), axis: .vertical
            ).lineLimit(3...10)
          }
        }
        Section("On this device") {
          if Insights.available {
            if index != nil {
              TextField("Ask about this passage", text: $question, axis: .vertical)
            }
            Button(
              index == nil ? "Summarize article" : question.isEmpty ? "Explain passage" : "Ask"
            ) { generate() }
            .disabled(working)
            if working { ProgressView("Reading…") }
          } else {
            Text(
              "For summaries and explanations, turn on Apple Intelligence on a supported device and wait for the model to download."
            )
          }
          if !failure.isEmpty { Text(failure).foregroundStyle(.red) }
          let result = index == nil ? story.summary : answer
          if !result.isEmpty {
            Text(result).textSelection(.enabled)
            if let index {
              Button("Append to note") {
                story.notes[index] = [story.notes[index], result].compactMap { $0 }.joined(
                  separator: "\n")
              }
            }
          }
        }
      }
      .navigationTitle(index == nil ? "Summary" : "In the margin")
      .navigationBarTitleDisplayMode(.inline)
      .toolbar { Button("Done") { dismiss() } }
    }
    .onDisappear {
      job?.cancel()
      library.save()
    }
  }

  func generate() {
    working = true
    failure = ""
    job = Task {
      defer { working = false }
      do {
        if let index {
          answer = try await Insights.answer(
            question.isEmpty ? "Explain this passage in plain language." : question,
            text: story.paragraphs[index])
        } else {
          story.summary = try await Insights.summarize(story.paragraphs)
        }
      } catch { failure = error.localizedDescription }
    }
  }
}
