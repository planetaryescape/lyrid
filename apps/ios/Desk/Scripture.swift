import Foundation
import SwiftSoup

struct Scripture: Codable, Equatable {
  var reference: String
  var translation: String?
  var copyright: String?
  var displayVersionId: Int?

  var licensed: Bool { displayVersionId != nil }
  var mobileEdition: Int? {
    guard let id = displayVersionId, BibleEdition.mobileEditions[id] != nil else { return nil }
    return id
  }
}

struct BibleBook: Equatable {
  let id: String
  let name: String
  let chapters: Int

  static let all: [BibleBook] = """
    GEN Genesis 50|EXO Exodus 40|LEV Leviticus 27|NUM Numbers 36|DEU Deuteronomy 34|JOS Joshua 24|JDG Judges 21|RUT Ruth 4|1SA 1 Samuel 31|2SA 2 Samuel 24|1KI 1 Kings 22|2KI 2 Kings 25|1CH 1 Chronicles 29|2CH 2 Chronicles 36|EZR Ezra 10|NEH Nehemiah 13|EST Esther 10|JOB Job 42|PSA Psalms 150|PRO Proverbs 31|ECC Ecclesiastes 12|SNG Song of Solomon 8|ISA Isaiah 66|JER Jeremiah 52|LAM Lamentations 5|EZK Ezekiel 48|DAN Daniel 12|HOS Hosea 14|JOL Joel 3|AMO Amos 9|OBA Obadiah 1|JON Jonah 4|MIC Micah 7|NAM Nahum 3|HAB Habakkuk 3|ZEP Zephaniah 3|HAG Haggai 2|ZEC Zechariah 14|MAL Malachi 4|MAT Matthew 28|MRK Mark 16|LUK Luke 24|JHN John 21|ACT Acts 28|ROM Romans 16|1CO 1 Corinthians 16|2CO 2 Corinthians 13|GAL Galatians 6|EPH Ephesians 6|PHP Philippians 4|COL Colossians 4|1TH 1 Thessalonians 5|2TH 2 Thessalonians 3|1TI 1 Timothy 6|2TI 2 Timothy 4|TIT Titus 3|PHM Philemon 1|HEB Hebrews 13|JAS James 5|1PE 1 Peter 5|2PE 2 Peter 3|1JN 1 John 5|2JN 2 John 1|3JN 3 John 1|JUD Jude 1|REV Revelation 22
    """.split(separator: "|").map { entry in
      let words = entry.split(whereSeparator: \.isWhitespace)
      return BibleBook(
        id: String(words[0]), name: words[1..<words.count - 1].joined(separator: " "),
        chapters: Int(words[words.count - 1]) ?? 1)
    }
}

struct BiblePlace: Equatable {
  let book: Int
  let chapter: Int
  let lastChapter: Int
  let wholeChapter: Bool
  var name: BibleBook { BibleBook.all[book] }

  init?(_ reference: String) {
    let pattern = /^(.*?)\s+(\d{1,3})(?:(:\d{1,3}.*)|\s*[-–]\s*(\d{1,3}))?$/
    guard let match = reference.trimmingCharacters(in: .whitespaces).wholeMatch(of: pattern),
      let chapter = Int(match.output.2)
    else { return nil }
    let wanted = match.output.1.replacing(".", with: "").lowercased()
    guard
      let book = BibleBook.all.firstIndex(where: {
        $0.name.lowercased() == wanted || $0.id.lowercased() == wanted
          || ($0.id == "PSA" && wanted == "psalm") || ($0.id == "SNG" && wanted == "song of songs")
      }), (1...BibleBook.all[book].chapters).contains(chapter)
    else { return nil }
    self.book = book
    self.chapter = chapter
    lastChapter = match.output.4.flatMap { Int($0) } ?? chapter
    wholeChapter = match.output.3 == nil
  }

  var previous: String? {
    if chapter > 1 { return "\(name.name) \(chapter - 1)" }
    guard book > 0 else { return nil }
    let earlier = BibleBook.all[book - 1]
    return "\(earlier.name) \(earlier.chapters)"
  }

  var next: String? {
    if lastChapter < name.chapters { return "\(name.name) \(lastChapter + 1)" }
    guard book + 1 < BibleBook.all.count else { return nil }
    return "\(BibleBook.all[book + 1].name) 1"
  }
}

struct EditionVerse: Equatable {
  var places: [String]
  var heading: String?
  var text: String
  var notes: [String]
}

enum EditionText {
  static func verses(_ html: String, reference: String) -> [EditionVerse] {
    guard let place = BiblePlace(reference), let body = try? SwiftSoup.parse(html).body() else {
      return []
    }
    let reader = VerseReader(book: place.name.id, chapter: place.chapter)
    try? body.traverse(reader)
    return reader.finish()
  }

  static func place(ofLine line: String) -> String? {
    guard let match = line.prefixMatch(of: /(\d{1,3}):(\d{1,3})\s/) else { return nil }
    return "\(match.output.1).\(match.output.2)"
  }

  static func matched(_ verses: [EditionVerse], to lines: [String]) -> [Int: EditionVerse] {
    var found = [Int: EditionVerse]()
    var start = 0
    for (index, line) in lines.enumerated() {
      guard let place = place(ofLine: line),
        let verse = verses[start...].firstIndex(where: { $0.places.contains(place) })
      else { continue }
      found[index] = verses[verse]
      start = verse + 1
    }
    return found
  }
}

private final class VerseReader: NodeVisitor {
  private static let headings: Set = [
    "h1", "h2", "h3", "h4", "h5", "h6", "s", "s1", "s2", "s3", "ms", "ms1", "ms2", "mt", "mt1",
    "mt2", "d", "sp", "r", "mr", "cl",
  ]
  private static let notes: Set = ["yv-n", "footnote"]
  private let book: String
  private var chapter: Int
  private var number = 0
  private var verses = [EditionVerse]()
  private var place: [String]?
  private var buffer = ""
  private var footnote = ""
  private var footnotes = [String]()
  private var heading = ""
  private var skipping = 0
  private var titling = 0
  private var noting = 0

  init(book: String, chapter: Int) {
    self.book = book
    self.chapter = chapter
  }

  func head(_ node: Node, _ level: Int) {
    if let words = node as? TextNode {
      let text = words.getWholeText()
      if noting > 0 {
        footnote += text
      } else if titling > 0 {
        heading += text
      } else if skipping == 0 && place != nil {
        buffer += text
      }
      return
    }
    guard let element = node as? Element else { return }
    if isNote(element) { noting += 1 }
    if isHeading(element) { begin() }
    if isHeading(element) { titling += 1 }
    if isLabel(element) { skipping += 1 }
    if noting == 0 && titling == 0 { mark(element) }
    if element.isBlock() || element.tagName() == "br" { newline() }
  }

  func tail(_ node: Node, _ level: Int) {
    guard let element = node as? Element else { return }
    if isLabel(element) { skipping -= 1 }
    if isHeading(element) {
      titling -= 1
      heading += " "
    }
    if isNote(element) {
      noting -= 1
      if noting == 0 {
        let note = Self.clean(footnote)
        if !note.isEmpty { footnotes.append(note) }
        footnote = ""
      }
    }
    if element.isBlock() { newline() }
  }

  func finish() -> [EditionVerse] {
    begin()
    return verses
  }

  private func newline() {
    if noting == 0, titling == 0, !buffer.isEmpty, !buffer.hasSuffix("\n") { buffer += "\n" }
  }

  private func classes(_ element: Element) -> Set<String> {
    Set(((try? element.className()) ?? "").split(whereSeparator: \.isWhitespace).map(String.init))
  }

  private func isNote(_ element: Element) -> Bool {
    !classes(element).isDisjoint(with: Self.notes) || element.hasAttr("data-verse-footnote")
  }

  private func isHeading(_ element: Element) -> Bool {
    Self.headings.contains(element.tagName()) && element.tagName() != "s"
      || !classes(element).isDisjoint(with: Self.headings)
  }

  private func isLabel(_ element: Element) -> Bool {
    element.tagName() == "sup" || classes(element).contains("yv-vlbl")
  }

  private func mark(_ element: Element) {
    let usfm = (try? element.attr("data-usfm")) ?? ""
    let written = usfm.isEmpty && element.tagName() == "p" ? element.id() : usfm
    let places = written.split(whereSeparator: \.isWhitespace).compactMap { item -> String? in
      let parts = item.split(separator: ".")
      return parts.count == 3 && parts[0] == book ? "\(parts[1]).\(parts[2])" : nil
    }
    if !places.isEmpty {
      start(places)
    } else if classes(element).contains("yv-v"), let value = try? element.attr("v") {
      let numbers = value.split(separator: "-").compactMap { Int($0) }
      guard let first = numbers.first, (1...176).contains(first) else { return }
      if first < number { chapter += 1 }
      number = numbers.last ?? first
      let chapter = chapter
      start((first...max(first, number)).map { "\(chapter).\($0)" })
    }
  }

  private func start(_ places: [String]) {
    guard place != places else { return }
    begin()
    place = places
  }

  private func begin() {
    let text = buffer.split(separator: "\n").map(Self.clean).filter { !$0.isEmpty }
      .joined(separator: "\n")
    if let place {
      if let last = verses.indices.last, verses[last].places == place {
        if !text.isEmpty { verses[last].text += "\n" + text }
        verses[last].notes += footnotes
        footnotes = []
      } else if !text.isEmpty {
        let title = Self.clean(heading)
        verses.append(
          EditionVerse(
            places: place, heading: title.isEmpty ? nil : title, text: text, notes: footnotes))
        heading = ""
        footnotes = []
      }
    }
    buffer = ""
  }

  private static func clean(_ text: some StringProtocol) -> String {
    text.split(whereSeparator: \.isWhitespace).joined(separator: " ")
  }
}
