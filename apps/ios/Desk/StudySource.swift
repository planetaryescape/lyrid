import CryptoKit
import Foundation

struct StudySource: Decodable {
  struct Article: Decodable {
    let content: String?
    let contentHtml: String?
    let annotationStatus: String?
    let skipReason: String?
  }
  let article: Article?

  var hash: String? { article.map { Self.hash($0.content, $0.contentHtml) } }

  static func hash(_ content: String?, _ html: String?) -> String {
    let text = "[" + quoted(content ?? "") + "," + quoted(html ?? "") + "]"
    return SHA256.hash(data: Data(text.utf8)).map { String(format: "%02x", $0) }.joined()
  }

  static func quoted(_ text: String) -> String {
    var result = "\""
    for scalar in text.unicodeScalars {
      switch scalar {
      case "\"": result += "\\\""
      case "\\": result += "\\\\"
      case "\n": result += "\\n"
      case "\r": result += "\\r"
      case "\t": result += "\\t"
      case "\u{8}": result += "\\b"
      case "\u{C}": result += "\\f"
      case _ where scalar.value < 0x20: result += String(format: "\\u%04x", scalar.value)
      default: result.unicodeScalars.append(scalar)
      }
    }
    return result + "\""
  }
}

extension AccountReader {
  func studySource(_ article: String) async throws -> StudySource {
    let source: StudySource? = try await query("readerBootstrap:get", ["articleId": article])
    guard let source, source.article != nil else { throw ReaderError.empty }
    return source
  }

  func holds(_ story: Story) -> Bool {
    owner != nil && story.accountID == owner && story.sync != nil && story.sync?.unit == nil
      && story.scripture != nil
  }
}
