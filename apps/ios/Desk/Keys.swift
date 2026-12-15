import SwiftUI

struct KeyAction: Identifiable {
  let title: String
  let key: KeyEquivalent
  let modifiers: EventModifiers
  let run: () -> Void

  init(
    _ title: String, _ key: KeyEquivalent, _ modifiers: EventModifiers = [],
    run: @escaping () -> Void
  ) {
    self.title = title
    self.key = key
    self.modifiers = modifiers
    self.run = run
  }

  static func help(_ run: @escaping () -> Void) -> [KeyAction] {
    let variants: [(KeyEquivalent, EventModifiers)] = [
      ("?", []), ("?", .shift), ("/", .shift), ("/", .command),
    ]
    return variants.map { KeyAction("Keyboard shortcuts", $0.0, $0.1, run: run) }
  }

  static func close(_ run: @escaping () -> Void) -> [KeyAction] {
    [KeyAction("Close", .escape, run: run), KeyAction("Close", ".", .command, run: run)]
  }

  var id: String { "\(key.character)-\(modifiers.rawValue)" }
}

struct KeyHelp: Identifiable {
  let group: String
  let keys: [(keys: String, words: String)]
  var id: String { group }

  static let switchKey = "keyboardShortcuts"
  static let everywhere = [
    KeyHelp(
      group: "Go to",
      keys: [
        ("⌘ 1", "The Desk"), ("⌘ 2", "Your library"), ("⌘ 3", "Your notes"),
        ("⌘ 4", "Your reading room"),
      ]),
    KeyHelp(
      group: "On the Desk",
      keys: [
        ("1 – 4", "Read for 5, 10, 20 or 30+ minutes"), ("O", "Read the article it offers"),
        ("N", "Show another"), ("B", "Back to the previous one"), ("S", "Save it for later"),
        ("/", "Search"),
      ]),
    KeyHelp(
      group: "In a list",
      keys: [
        ("J  K", "Next and previous item"), ("Return", "Open the item"),
        ("/", "Search the list"), ("[  ]", "Previous and next tab or shelf"),
      ]),
    KeyHelp(
      group: "In an article",
      keys: [
        ("J  K", "Next and previous paragraph"), ("Return", "Open the paragraph"),
        ("O", "Open the note or answer beside it"), ("M  ⇧ M", "Next and previous margin note"),
        ("E", "Explain the paragraph"), ("S", "Simplify it"), ("D", "Define its words"),
        ("A", "Ask about it"), ("H", "Highlight it"), ("U", "Show or hide the summary"),
        ("N", "Open or close your notes"), ("V", "Love the article"), ("R", "Rate it"),
        (",", "Reading style"), ("/  ⌘ F", "Map and search"), ("Delete", "Back to where you were"),
        ("⌘ [", "Close the article"),
      ]),
    KeyHelp(
      group: "With a paragraph open",
      keys: [
        ("E  S  D", "Explain, simplify or define it"), ("A", "Write a question"),
        ("H", "Highlight it"), ("P", "Underline it"), ("N", "Write a note"), ("C", "Copy it"),
        ("T", "Study the words of a verse"), ("Esc  ⌘ .", "Close it"),
      ]),
    KeyHelp(
      group: "With a margin note open",
      keys: [("M  ⇧ M", "Next and previous margin note"), ("Esc  ⌘ .", "Close it")]),
    KeyHelp(
      group: "While listening",
      keys: [
        ("L", "Listen, or go to the paragraph being read"), ("P", "Pause or resume"),
        ("[  ]", "Previous and next paragraph"),
      ]),
  ]
}

private struct Shortcut: ViewModifier {
  let action: KeyAction

  @ViewBuilder func body(content: Content) -> some View {
    if action.key == .return && action.modifiers.isEmpty {
      content.keyboardShortcut(.defaultAction)
    } else {
      content.keyboardShortcut(action.key, modifiers: action.modifiers)
    }
  }
}

private struct Keyed: ViewModifier {
  @AppStorage(KeyHelp.switchKey) private var single = true
  let actions: [KeyAction]
  let active: Bool

  func body(content: Content) -> some View {
    content.background {
      ZStack {
        if active {
          ForEach(
            actions.filter {
              single || $0.key == .escape || !$0.modifiers.subtracting(.shift).isEmpty
            }
          ) {
            action in
            Button(action: action.run) { Color.clear.frame(width: 1, height: 1) }
              .modifier(Shortcut(action: action))
              .accessibilityHidden(true)
          }
        }
      }
      .opacity(0).allowsHitTesting(false).accessibilityHidden(true)
    }
  }
}

extension View {
  func keys(_ actions: [KeyAction], when active: Bool = true) -> some View {
    modifier(Keyed(actions: actions, active: active))
  }

  func escape(_ close: @escaping () -> Void, when active: Bool = true) -> some View {
    keys(KeyAction.close(close), when: active)
  }
}

struct KeySheet: View {
  @AppStorage(KeyHelp.switchKey) private var single = true
  @Environment(\.dismiss) private var dismiss

  var body: some View {
    NavigationStack {
      PaperForm {
        ForEach(KeyHelp.everywhere) { section in
          Section(section.group) {
            ForEach(section.keys, id: \.words) { entry in
              HStack(alignment: .firstTextBaseline, spacing: 16) {
                Text(entry.words)
                Spacer(minLength: 12)
                Text(entry.keys).font(.subheadline.monospaced()).foregroundStyle(DeskColor.muted)
              }
              .accessibilityElement(children: .combine)
            }
          }
        }
        Section {
          Toggle("Single-key shortcuts", isOn: $single)
        } footer: {
          Text("Shortcuts pause while you type. Those with ⌘ always work.")
            .foregroundStyle(DeskColor.muted)
        }
      }
      .navigationTitle("Keyboard shortcuts").navigationBarTitleDisplayMode(.inline)
      .toolbar { Button("Done") { dismiss() } }.escape { dismiss() }
    }
    .tint(DeskColor.ink).foregroundStyle(DeskColor.ink).presentationBackground(DeskColor.page)
    .toggleStyle(PaperSwitch())
  }
}
