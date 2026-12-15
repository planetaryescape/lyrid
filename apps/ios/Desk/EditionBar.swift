import SwiftUI

extension BibleEdition {
  var tongue: String { Self.tongue(language) }

  static func tongue(_ language: String) -> String {
    Locale.current.localizedString(forIdentifier: language) ?? language
  }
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
  private var selected: Int? { display.studyText ? nil : story.scripture?.mobileEdition }
  private var edition: String {
    if selected == nil {
      return "World English Bible"
    }
    return display.primary?.title ?? "Your chosen edition"
  }

  var body: some View {
    VStack(alignment: .leading, spacing: 12) {
      HStack {
        step("Previous chapter", "chevron.backward", to: place?.previous)
        Spacer()
        VStack(spacing: 0) {
          Button(story.scripture?.reference ?? story.title) { choosing = .place }
            .font(.system(.headline, design: .serif)).buttonStyle(RoomyButton())
            .accessibilityHint("Choose another passage")
          Menu {
            Button("Change edition", systemImage: "book.closed") { choosing = .edition }
            if display.comparing == nil {
              Button("Compare editions", systemImage: "rectangle.split.2x1") { choosing = .compare }
            } else {
              Button("Stop comparing", systemImage: "rectangle") { display.comparing = nil }
            }
          } label: {
            MenuWords(edition)
          }
          .font(.subheadline).foregroundStyle(DeskColor.soft).accessibilityLabel(edition)
          .accessibilityHint("Change or compare editions")
        }
        Spacer()
        step("Next chapter", "chevron.forward", to: place?.next)
      }.buttonStyle(.plain)
      FlowRow(spacing: 10) { study }.buttonStyle(DeskButton())
      if display.loading { ProgressView("Opening this edition…").font(.subheadline) }
      if let problem = display.problem {
        Problem(problem)
        HStack(spacing: 18) {
          Button("Read here again") { display.problem = nil }
          if selected != nil {
            Button("Read the World English Bible") { display.studyText = true }
          }
        }.buttonStyle(DeskLink())
      } else if story.scripture?.licensed == true && story.scripture?.mobileEdition == nil {
        Text("Your saved edition is available on the web. You’re reading the World English Bible.")
          .font(.footnote).foregroundStyle(DeskColor.muted)
      } else if selected != nil && display.primary == nil && !display.loading {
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
              turn(reference, selected)
            }
          case .edition:
            EditionPicker(
              title: "Read in", without: nil, study: true,
              current: selected
            ) { id in
              choosing = nil
              if let reference = story.scripture?.reference { turn(reference, id) }
            }
          case .compare:
            EditionPicker(
              title: "Compare with", without: selected, study: false
            ) { id in
              choosing = nil
              display.comparing = id
            }
          }
        }
        .toolbar {
          ToolbarItem(placement: .cancellationAction) { Button("Close") { choosing = nil } }
        }
        .escape { choosing = nil }
      }.tint(DeskColor.ink)
    }
  }

  private func step(_ title: String, _ image: String, to reference: String?) -> some View {
    Button(title, systemImage: image) {
      if let reference { turn(reference, selected) }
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
  var current: Int?
  let choose: (Int?) -> Void
  @Environment(AccountReader.self) private var account
  @State private var editions = [BibleEdition]()
  @State private var loading = true
  @State private var failure: String?
  @State private var search = ""

  private var found: [BibleEdition] {
    editions.filter { $0.id != without && $0.matches(search, language: "") }
  }

  var body: some View {
    PaperList {
      if study {
        row("World English Bible", "WEB · \(BibleEdition.tongue("en"))", id: nil)
      }
      if loading { ProgressView("Loading editions…") }
      if let failure { RetryRow(message: failure) { Task { await load() } } }
      if !editions.isEmpty && found.isEmpty {
        PaperBlank(search: search).listRowSeparator(.hidden)
      }
      ForEach(found) { edition in
        row(edition.title, "\(edition.shortName) · \(edition.tongue)", id: edition.id)
      }
    }
    .searching(
      $search, prompt: "Find an edition"
    )
    .navigationTitle(title).navigationBarTitleDisplayMode(.inline)
    .task { await load() }
  }

  private func row(_ title: String, _ detail: String, id: Int?) -> some View {
    let chosen = study && id == current
    return Button {
      choose(id)
    } label: {
      HStack {
        VStack(alignment: .leading, spacing: 4) {
          Text(title).font(.system(.body, design: .serif))
          Text(detail).font(.caption).foregroundStyle(DeskColor.muted)
        }
        Spacer()
        if chosen { Image(systemName: "checkmark").accessibilityHidden(true) }
      }.contentShape(Rectangle())
    }.accessibilityAddTraits(chosen ? .isSelected : [])
  }

  private func load() async {
    loading = true
    failure = nil
    defer { loading = false }
    do {
      let items: [BibleEdition] = try await account.invoke("action", "actions/bible:catalogue", [:])
      editions = BibleEdition.available(items)
    } catch {
      if !Task.isCancelled { failure = error.blocking("Couldn’t load the other editions.") }
    }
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
        "Listening, study notes, summaries and idea maps use the World English Bible (public domain). Commentary offers one interpretation of the passage."
      )
    }
    .font(.footnote).foregroundStyle(DeskColor.muted)
    .accessibilityElement(children: .contain).accessibilityLabel("Bible sources")
  }

  private func credit(_ words: String, _ publisher: String, _ address: String) -> some View {
    VStack(alignment: .leading, spacing: 2) {
      Text(words)
      if let url = URL(string: address) {
        Link(publisher, destination: url).underline().frame(minHeight: 44)
      }
    }
  }
}
