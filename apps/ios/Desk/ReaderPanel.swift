import SwiftUI

enum ReaderPanel: Identifiable {
  case map, style, chapters, ask, notes, unsubscribe, study
  case passage(Passage)
  case define(Passage)
  case remark(Annotation)
  case note(NoteDraft)
  case link(LeavingLink)
  case word(Passage)
  case summaryWord(Argument)
  case summaryMeaning(String)

  var id: String {
    switch self {
    case .map: "map"
    case .style: "style"
    case .chapters: "chapters"
    case .ask: "ask"
    case .notes: "notes"
    case .unsubscribe: "unsubscribe"
    case .study: "study"
    case .word(let passage): "word:\(passage.id)"
    case .passage(let passage): "passage:\(passage.id)"
    case .define(let passage): "define:\(passage.id)"
    case .remark(let remark): "remark:" + remark.id
    case .note(let draft): "note:" + draft.id
    case .link(let link): "link:" + link.url.absoluteString
    case .summaryWord(let argument): "summary:" + argument._id
    case .summaryMeaning(let word): "meaning:" + word
    }
  }
}

@MainActor @Observable final class ReaderPanels {
  var current: ReaderPanel?
  @ObservationIgnored private var showing = false
  @ObservationIgnored private var waiting: ReaderPanel?

  func show(_ panel: ReaderPanel) {
    if showing {
      waiting = panel
      current = nil
    } else {
      current = panel
    }
  }

  func appeared() { showing = true }

  func closed() {
    showing = false
    current = waiting
    waiting = nil
  }
}

struct ReaderStyle: View {
  @AppStorage("paragraphNumbers") private var numbers = false
  @AppStorage("readerFocus") private var focus = false
  @AppStorage("readerMargins") private var margins = true

  var body: some View {
    PaperForm {
      TypePanel()
      Section("Page") {
        Toggle("Focus on the current paragraph", isOn: $focus)
        Toggle("Paragraph numbers", isOn: $numbers)
        Toggle("Show the margins", isOn: $margins)
      }
      Section("Answers") { AnswerSettings() }
    }.tint(DeskColor.ink)
      .presentationDetents([.medium, .large]).presentationDragIndicator(.visible)
  }
}
