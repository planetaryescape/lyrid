import SwiftUI

struct RoomWords: Decodable {
  struct Letter: Decodable {
    let letter: String
    let hasWords: Bool
  }
  struct Head: Decodable {
    let wordKey, preview: String
    let occurrences: Int
  }
  struct Index: Decodable {
    let page: [Head]
    let done, partial: Bool
    let after: String?

    var noMatches: Bool { page.isEmpty && done && !partial }
  }
  struct Lookup: Decodable {
    let _id, articleId, word, sentence, sense: String
    let articleTitle: String?
    let articleGone: Bool
    let unitIndex, paragraphIndex: Int?
    let createdAt: Double

    var place: Notebook.Place? {
      guard !articleGone else { return nil }
      return Notebook.Place(
        article: articleId, quote: sentence, paragraph: paragraphIndex, unit: unitIndex)
    }

    func matches(_ query: String) -> Bool {
      let query = query.trimmingCharacters(in: .whitespacesAndNewlines)
      return query.isEmpty || word.localizedStandardContains(query)
        || sense.localizedStandardContains(query)
    }
  }
  struct Page: Decodable {
    let page: [Lookup]
    let isDone: Bool
    let continueCursor: String
    let partial: Bool?
  }
  struct Count: Decodable {
    let count: Int
    let done, partial: Bool
    let cursor: String?
  }
  let total, month: Int
  let complete, monthComplete: Bool
  let monthCursor: String?
  let letters: [Letter]

  static func options(_ cursor: String?, size: Int) -> [String: Any] {
    ["cursor": (cursor as Any?) ?? NSNull(), "numItems": size]
  }
}

struct RoomDictionary: View {
  @Environment(AccountReader.self) private var account
  let date: RoomDate
  let open: (Story) -> Void
  let visit: (URL) -> Void
  @State private var query = ""
  @State private var settled = ""
  @State private var letter = ""
  @State private var revision = 0
  @State private var preparing = false
  @State private var failure: String?
  @FocusState private var typing: Bool

  private var args: [String: Any] {
    ["monthStart": date.monthStart, "monthEnd": date.monthEnd]
  }

  var body: some View {
    VStack(alignment: .leading, spacing: 18) {
      TextField(
        "Search words and meanings", text: $query, prompt: .quiet("Search words and meanings")
      )
      .autocorrectionDisabled().textInputAutocapitalization(.never)
      .padding(.horizontal, 16).frame(minHeight: 46).background(DeskColor.chip, in: .capsule)
      .submitLabel(.search).onSubmit { settled = query }
      .focused($typing)
      .task(id: query) {
        do {
          try await Task.sleep(for: .milliseconds(300))
          settled = query
        } catch {}
      }
      RoomPanel("Dictionary", "dictionary:summary", args) { (summary: RoomWords) in
        if summary.complete && summary.total == 0 {
          PaperBlank(
            "No words yet", systemImage: "character.book.closed",
            description: Text(
              "Choose Define while reading an account article to save a word with its original sentence."
            ))
        } else {
          RoomWordCount(summary: summary, args: args)
          if summary.complete {
            PaperMenu(
              title: "Initial letter", shown: letter.isEmpty ? "All letters" : letter,
              selection: $letter
            ) {
              Text("All letters").tag("")
              ForEach(summary.letters.filter(\.hasWords), id: \.letter) { value in
                Text(value.letter).tag(value.letter)
              }
            }
          } else {
            Text("Your older words aren’t sorted yet. Search covers only the page below.")
            Button("Sort more words") { prepare() }.buttonStyle(RoomyButton()).disabled(
              preparing)
            if preparing { ProgressView("Sorting words") }
            if let failure { Text(failure) }
          }
          if query.utf8.count > 256 {
            Text("Shorten your search.")
          } else if query != settled {
            ProgressView("Searching")
          } else if summary.complete {
            RoomHeads(query: settled, letter: letter, open: open, visit: visit).id([
              settled, letter,
            ])
          } else {
            RoomSenses(wordKey: nil, query: settled, open: open, visit: visit)
          }
        }
      }.id(revision)
    }
    .listKeys(search: $typing)
  }

  private func prepare() {
    guard !preparing, let owner = account.owner else { return }
    preparing = true
    failure = nil
    Task {
      defer { preparing = false }
      guard account.owner == owner else { return }
      do {
        try await account.send("dictionary:preparePage", [:])
        if account.owner == owner { revision += 1 }
      } catch {
        failure = "Couldn’t sort your words. \(error.plain)"
      }
    }
  }
}

private struct RoomPartial: View {
  @Environment(\.refreshRoom) private var refreshRoom

  var body: some View {
    VStack(alignment: .leading, spacing: 4) {
      Text("Some words may be missing.").foregroundStyle(DeskColor.muted)
      Button("Check again", action: refreshRoom).buttonStyle(DeskLink())
    }
  }
}

private struct RoomWordCount: View {
  @Environment(\.refreshRoom) private var refreshRoom
  @Environment(AccountReader.self) private var account
  let summary: RoomWords
  let args: [String: Any]
  @State private var count: RoomWords.Count?
  @State private var extra = 0
  @State private var loading = false
  @State private var failure: String?

  var body: some View {
    let complete = count.map { $0.done && !$0.partial } ?? summary.monthComplete
    let total = summary.total == 1 ? "1 word" : "\(summary.total) words"
    VStack(alignment: .leading) {
      Text(
        "\(summary.complete ? "" : "At least ")\(total) · \(complete ? "" : "at least ")\(summary.month + extra) new this month"
      )
      .font(.system(.title3, design: .serif))
      if summary.complete && !complete {
        if let cursor = count == nil ? summary.monthCursor : count?.cursor {
          Button("Count more words") { loading = true }.buttonStyle(RoomyButton()).disabled(loading)
            .task(id: loading) {
              guard loading else { return }
              defer { loading = false }
              failure = nil
              do {
                var request = args
                request["paginationOpts"] = RoomWords.options(cursor, size: 256)
                let next: RoomWords.Count = try await account.query(
                  "dictionary:monthCount", request)
                try Task.checkCancellation()
                count = next
                extra += next.count
              } catch {
                if !Task.isCancelled { failure = error.plain }
              }
            }
          if loading { ProgressView("Counting") }
          if let failure { Text(failure) }
        } else {
          Button("Count again", action: refreshRoom).buttonStyle(RoomyButton())
        }
      }
    }
  }
}

private struct RoomHeads: View {
  let query, letter: String
  let open: (Story) -> Void
  let visit: (URL) -> Void
  @State private var cursors = [String]()
  @State private var cursor: String?
  @State private var expanded = Set<String>()

  private func unfold(_ word: String) {
    if expanded.remove(word) == nil { expanded.insert(word) }
  }

  var body: some View {
    var args: [String: Any] = ["query": query, "after": (cursors.last as Any?) ?? NSNull()]
    if !letter.isEmpty { args["letter"] = letter }
    return RoomPanel("Words", "dictionary:headwords", args) { (index: RoomWords.Index) in
      VStack(alignment: .leading, spacing: 16) {
        if index.partial { RoomPartial() }
        if index.page.isEmpty {
          if index.noMatches {
            Text(cursors.isEmpty ? "No words or meanings match." : "No further matches.")
          } else if !index.done {
            Text("No matches in this group. More words remain to search.")
          }
        }
        ForEach(index.page, id: \.wordKey) { head in
          Divider()
          RoomEntry(
            head: head, open: open, visit: visit,
            expanded: Binding(
              get: { expanded.contains(head.wordKey) }, set: { _ in unfold(head.wordKey) })
          )
          .listCursor(cursor == head.wordKey).id(head.wordKey)
        }
        RoomPaging(
          cursors: $cursors, next: index.done ? nil : index.after,
          label: query.isEmpty ? "Next words" : "Keep searching")
      }
      .listKeys(
        index.page.map { head in
          ListStop(id: head.wordKey) { gently { unfold(head.wordKey) } }
        }, at: $cursor)
    }.id(cursors.last)
  }
}

private struct RoomEntry: View {
  let head: RoomWords.Head
  let open: (Story) -> Void
  let visit: (URL) -> Void
  @Binding var expanded: Bool

  var body: some View {
    DisclosureGroup(isExpanded: $expanded) {
      if expanded {
        RoomSenses(wordKey: head.wordKey, query: "", open: open, visit: visit)
      }
    } label: {
      VStack(alignment: .leading, spacing: 6) {
        Text(head.wordKey).font(.system(.title2, design: .serif, weight: .semibold))
        if !expanded { Text(head.preview).foregroundStyle(DeskColor.muted).lineLimit(3) }
        if head.occurrences > 1 {
          Text("Looked up \(head.occurrences) times").font(.footnote).foregroundStyle(
            DeskColor.muted)
        }
      }.multilineTextAlignment(.leading).frame(minHeight: 44)
    }
  }
}

private struct RoomSenses: View {
  let wordKey: String?
  let query: String
  let open: (Story) -> Void
  let visit: (URL) -> Void
  @State private var cursors = [String]()

  var body: some View {
    let path = wordKey == nil ? "dictionary:page" : "dictionary:senses"
    var args: [String: Any] = [
      "paginationOpts": RoomWords.options(cursors.last, size: wordKey == nil ? 40 : 4)
    ]
    if let wordKey { args["wordKey"] = wordKey }
    return RoomPanel("Definitions", path, args) { (page: RoomWords.Page) in
      let entries = page.page.filter { $0.matches(query) }
      VStack(alignment: .leading, spacing: 16) {
        if page.partial == true { RoomPartial() }
        if entries.isEmpty { Text("No matching definitions on this page.") }
        ForEach(entries, id: \._id) { entry in
          VStack(alignment: .leading, spacing: 8) {
            if wordKey == nil { Text(entry.word).font(.system(.title2, design: .serif)) }
            Text(entry.sense).textSelection(.enabled)
            Text(entry.sentence).font(.system(.body, design: .serif)).italic().textSelection(
              .enabled)
            if let place = entry.place {
              RoomArticle(
                title: entry.articleTitle ?? "Open original", place: place, open: open,
                visit: visit)
            } else {
              Text("The original article was removed.").foregroundStyle(DeskColor.muted)
            }
            Text(Date(timeIntervalSince1970: entry.createdAt / 1000), style: .date)
              .font(.footnote).foregroundStyle(DeskColor.muted)
          }
        }
        RoomPaging(
          cursors: $cursors, next: page.isDone ? nil : page.continueCursor,
          label: "Next definitions")
      }.padding(.vertical, 8)
    }.id(cursors.last)
  }
}

private struct RoomPaging: View {
  @Binding var cursors: [String]
  let next: String?
  let label: String

  var body: some View {
    if !cursors.isEmpty || next != nil {
      ViewThatFits(in: .horizontal) {
        HStack { buttons }.fixedSize(horizontal: true, vertical: false)
        VStack(alignment: .leading) { buttons }
      }
    }
  }

  @ViewBuilder private var buttons: some View {
    if !cursors.isEmpty {
      Button("Previous") { if !cursors.isEmpty { cursors.removeLast() } }.buttonStyle(RoomyButton())
    }
    if let next {
      Button(label) { cursors.append(next) }.buttonStyle(RoomyButton())
    }
  }
}
