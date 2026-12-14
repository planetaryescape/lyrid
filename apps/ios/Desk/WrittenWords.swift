import Foundation

enum WrittenWords {
  static func merged(_ local: String?, since base: String?, with remote: String?) -> String? {
    let (mine, before, theirs) = (trim(local), trim(base), trim(remote))
    if theirs == before { return local }
    if mine == before { return remote }
    if theirs == mine || theirs.isEmpty { return local }
    if mine.isEmpty || theirs.hasSuffix(mine) { return remote }
    if mine.hasPrefix(theirs) { return local }
    return theirs + "\n\n" + mine
  }

  static func continued(_ now: String?, since start: String?, over saved: String?) -> String? {
    if now == start { return saved }
    if saved == start { return now }
    let (before, whole) = (trim(start), trim(saved))
    if !before.isEmpty, whole.hasSuffix(before) {
      return String(whole.dropLast(before.count)) + String((now ?? "").trimmingPrefix(/\s+/))
    }
    return merged(now, since: start, with: saved)
  }

  static func trim(_ text: String?) -> String {
    text?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
  }
}
