import Foundation
import Observation

struct EnglishMeaning: Decodable, Equatable {
  struct Entry: Decodable, Equatable {
    struct Meaning: Decodable, Equatable {
      let partOfSpeech: String
      let definitions: [String]
    }
    struct License: Decodable, Equatable {
      let name: String
      let url: String
    }
    let phonetic: String
    let meanings: [Meaning]
    let license: License
    let sourceUrls: [String]
  }
  let word: String
  let entries: [Entry]

  static func headword(_ text: String) -> String? {
    let edges = CharacterSet.whitespacesAndNewlines.union(.punctuationCharacters)
    let word = text.trimmingCharacters(in: edges).lowercased()
    guard word.utf16.count <= 80, word.wholeMatch(of: /[a-z]+(?:['’-][a-z]+)*/) != nil
    else { return nil }
    return word
  }
}

struct OriginalVerse: Decodable, Equatable {
  struct Word: Decodable, Equatable {
    let surface: String
    let lemma: String
    let strongs: [String]
    let morphology: [String]
  }
  struct Entry: Decodable, Equatable, Identifiable {
    let id: String
    let lemma: String
    let transliteration: String
    let definition: String
  }
  struct Example: Decodable, Equatable, Identifiable {
    let id: String
    let text: String
  }
  struct Occurrence: Decodable, Equatable, Identifiable {
    let id: String
    let references: [String]
    let examples: [Example]?
  }
  struct Source: Decodable, Equatable {
    let title: String
    let url: String
    let license: String
    let revision: String
    let sourceUrl: String
    let licenseUrl: String
    let attribution: String
  }
  let reference: String
  let originalId: String
  let language: String
  let edition: String
  let words: [Word]
  let entries: [Entry]
  let occurrences: [Occurrence]
  let notices: [String]
  let sources: [Source]

  var rightToLeft: Bool { language.hasPrefix("Hebrew") }
  func entries(for word: Word) -> [Entry] { entries.filter { word.strongs.contains($0.id) } }
  func occurrences(of word: Word) -> [Occurrence] {
    occurrences.filter { word.strongs.contains($0.id) }
  }
  func sound(of word: Word) -> String? {
    entries(for: word).first?.transliteration.nonEmpty
  }
}

extension String {
  var nonEmpty: String? { isEmpty ? nil : self }
}

@MainActor @Observable final class WordLookup {
  private(set) var meaning: EnglishMeaning?
  private(set) var localMeanings: [WordMeaning] = []
  private(set) var localWord: String?
  private(set) var defining = false
  private(set) var definingProblem: String?
  private(set) var verse: OriginalVerse?
  private(set) var loading = false
  private(set) var explanation = ""
  private(set) var explaining = false
  private(set) var problem: String?
  private(set) var explainProblem: String?
  private(set) var chosen: Int?
  @ObservationIgnored private var lookup = 0
  @ObservationIgnored private var request = 0

  var word: OriginalVerse.Word? {
    guard let verse, let chosen, verse.words.indices.contains(chosen) else { return nil }
    return verse.words[chosen]
  }

  func define(_ text: String, _ account: AccountReader, in story: Story? = nil, paragraph: Int = 0)
    async
  {
    lookup += 1
    let current = lookup
    meaning = nil
    localMeanings = []
    localWord = nil
    definingProblem = nil
    guard let word = EnglishMeaning.headword(text) else {
      defining = false
      definingProblem = "Choose one English word. The dictionary can’t look up a phrase."
      return
    }
    defining = true
    defer { if current == lookup { defining = false } }
    let sample = story ?? Story(title: word, paragraphs: [word])
    let line = sample.paragraphs.indices.contains(paragraph) ? paragraph : 0
    if let context = DefinitionContext(story: sample, paragraph: line, selection: word)
      ?? DefinitionContext(story: Story(title: word, paragraphs: [word]), paragraph: 0, selection: word),
      let found = try? await EnglishDictionary.shared.meanings(in: context),
      current == lookup, !Task.isCancelled, !found.isEmpty
    {
      localWord = word
      localMeanings = found
      return
    }
    guard account.owner != nil else {
      if current == lookup, !Task.isCancelled {
        localWord = word
        localMeanings = []
      }
      return
    }
    do {
      let result: EnglishMeaning = try await account.invoke(
        "action", "actions/bible:defineEnglishWord", ["word": word])
      guard current == lookup, !Task.isCancelled else { return }
      meaning = result
    } catch {
      guard current == lookup, !Task.isCancelled else { return }
      definingProblem = error.told("The English dictionary didn’t answer. Try again.")
    }
  }

  func load(_ reference: String, _ account: AccountReader) async {
    request += 1
    let current = request
    verse = nil
    chosen = nil
    explanation = ""
    explaining = false
    problem = nil
    guard let place = PassageReference(reference), place.verse != nil,
      place.verse == place.lastVerse
    else {
      loading = false
      problem = "Enter one verse, such as John 3:16."
      return
    }
    loading = true
    defer { if current == request { loading = false } }
    do {
      let result: OriginalVerse = try await account.invoke(
        "action", "actions/bible:originalWords", ["reference": place.text])
      guard current == request, !Task.isCancelled else { return }
      verse = result
    } catch {
      guard current == request, !Task.isCancelled else { return }
      problem =
        (error as? Refusal)?.reason
        ?? "Couldn’t load the original words for \(place.text). Try again, or choose another verse: some verses have no exact match in the original text."
    }
  }

  func choose(_ index: Int) {
    request += 1
    chosen = index
    explanation = ""
    explaining = false
    problem = nil
    explainProblem = nil
  }

  func explain(_ account: AccountReader) async {
    guard let verse, let chosen, !explaining else { return }
    struct Reply: Decodable { let explanation: String }
    request += 1
    let current = request
    explaining = true
    explanation = ""
    explainProblem = nil
    defer { if current == request { explaining = false } }
    do {
      let reply: Reply = try await account.invoke(
        "action", "actions/bible:explainOriginalWord",
        ["reference": verse.reference, "wordIndex": chosen])
      guard current == request, !Task.isCancelled else { return }
      explanation = reply.explanation
    } catch {
      guard current == request, !Task.isCancelled else { return }
      explainProblem = error.told(
        "Couldn’t explain this word. Check in Settings that a reading service is connected, then try again. The dictionary entries still work."
      )
    }
  }
}
