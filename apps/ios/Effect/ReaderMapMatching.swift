import Foundation

public enum ReaderMapMatching {
  public static let maxParagraphs = 128
  public static let maxUTF16 = 262_144

  public static func match(_ request: NSDictionary) -> [String: Any] {
    guard request.count == 2,
      let query = request["query"] as? String,
      let paragraphs = request["paragraphs"] as? [[String]]
    else { return ["kind": "error", "reason": "invalid_request"] }
    guard paragraphs.count <= maxParagraphs, query.utf16.count <= maxUTF16 else {
      return ["kind": "error", "reason": "too_large"]
    }
    var units = query.utf16.count
    for fields in paragraphs {
      guard (1...2).contains(fields.count) else {
        return ["kind": "error", "reason": "invalid_request"]
      }
      for field in fields {
        units += field.utf16.count
        guard units <= maxUTF16 else { return ["kind": "error", "reason": "too_large"] }
      }
    }
    let needle = query.trimmingCharacters(in: .whitespacesAndNewlines)
    return [
      "kind": "matched",
      "matches": paragraphs.map { fields in
        needle.isEmpty || fields.contains { $0.localizedStandardContains(needle) }
      },
    ]
  }
}
