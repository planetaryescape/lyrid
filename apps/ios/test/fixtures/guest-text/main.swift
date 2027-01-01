import Foundation

struct Draft: Decodable {
  let title: String
  let text: String
}

let drafts = try JSONDecoder().decode(
  [Draft].self, from: FileHandle.standardInput.readDataToEndOfFile())
let prepared = drafts.map { GuestTextPreparation.prepare(title: $0.title, text: $0.text) }
FileHandle.standardOutput.write(try JSONEncoder().encode(prepared))
