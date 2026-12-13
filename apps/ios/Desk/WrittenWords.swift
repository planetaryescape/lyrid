import Foundation

enum WrittenWords {
  static func merged(_ local: String?, since base: String?, with remote: String?) -> String? {
    let (mine, before, theirs) = (trim(local), trim(base), trim(remote))
    if mine == before { return remote }
    if theirs == before || theirs == mine || theirs.isEmpty { return local }
    if mine.isEmpty || theirs.hasSuffix(mine) { return remote }
    if mine.hasPrefix(theirs) { return local }
    return theirs + "\n\n" + mine
  }

  static func continued(_ now: String?, since start: String?, over saved: String?) -> String? {
    if now == start { return saved }
    if saved == start { return now }
    if let start, !start.isEmpty, let saved, saved.hasSuffix(start) {
      return saved.dropLast(start.count) + (now ?? "")
    }
    return merged(now, since: start, with: saved)
  }

  static func trim(_ text: String?) -> String {
    text?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
  }
}
