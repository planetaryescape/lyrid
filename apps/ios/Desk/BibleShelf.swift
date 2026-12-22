import SwiftUI

struct BibleEdition: Decodable, Identifiable {
  let id: Int
  let title: String
  let language: String
  static let mobileEditions = [
    3034: "BSB", 2692: "NASB 2020", 100: "NASB 1995", 1588: "AMP", 89: "LBLA", 103: "NBLA",
  ]
  var shortName: String {
    Self.mobileEditions[id]
      ?? title.split(whereSeparator: \.isWhitespace).compactMap(\.first).map(String.init).joined()
  }
  static func available(_ items: [Self]) -> [Self] {
    items.filter { mobileEditions[$0.id] != nil }.sorted {
      $0.title.localizedStandardCompare($1.title) == .orderedAscending
    }
  }
  func matches(_ phrase: String, language tag: String) -> Bool {
    let term = phrase.trimmingCharacters(in: .whitespacesAndNewlines)
    return (tag.isEmpty || tag == language)
      && (term.isEmpty || "\(shortName) \(title) \(language) \(id)".localizedStandardContains(term))
  }
}

struct BibleShelf: View {
  @Environment(AccountReader.self) private var account
  let visit: (URL) -> Void
  @State private var reference = ""
  @State private var editions = [BibleEdition]()
  @State private var enabled = false
  @State private var loading = true
  @State private var search = ""
  @State private var language = ""
  @State private var opening: Int?
  @State private var failure: String?
  @State private var retry: Int?
  @State private var openFailed = false
  @State private var reason: String?
  @State private var asked = false
  @FocusState private var typing: Bool

  var body: some View {
    PaperList {
      if loading {
        ProgressView("Loading Bibles…")
      } else if !enabled && failure == nil {
        Section {
          NavigationLink("Enable Bible reading in Settings") { ReadingSettings() }
        }
      } else if account.owner == nil {
        SignedOutBlank("Sign in to read the Bible", systemImage: "book.closed")
          .listRowBackground(Color.clear)
      } else {
        Section {
          TextField(
            "Passage, for example John 3:16–21", text: $reference,
            prompt: .quiet("Passage, for example John 3:16–21")
          )
          .autocorrectionDisabled().focused($typing)
          if asked && reference.trimmed.isEmpty {
            Problem("Type a passage first, then choose an edition.")
          }
          if enabled { editionRow(title: "World English Bible", id: 0, subtitle: "WEB · English") }
        } footer: {
          Text(
            "Enter a reference and choose an edition. Study notes and summaries use the public-domain World English Bible. Licensed text stays online."
          ).foregroundStyle(DeskColor.muted)
        }
        if let failure {
          Section { RetryRow(message: failure) { Task { await load() } } }
        } else {
          Section {
            Picker("Language", selection: $language) {
              Text("All languages").tag("")
              ForEach(Set(editions.map(\.language)).sorted(), id: \.self) { code in
                Text(Locale.current.localizedString(forIdentifier: code) ?? code).tag(code)
              }
            }.followsTheme()
            TextField("Find an edition", text: $search, prompt: .quiet("Find an edition"))
              .autocorrectionDisabled()
          }
          let matches = editions.filter { $0.matches(search, language: language) }
          if matches.isEmpty {
            Text("No editions match your search.").foregroundStyle(DeskColor.muted)
          }
          ForEach(matches) { edition in
            editionRow(
              title: edition.title, id: edition.id,
              subtitle: "\(edition.shortName) · \(edition.tongue)")
          }
        }
      }
    }
    .navigationTitle("Bible")
    .task(id: "\(account.owner ?? "")-\(account.preferenceRevision)") { await load() }
    .onDisappear { opening = nil }
    .question("Couldn’t open this passage", isPresented: $openFailed) {
      Button("Try again") { if let retry { read(retry) } }
      Button("Cancel", role: .cancel) {}
    } message: {
      Text(reason ?? "Check your passage and connection, or choose another edition.")
    }
  }

  private func editionRow(title: String, id: Int, subtitle: String) -> some View {
    Button {
      read(id)
    } label: {
      HStack {
        VStack(alignment: .leading, spacing: 4) {
          Text(title).font(.system(.body, design: .serif))
          Text(subtitle).font(.caption).foregroundStyle(DeskColor.muted)
        }
        Spacer()
        if opening == id { ProgressView() }
      }
    }.disabled(opening != nil)
  }

  private func read(_ id: Int) {
    guard let owner = account.owner, opening == nil else { return }
    guard !reference.trimmed.isEmpty else {
      asked = true
      typing = true
      return
    }
    opening = id
    let passage = reference.trimmingCharacters(in: .whitespacesAndNewlines)
    Task {
      defer { opening = nil }
      do {
        guard account.owner == owner else { return }
        var args: [String: Any] = ["reference": passage]
        if id == 0 { args["translation"] = "web" } else { args["versionId"] = id }
        let article: String = try await account.invoke("action", "actions/bible:openReading", args)
        guard opening == id && account.owner == owner else { return }
        visit(AccountReader.root.appending(path: "read").appending(path: article))
      } catch {
        if opening == id {
          retry = id
          reason = (error as? Refusal)?.reason
          openFailed = true
        }
      }
    }
  }

  private func load() async {
    loading = true
    failure = nil
    defer { loading = false }
    do {
      let settings: ScripturePreferences = try await account.query("bible:preferences")
      enabled = settings.enabled
      if enabled {
        let items: [BibleEdition] = try await account.invoke(
          "action", "actions/bible:catalogue", [:])
        editions = BibleEdition.available(items)
      }
    } catch {
      if !Task.isCancelled { failure = error.blocking("Couldn’t load your Bibles.") }
    }
  }
}
