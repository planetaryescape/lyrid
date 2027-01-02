import AppIntents
import Foundation

struct ListenIntent: URLRepresentableIntent {
  static let title: LocalizedStringResource = "Read aloud"
  static let description = IntentDescription(
    "Opens Lyrid Effect to read your current article aloud.", categoryName: "Listen")
  static let openAppWhenRun = true
  static var urlRepresentation: IntentURLRepresentation<Self> { "lyrid-effect://listen" }
}

struct OpenDeskIntent: URLRepresentableIntent {
  static let title: LocalizedStringResource = "Open reading desk"
  static let description = IntentDescription("Opens Lyrid Effect at the desk.", categoryName: "Read")
  static let openAppWhenRun = true
  static var urlRepresentation: IntentURLRepresentation<Self> { "lyrid-effect://desk" }
}
