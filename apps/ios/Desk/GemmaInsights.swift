import Foundation

enum GemmaInsights {
  private struct Comment: Decodable {
    let kind: String
    let text: String
    let note: Int
  }

  static func consider(instructions: String, prompt: String, notes: [OwnNote]) async throws
    -> String?
  {
    let schema = """
      {"type":"object","properties":{"kind":{"type":"string","enum":["nothing","question","connection","pushback"]},"note":{"type":"integer"},"text":{"type":"string"}},"required":["kind","note","text"]}
      """
    let response = try await GemmaModel.shared.respond(
      instructions: instructions
        + " Use a specific phrase from the passage. Ask about the missing evidence itself, never about the name of a logical flaw. If you cannot point to particular words, choose nothing. One sentence. Use note 0 unless connecting a numbered note.",
      input: prompt, maxTokens: 160, schema: schema, speculative: true)
    return try comment(response, notes: notes)
  }

  static func comment(_ response: String, notes: [OwnNote]) throws -> String? {
    let remark = try JSONDecoder().decode(Comment.self, from: Data(response.utf8))
    let text = DefinitionContext.squash(remark.text)
    guard !text.isEmpty, text.count <= 420 else { return nil }
    switch remark.kind {
    case "connection":
      guard remark.note > 0, remark.note <= notes.count else { return nil }
      return "Connection · \(notes[remark.note - 1].label)\n\(text)"
    case "pushback": return "Pushback · \(text)"
    case "question": return "Question · \(text)"
    default: return nil
    }
  }

  private struct ReflectionPoints: Decodable {
    let form: ReadingForm
    let strongest: String
    let weakest: String
    let counterview: String
    let question: String
  }

  static func close(_ text: String) async throws -> Closing {
    let schema = """
      {"type":"object","properties":{"form":{"type":"string","enum":["argument","narrative"]},"strongest":{"type":"string"},"weakest":{"type":"string"},"counterview":{"type":"string"},"question":{"type":"string"}},"required":["form","strongest","weakest","counterview","question"]}
      """
    let response = try await GemmaModel.shared.respond(
      instructions: Insights.closingInstructions, input: text, maxTokens: 320, schema: schema,
      speculative: true)
    let points = try JSONDecoder().decode(ReflectionPoints.self, from: Data(response.utf8))
    return Closing(
      form: points.form, strongest: points.strongest, weakest: points.weakest,
      counterview: points.counterview, question: points.question)
  }
}
