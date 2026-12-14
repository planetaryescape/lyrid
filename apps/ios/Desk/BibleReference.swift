import Foundation

struct BibleReference: Equatable, Sendable {
  let reference: String
  let minutes: Int

  init?(_ text: String) {
    guard text.count <= 160,
      let match = text.trimmed.lowercased().wholeMatch(
        of:
          #/([1-3]?\s*[a-z][a-z .]*?)\s*(\d{1,3})(?::(\d{1,3})(?:\s*[-–]\s*(\d{1,3}))?|\s*[-–]\s*(\d{1,3}))?/#
      ), let book = Book.named(String(match.1)), let chapter = Int(match.2)
    else { return nil }
    let last = match.5.flatMap { Int($0) } ?? chapter
    let verse = match.3.flatMap { Int($0) }
    let end = match.4.flatMap { Int($0) } ?? verse
    guard chapter >= 1, last >= chapter, last <= book.chapters, last - chapter <= 2 else {
      return nil
    }
    var place = "\(book.title) \(chapter)"
    var verses = (last - chapter + 1) * 28
    if let verse, let end {
      guard verse >= 1, end >= verse, end <= 176 else { return nil }
      place += ":\(verse)" + (end == verse ? "" : "-\(end)")
      verses = end - verse + 1
    } else if last != chapter {
      place += "-\(last)"
    }
    reference = place
    minutes = Self.known[place] ?? max(1, Int((Double(verses * 25) / 200).rounded(.up)))
  }

  private static let known = [
    "Psalms 23": 1, "Matthew 6:19-34": 3, "Philippians 4": 3, "1 Corinthians 13": 2, "James 1": 4,
    "Luke 15": 5, "Romans 8": 6, "Matthew 5-7": 15, "Genesis 1-3": 12, "John 1-3": 18,
    "Ruth 1-3": 12, "Exodus 1-3": 14, "Psalms 139": 3, "Ecclesiastes 3": 3, "Hebrews 11": 6,
    "Isaiah 40": 5,
  ]

  struct Book: Sendable {
    let id: String
    let title: String
    let chapters: Int
    let name: String

    init(_ id: String, _ title: String, _ chapters: Int) {
      self.id = id.lowercased()
      self.title = title
      self.chapters = chapters
      name = Self.fold(title)
    }

    static func named(_ text: String) -> Book? {
      let name = fold(text)
      let wanted = name == "psalm" ? "psalms" : name == "songofsongs" ? "songofsolomon" : name
      if let book = all.first(where: { $0.name == wanted || $0.id == wanted }) { return book }
      guard name.count >= 5 else { return nil }
      let near = all.filter { Self.near(name, $0.name) }
      return near.count == 1 ? near[0] : nil
    }

    private static func fold(_ text: String) -> String {
      text.lowercased().filter { $0 != "." && !$0.isWhitespace }
    }

    private static func near(_ first: String, _ second: String) -> Bool {
      let a = Array(first)
      let b = Array(second)
      guard number(a) == number(b) else { return false }
      if single(a) == single(b) { return true }
      guard abs(a.count - b.count) <= 1 else { return false }
      if a.count != b.count {
        let (short, long) = a.count < b.count ? (a, b) : (b, a)
        return long.indices.contains { index in
          var copy = long
          copy.remove(at: index)
          return copy == short
        }
      }
      let different = a.indices.filter { a[$0] != b[$0] }
      if different.count == 1 { return true }
      guard different.count == 2, different[1] == different[0] + 1 else { return false }
      return a[different[0]] == b[different[1]] && a[different[1]] == b[different[0]]
    }

    private static func number(_ text: [Character]) -> Character? {
      text.first.flatMap { "123".contains($0) ? $0 : nil }
    }

    private static func single(_ text: [Character]) -> [Character] {
      text.reduce(into: []) { if $0.last != $1 { $0.append($1) } }
    }

    static let all: [Book] = [
      Book("GEN", "Genesis", 50),
      Book("EXO", "Exodus", 40),
      Book("LEV", "Leviticus", 27),
      Book("NUM", "Numbers", 36),
      Book("DEU", "Deuteronomy", 34),
      Book("JOS", "Joshua", 24),
      Book("JDG", "Judges", 21),
      Book("RUT", "Ruth", 4),
      Book("1SA", "1 Samuel", 31),
      Book("2SA", "2 Samuel", 24),
      Book("1KI", "1 Kings", 22),
      Book("2KI", "2 Kings", 25),
      Book("1CH", "1 Chronicles", 29),
      Book("2CH", "2 Chronicles", 36),
      Book("EZR", "Ezra", 10),
      Book("NEH", "Nehemiah", 13),
      Book("EST", "Esther", 10),
      Book("JOB", "Job", 42),
      Book("PSA", "Psalms", 150),
      Book("PRO", "Proverbs", 31),
      Book("ECC", "Ecclesiastes", 12),
      Book("SNG", "Song of Solomon", 8),
      Book("ISA", "Isaiah", 66),
      Book("JER", "Jeremiah", 52),
      Book("LAM", "Lamentations", 5),
      Book("EZK", "Ezekiel", 48),
      Book("DAN", "Daniel", 12),
      Book("HOS", "Hosea", 14),
      Book("JOL", "Joel", 3),
      Book("AMO", "Amos", 9),
      Book("OBA", "Obadiah", 1),
      Book("JON", "Jonah", 4),
      Book("MIC", "Micah", 7),
      Book("NAM", "Nahum", 3),
      Book("HAB", "Habakkuk", 3),
      Book("ZEP", "Zephaniah", 3),
      Book("HAG", "Haggai", 2),
      Book("ZEC", "Zechariah", 14),
      Book("MAL", "Malachi", 4),
      Book("MAT", "Matthew", 28),
      Book("MRK", "Mark", 16),
      Book("LUK", "Luke", 24),
      Book("JHN", "John", 21),
      Book("ACT", "Acts", 28),
      Book("ROM", "Romans", 16),
      Book("1CO", "1 Corinthians", 16),
      Book("2CO", "2 Corinthians", 13),
      Book("GAL", "Galatians", 6),
      Book("EPH", "Ephesians", 6),
      Book("PHP", "Philippians", 4),
      Book("COL", "Colossians", 4),
      Book("1TH", "1 Thessalonians", 5),
      Book("2TH", "2 Thessalonians", 3),
      Book("1TI", "1 Timothy", 6),
      Book("2TI", "2 Timothy", 4),
      Book("TIT", "Titus", 3),
      Book("PHM", "Philemon", 1),
      Book("HEB", "Hebrews", 13),
      Book("JAS", "James", 5),
      Book("1PE", "1 Peter", 5),
      Book("2PE", "2 Peter", 3),
      Book("1JN", "1 John", 5),
      Book("2JN", "2 John", 1),
      Book("3JN", "3 John", 1),
      Book("JUD", "Jude", 1),
      Book("REV", "Revelation", 22),
    ]
  }
}
