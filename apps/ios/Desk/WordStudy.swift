import SwiftUI

struct WordStudy: View {
  let story: Story
  let paragraph: Int
  let word: String?
  @Environment(AccountReader.self) private var account
  @Environment(\.dismiss) private var dismiss
  @State private var lookup = WordLookup()
  @State private var english: String
  @State private var place: String

  init(story: Story, paragraph: Int, word: String?) {
    self.story = story
    self.paragraph = paragraph
    self.word = word
    _english = State(initialValue: word?.trimmed ?? "")
    _place = State(initialValue: Self.verse(of: paragraph, in: story))
  }

  static func verse(of paragraph: Int, in story: Story) -> String {
    guard let passage = story.passage else { return story.scripture?.reference ?? "" }
    guard let verse = story.studyVerses.first(where: { $0.paragraph == paragraph }) else {
      return "\(passage.book.name) \(passage.chapter):\(passage.verse ?? 1)"
    }
    return "\(passage.book.name) \(verse.label)"
  }

  var body: some View {
    NavigationStack {
      PaperList {
        Section("English meaning") {
          PaperField("English word") {
            TextField(
              "One word from the verse", text: $english, prompt: .quiet("One word from the verse")
            ).plainInput()
              .onSubmit(define)
          }
          Button(lookup.defining ? "Looking up the word…" : "Define", action: define)
            .buttonStyle(DeskButton())
            .disabled(lookup.defining || english.trimmed.isEmpty)
          if let problem = lookup.definingProblem { Problem(problem) }
          if !lookup.localMeanings.isEmpty {
            VStack(alignment: .leading, spacing: 12) {
              ForEach(lookup.localMeanings) { item in
                VStack(alignment: .leading, spacing: 4) {
                  Text(
                    item.word == lookup.localWord?.lowercased()
                      ? item.heading : item.word + " · " + item.heading
                  ).font(.subheadline.italic()).foregroundStyle(DeskColor.pencil)
                  Text(item.definition).font(.system(.body, design: .serif)).lineSpacing(5)
                    .textSelection(.enabled)
                }
              }
              Text("Open English Wordnet · 2026").font(.footnote).foregroundStyle(DeskColor.muted)
              Text(
                "General meanings. They are not checked against this verse or its original language."
              )
              .font(.footnote).foregroundStyle(DeskColor.muted)
            }.padding(.vertical, 4)
          } else if let word = lookup.localWord, lookup.meaning == nil {
            Text("No English dictionary entry was found for “\(word)”.")
          }
          if let meaning = lookup.meaning { EnglishEntries(meaning: meaning) }
          Text(
            "An English dictionary meaning does not say which Greek or Hebrew word it translates."
          ).font(.footnote).foregroundStyle(DeskColor.muted)
        }
        OriginalWords(lookup: lookup, place: $place)
      }
      .navigationTitle(word?.trimmed.nonEmpty.map { "Word study · \($0)" } ?? "Word study")
      .navigationBarTitleDisplayMode(.inline)
      .toolbar { Button("Done") { dismiss() } }.escape { dismiss() }
    }
    .tint(DeskColor.ink).foregroundStyle(DeskColor.ink).presentationBackground(DeskColor.page)
    .task(id: account.owner) {
      if lookup.localMeanings.isEmpty, lookup.meaning == nil, word?.trimmed.isEmpty == false {
        await lookup.define(english, account, in: story, paragraph: paragraph)
      }
    }
  }

  private func define() {
    guard !lookup.defining, !english.trimmed.isEmpty else { return }
    Task { await lookup.define(english, account, in: story, paragraph: paragraph) }
  }
}

struct EnglishEntries: View {
  let meaning: EnglishMeaning

  var body: some View {
    if meaning.entries.isEmpty {
      Text("No English dictionary entry was found for “\(meaning.word)”.")
    }
    ForEach(meaning.entries.indices, id: \.self) { index in
      let entry = meaning.entries[index]
      VStack(alignment: .leading, spacing: 10) {
        if !entry.phonetic.isEmpty { Text(entry.phonetic).foregroundStyle(DeskColor.muted) }
        ForEach(entry.meanings.indices, id: \.self) { item in
          let sense = entry.meanings[item]
          VStack(alignment: .leading, spacing: 6) {
            Text(sense.partOfSpeech).font(.subheadline.weight(.medium))
            ForEach(sense.definitions.indices, id: \.self) { line in
              Text(sense.definitions[line]).font(.system(.body, design: .serif)).lineSpacing(5)
            }
          }
        }
        ForEach(entry.sourceUrls, id: \.self) { SourceLink("Wiktionary", $0) }
        Text("From Free Dictionary API").font(.footnote).foregroundStyle(DeskColor.muted)
        SourceLink(entry.license.name, entry.license.url)
        Text("General meanings. They are not checked against this verse or its original language.")
          .font(.footnote).foregroundStyle(DeskColor.muted)
      }.padding(.vertical, 4)
    }
  }
}

struct SourceLink: View {
  private let title: String
  private let address: String

  init(_ title: String, _ address: String) {
    self.title = title
    self.address = address
  }

  var body: some View {
    if let url = URL(string: address), url.scheme == "https" {
      Link(title, destination: url).underline().font(.footnote).frame(minHeight: 44)
        .buttonStyle(.borderless)
    }
  }
}
