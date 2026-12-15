import SwiftUI

struct DeviceDictionary: View {
  @Environment(Library.self) private var library
  let open: (Story, Int) -> Void
  let visit: (URL) -> Void
  @Environment(AccountReader.self) private var account
  @State private var query = ""
  @State private var cursor: String?
  @FocusState private var typing: Bool

  struct Entry: Identifiable {
    let story: Story
    let lookup: DefinitionRecord
    var id: UUID { lookup.id }
  }

  static func entries(_ stories: [Story], matching query: String) -> [Entry] {
    let term = query.trimmingCharacters(in: .whitespacesAndNewlines)
    var entries = [Entry]()
    for item in stories {
      for record in item.dictionaryLookups ?? []
      where item.accountID == nil || record.localOnly == true {
        if term.isEmpty || record.word.localizedStandardContains(term)
          || record.sense.localizedStandardContains(term)
          || record.sentence.localizedStandardContains(term)
          || item.title.localizedStandardContains(term)
        {
          entries.append(Entry(story: item, lookup: record))
        }
      }
    }
    return entries.sorted { a, b in
      let order = a.lookup.word.localizedCaseInsensitiveCompare(b.lookup.word)
      if order == .orderedSame { return a.lookup.date > b.lookup.date }
      return order == .orderedAscending
    }
  }

  var body: some View {
    let entries = Self.entries(library.stories, matching: query)
    let groups = Dictionary(
      grouping: entries, by: { String($0.lookup.word.prefix(1)).localizedUppercase })
    let letters = groups.keys.sorted { $0.localizedStandardCompare($1) == .orderedAscending }
    PaperList(plain: true) {
      ForEach(letters, id: \.self) { letter in
        Section(letter) {
          ForEach(groups[letter] ?? []) { item in
            Button {
              open(item.story, item.lookup.paragraph)
            } label: {
              VStack(alignment: .leading, spacing: 8) {
                Text(item.lookup.word).font(.system(.title2, design: .serif)).bold()
                Text(item.lookup.sense)
                Text(item.lookup.sentence).font(.system(.body, design: .serif)).italic()
                Text(item.story.title).font(.subheadline).foregroundStyle(DeskColor.muted)
                Text(item.lookup.date, style: .date).font(.caption).foregroundStyle(DeskColor.muted)
              }.padding(.vertical, 6)
            }
            .buttonStyle(.plain).listCursor(cursor == item.id.uuidString).id(item.id.uuidString)
            .accessibilityHint("Open the original passage")
          }
        }
      }
    }
    .listStyle(.plain)
    .searching($query, prompt: "Word, meaning or article", focus: $typing)
    .listKeys(
      letters.flatMap { groups[$0] ?? [] }.map { item in
        ListStop(id: item.id.uuidString) { open(item.story, item.lookup.paragraph) }
      }, at: $cursor, search: $typing
    )
    .navigationTitle("Device dictionary")
    .overlay {
      if entries.isEmpty {
        if query.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
          PaperBlank {
            Label("No words yet", systemImage: "character.book.closed")
          } description: {
            Text(
              "Select a word in a downloaded article, then choose Define. Words from your account are in your reading room."
            )
          } actions: {
            if account.owner == nil {
              SignInButton().buttonStyle(DeskButton())
            } else {
              Button("Open your reading room") {
                visit(AccountReader.root.appending(path: "reading"))
              }.buttonStyle(DeskButton())
            }
          }
        } else {
          PaperBlank(search: query)
        }
      }
    }
  }
}
