import SwiftUI

extension BibleEdition {
  var tongue: String { Locale.current.localizedString(forIdentifier: language) ?? language }
}

struct EditionBar<Study: View>: View {
  let story: Story
  @Bindable var display: EditionDisplay
  let turn: (String, Int?) -> Void
  @ViewBuilder let study: Study
  @State private var choosing: Choice?
  enum Choice: String, Identifiable {
    case place, edition, compare
    var id: Self { self }
  }

  private var place: BiblePlace? { story.scripture.flatMap { BiblePlace($0.reference) } }
  private var edition: String {
    if display.studyText || story.scripture?.displayVersionId == nil {
      return "World English Bible"
    }
    return display.primary?.title ?? "Your chosen edition"
  }

  var body: some View {
    VStack(alignment: .leading, spacing: 12) {
      HStack {
        step("Previous chapter", "chevron.backward", to: place?.previous)
        Spacer()
        Button(story.scripture?.reference ?? story.title) { choosing = .place }
          .font(.system(.headline, design: .serif)).buttonStyle(RoomyButton())
          .accessibilityHint("Choose another passage")
        Spacer()
        step("Next chapter", "chevron.forward", to: place?.next)
      }.buttonStyle(.plain)
      FlowRow(spacing: 10) {
        Button(edition, systemImage: "book.closed") { choosing = .edition }
        Button(
          display.comparing == nil ? "Compare" : "Stop comparing", systemImage: "rectangle.split.2x1"
        ) {
          if display.comparing == nil { choosing = .compare } else { display.comparing = nil }
        }
        study
      }.buttonStyle(DeskButton())
      if display.loading { ProgressView("Opening this edition…").font(.subheadline) }
      if let problem = display.problem {
        Problem(problem)
        HStack(spacing: 18) {
          Button("Read here again") { display.problem = nil }
          if !display.studyText && story.scripture?.displayVersionId != nil {
            Button("Read the World English Bible") { display.studyText = true }
          }
        }.buttonStyle(DeskLink())
      } else if story.scripture?.displayVersionId != nil && display.primary == nil
        && !display.loading && !display.studyText
      {
        Text("This is the World English Bible until your edition opens.").font(.footnote)
          .foregroundStyle(DeskColor.muted)
      }
    }
    .foregroundStyle(DeskColor.ink)
    .sheet(item: $choosing) { choice in
      NavigationStack {
        Group {
          switch choice {
          case .place:
            BookPicker(start: place) { reference in
              choosing = nil
              turn(reference, story.scripture?.displayVersionId)
            }
          case .edition:
            EditionPicker(title: "Read in", without: nil, study: true) { id in
              choosing = nil
              if let reference = story.scripture?.reference { turn(reference, id) }
            }
          case .compare:
            EditionPicker(
              title: "Compare with", without: story.scripture?.displayVersionId, study: false
            ) { id in
              choosing = nil
              display.comparing = id
            }
          }
        }
        .toolbar {
          ToolbarItem(placement: .cancellationAction) { Button("Close") { choosing = nil } }
        }
      }.tint(DeskColor.ink)
    }
  }

  private func step(_ title: String, _ image: String, to reference: String?) -> some View {
    Button(title, systemImage: image) {
      if let reference { turn(reference, story.scripture?.displayVersionId) }
    }
    .labelStyle(.iconOnly).frame(width: 44, height: 44).contentShape(Rectangle())
    .disabled(reference == nil).opacity(reference == nil ? 0.3 : 1)
  }
}

struct BookPicker: View {
  let start: BiblePlace?
  let choose: (String) -> Void
  @State private var search = ""

  private var books: [BibleBook] {
    let term = search.trimmed
    return term.isEmpty
      ? BibleBook.all : BibleBook.all.filter { $0.name.localizedStandardContains(term) }
  }

  var body: some View {
    PaperList {
      if BiblePlace(search) != nil {
        Button("Open \(search.trimmed)") { choose(search.trimmed) }
      } else if books.isEmpty {
        PaperBlank(search: search).listRowSeparator(.hidden)
      }
      ForEach(books, id: \.id) { book in
        DisclosureGroup(book.name) {
          LazyVGrid(columns: [GridItem(.adaptive(minimum: 48))], spacing: 8) {
            ForEach(1...book.chapters, id: \.self) { chapter in
              let here = start?.name == book && start?.chapter == chapter
              Button("\(chapter)") { choose("\(book.name) \(chapter)") }
                .buttonStyle(.plain).frame(width: 48, height: 44)
                .background(here ? DeskColor.ink : DeskColor.chip, in: .rect(cornerRadius: 6))
                .foregroundStyle(here ? DeskColor.page : DeskColor.ink)
                .accessibilityLabel("\(book.name) \(chapter)")
            }
          }.padding(.vertical, 8)
        }.font(.system(.body, design: .serif))
      }
    }
    .searching(
      $search, prompt: "Book or passage, such as John 3:16"
    )
    .navigationTitle("Choose a passage").navigationBarTitleDisplayMode(.inline)
  }
}

struct EditionPicker: View {
  let title: String
  let without: Int?
  let study: Bool
  let choose: (Int?) -> Void
  @Environment(AccountReader.self) private var account
  @State private var editions = [BibleEdition]()
  @State private var loading = true
  @State private var failed = false
  @State private var search = ""

  private var found: [BibleEdition] {
    editions.filter { $0.id != without && $0.matches(search, language: "") }
  }

  var body: some View {
    PaperList {
      if study {
        Button("World English Bible") { choose(nil) }
      }
      if loading { ProgressView("Loading editions…") }
      if failed { Button("Try loading editions again") { Task { await load() } } }
      if !editions.isEmpty && found.isEmpty {
        PaperBlank(search: search).listRowSeparator(.hidden)
      }
      ForEach(found) { edition in
        Button {
          choose(edition.id)
        } label: {
          VStack(alignment: .leading, spacing: 4) {
            Text(edition.title).font(.system(.body, design: .serif))
            Text("\(edition.shortName) · \(edition.tongue)").font(.caption)
              .foregroundStyle(DeskColor.muted)
          }
        }
      }
    }
    .searching(
      $search, prompt: "Find an edition"
    )
    .navigationTitle(title).navigationBarTitleDisplayMode(.inline)
    .task { await load() }
  }

  private func load() async {
    loading = true
    failed = false
    defer { loading = false }
    do {
      let items: [BibleEdition] = try await account.invoke("action", "actions/bible:catalogue", [:])
      editions = BibleEdition.sorted(items)
    } catch { failed = !Task.isCancelled }
  }
}

struct EditionCredit: View {
  let scripture: Scripture
  let display: EditionDisplay

  var body: some View {
    VStack(alignment: .leading, spacing: 10) {
      if let pane = display.primary {
        credit(pane.copyright, pane.publisher, pane.publisherUrl)
      } else {
        credit(
          scripture.displayVersionId == nil
            ? scripture.copyright ?? "World English Bible (WEB). Public domain."
            : "World English Bible (WEB). Public domain.", "World English Bible",
          "https://ebible.org/eng-web/copyright.htm")
      }
      if let pane = display.other { credit(pane.copyright, pane.publisher, pane.publisherUrl) }
      Text(
        "AI study source: World English Bible (public domain). Notes, summaries and idea maps use WEB, not the displayed edition’s wording. AI commentary is interpretation, not Scripture."
      )
    }
    .font(.footnote).foregroundStyle(DeskColor.muted)
    .accessibilityElement(children: .contain).accessibilityLabel("Bible sources")
  }

  private func credit(_ words: String, _ publisher: String, _ address: String) -> some View {
    VStack(alignment: .leading, spacing: 2) {
      Text(words)
      if let url = URL(string: address) {
        Link(publisher, destination: url).underline().frame(minHeight: 32)
      }
    }
  }
}
