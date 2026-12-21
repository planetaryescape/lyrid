import Foundation

struct ImportCopy: Equatable {
  let sentence: String
  var detail: String?

  static func failure(_ reason: String?, epub: Bool) -> ImportCopy {
    let kind = epub ? "EPUB" : "PDF"
    switch reason {
    case "scanned" where !epub:
      return ImportCopy(
        sentence: "This PDF is scanned pages, with no text to read.",
        detail: "Lyrid can only read PDFs that contain text.")
    case "too_long" where !epub:
      return ImportCopy(
        sentence: "This PDF is longer than Lyrid can read.",
        detail: "It has more than 1,500 pages.")
    case "too_long":
      return ImportCopy(sentence: "This EPUB is larger or more complex than Lyrid can read.")
    case "empty":
      return ImportCopy(sentence: "Lyrid found no text it could read in this \(kind).")
    case "too_slow":
      return ImportCopy(
        sentence: "This \(kind) took too long to read.",
        detail: epub ? nil : "It may be too large or too complex.")
    case "protected":
      return ImportCopy(
        sentence: "This file is protected and can’t be read.",
        detail: "Choose a file without copy protection.")
    case "not_epub": return ImportCopy(sentence: "This file isn’t a valid EPUB.")
    default:
      return ImportCopy(
        sentence: "Lyrid couldn’t open this \(kind).",
        detail: epub
          ? "It may be damaged or unsupported." : "It may be damaged or locked with a password.")
    }
  }
}
