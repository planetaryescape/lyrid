import SwiftUI

struct OriginalWords: View {
  let lookup: WordLookup
  @Binding var place: String
  @Environment(AccountReader.self) private var account

  var body: some View {
    Section("Original language") {
      Text(
        "These are the words of the source text. No link between an English word and an original word is assumed. Choose a word to see its pronunciation and dictionary entry."
      ).font(.footnote).foregroundStyle(DeskColor.muted)
      PaperField("Single verse") {
        TextField("John 3:16", text: $place, prompt: .quiet("John 3:16")).autocorrectionDisabled()
          .onSubmit(load)
      }
      Button(lookup.loading ? "Loading words…" : "Load original words", action: load)
        .buttonStyle(DeskButton()).disabled(lookup.loading || place.trimmed.isEmpty)
      if let problem = lookup.problem { Problem(problem) }
      if let verse = lookup.verse { words(verse) }
    }
    if let verse = lookup.verse {
      if let word = lookup.word { entry(word, in: verse) }
      notices(verse)
    }
  }

  @ViewBuilder private func words(_ verse: OriginalVerse) -> some View {
    VStack(alignment: .leading, spacing: 2) {
      Text("\(verse.reference) · \(verse.edition)")
      Text("Original verse: \(PassageReference.label(verse.originalId))")
    }.font(.footnote).foregroundStyle(DeskColor.muted)
    LazyVGrid(columns: [GridItem(.adaptive(minimum: 92), spacing: 8)], spacing: 8) {
      ForEach(verse.words.indices, id: \.self) { index in token(index, in: verse) }
    }
    .environment(\.layoutDirection, verse.rightToLeft ? .rightToLeft : .leftToRight)
    .padding(.vertical, 6)
    if lookup.chosen == nil {
      Text("Choose an original word above.").font(.subheadline).foregroundStyle(DeskColor.muted)
    }
  }

  private func token(_ index: Int, in verse: OriginalVerse) -> some View {
    let word = verse.words[index]
    let sound = verse.sound(of: word)
    let here = lookup.chosen == index
    return Button {
      lookup.choose(index)
    } label: {
      VStack(spacing: 2) {
        Text(sound ?? "Word \(index + 1)").font(.caption)
        Text(word.surface).font(.system(.title3, design: .serif))
      }
      .padding(8).frame(maxWidth: .infinity, minHeight: 52)
      .foregroundStyle(here ? DeskColor.page : DeskColor.ink)
      .background(here ? DeskColor.ink : DeskColor.chip, in: .rect(cornerRadius: 6))
      .contentShape(Rectangle())
    }
    .buttonStyle(.plain)
    .accessibilityLabel("Original word \(index + 1): \(sound ?? word.surface)")
    .accessibilityAddTraits(here ? .isSelected : [])
  }

  private func entry(_ word: OriginalVerse.Word, in verse: OriginalVerse) -> some View {
    Section("Chosen word") {
      VStack(alignment: .leading, spacing: 4) {
        Text(word.surface).font(.system(.title2, design: .serif))
        Text(word.strongs.joined(separator: ", ").nonEmpty ?? "No verified Strong’s number")
        Text("Lemma tag: \(word.lemma.nonEmpty ?? "see the dictionary entry")")
        Text("Morphology: \(word.morphology.joined(separator: " / ").nonEmpty ?? "not supplied")")
      }.font(.subheadline)
      ForEach(verse.entries(for: word)) { entry in
        VStack(alignment: .leading, spacing: 6) {
          Text("\(entry.id) · \(entry.lemma) \(entry.transliteration)")
            .font(.subheadline.weight(.medium))
          Text(entry.definition).font(.system(.body, design: .serif)).lineSpacing(5)
            .textSelection(.enabled)
        }
      }
      ForEach(verse.occurrences(of: word)) { item in examples(item) }
      Button(lookup.explaining ? "Explaining the word…" : "Explain this original word") {
        Task { await lookup.explain(account) }
      }.buttonStyle(DeskButton()).disabled(lookup.explaining || lookup.loading)
      if let explainProblem = lookup.explainProblem { Problem(explainProblem) }
      if !lookup.explanation.isEmpty {
        Text(lookup.explanation).font(.system(.body, design: .serif)).lineSpacing(6)
          .textSelection(.enabled)
      }
    }
  }

  @ViewBuilder private func examples(_ item: OriginalVerse.Occurrence) -> some View {
    if item.references.isEmpty {
      Text("No other examples of \(item.id) were found in this book.").font(.subheadline)
    } else {
      DisclosureGroup("Other \(item.id) examples in this book") {
        ForEach(item.examples ?? []) { example in
          VStack(alignment: .leading, spacing: 4) {
            Text(PassageReference.label(example.id)).font(.caption).foregroundStyle(DeskColor.muted)
            Text(example.text).font(.system(.body, design: .serif))
          }.padding(.vertical, 4)
        }
      }.font(.subheadline)
    }
  }

  private func notices(_ verse: OriginalVerse) -> some View {
    Section("Sources and limits") {
      ForEach(verse.notices, id: \.self) { Text($0) }
      ForEach(verse.sources, id: \.url) { source in
        VStack(alignment: .leading, spacing: 4) {
          SourceLink(source.title, source.url)
          Text(source.license)
          Text("Revision: \(source.revision)")
          Text(source.attribution)
          SourceLink("Exact source text", source.sourceUrl)
          SourceLink("License terms", source.licenseUrl)
        }
      }
    }.font(.footnote).foregroundStyle(DeskColor.muted)
  }

  private func load() {
    guard !lookup.loading, !place.trimmed.isEmpty else { return }
    Task { await lookup.load(place, account) }
  }
}
