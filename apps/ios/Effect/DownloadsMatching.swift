import Foundation

public enum DownloadsMatching {
  public static let maxFields = ReaderMapMatching.maxParagraphs
  public static let maxUTF16 = ReaderMapMatching.maxUTF16

  public enum Failure: Error, Equatable {
    case tooLarge
  }

  public static func source(author: String?, url: URL?) -> String {
    if let author, !author.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
      return author
    }
    return url?.host()?.replacingOccurrences(of: "www.", with: "") ?? "On my device"
  }

  public static func match(query: String, fields: [String]) -> Result<[Bool], Failure> {
    var units = query.utf16.count
    guard fields.count <= maxFields, units <= maxUTF16 else {
      return .failure(.tooLarge)
    }
    for field in fields {
      let count = field.utf16.count
      guard count <= maxUTF16 - units else { return .failure(.tooLarge) }
      units += count
    }
    return .success(fields.map { $0.localizedStandardContains(query) })
  }
}
