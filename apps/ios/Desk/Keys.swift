import SwiftUI
import UIKit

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

  var alwaysOn: Bool {
    key == .escape || !modifiers.subtracting(.shift).isEmpty
  }

  var uiInput: String {
    switch key {
    case .escape: UIKeyCommand.inputEscape
    case .return: "\r"
    case .delete: UIKeyCommand.inputDelete
    default: String(key.character)
    }
  }

  var uiModifiers: UIKeyModifierFlags {
    var flags: UIKeyModifierFlags = []
    if modifiers.contains(.command) { flags.insert(.command) }
    if modifiers.contains(.shift) { flags.insert(.shift) }
    if modifiers.contains(.option) { flags.insert(.alternate) }
    if modifiers.contains(.control) { flags.insert(.control) }
    return flags
  }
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

@MainActor private final class ResponderProbe {
  static weak var current: UIResponder?
}

extension UIResponder {
  @objc fileprivate func marginaliaCaptureFirstResponder(_ sender: Any?) {
    ResponderProbe.current = self
  }
}

@MainActor final class KeyBoard {
  static let shared = KeyBoard()

  private struct Scope {
    let id: UUID
    weak var host: KeyHost?
    var active: Bool
    var actions: [KeyAction]
  }

  private var scopes = [Scope]()
  private var claimScheduled = false

  private init() {
    let center = NotificationCenter.default
    for name in [
      UITextField.textDidEndEditingNotification,
      UITextView.textDidEndEditingNotification,
    ] {
      center.addObserver(
        forName: name, object: nil, queue: .main
      ) { [weak self] _ in
        Task { @MainActor in self?.scheduleClaimTopmost() }
      }
    }
  }

  private var singleEnabled: Bool {
    UserDefaults.standard.object(forKey: KeyHelp.switchKey) as? Bool ?? true
  }

  func update(id: UUID, host: KeyHost, active: Bool, actions: [KeyAction]) {
    scopes.removeAll { $0.host == nil }
    if let index = scopes.firstIndex(where: { $0.id == id }) {
      scopes[index].host = host
      scopes[index].active = active
      scopes[index].actions = actions
    } else {
      scopes.append(Scope(id: id, host: host, active: active, actions: actions))
    }
    if active && actions.contains(where: { !$0.alwaysOn }) {
      claimIfNeeded(for: host)
      scheduleClaimTopmost()
    }
  }

  func remove(id: UUID) {
    scopes.removeAll { $0.id == id || $0.host == nil }
    scheduleClaimTopmost()
  }

  func scheduleClaimTopmost() {
    guard !claimScheduled else { return }
    claimScheduled = true
    DispatchQueue.main.async { [weak self] in
      guard let self else { return }
      self.claimScheduled = false
      self.claimTopmost()
    }
  }

  func claimTopmost() {
    scopes.removeAll { $0.host == nil }
    guard singleEnabled, !Self.keepsFirstResponder(Self.firstResponder) else { return }
    let windows = UIApplication.shared.connectedScenes
      .compactMap { $0 as? UIWindowScene }.flatMap(\.windows)
    guard let window = windows.first(where: \.isKeyWindow),
      let top = Self.topPresentation(in: window)
    else { return }
    let candidates = scopes.filter {
      $0.active && $0.host?.view.window === window && $0.host?.presentation === top
        && $0.actions.contains(where: { !$0.alwaysOn })
    }
    guard let host = candidates.last?.host else { return }
    if let current = Self.firstResponder as? KeyHost, current.presentation === top { return }
    _ = host.becomeFirstResponder()
  }

  func claimIfNeeded(for host: KeyHost) {
    guard singleEnabled, !Self.keepsFirstResponder(Self.firstResponder),
      let window = host.view.window,
      let presentation = host.presentation,
      presentation === Self.topPresentation(in: window)
    else { return }
    let hasSingle = scopes.contains {
      $0.active && $0.host?.presentation === presentation
        && $0.actions.contains(where: { !$0.alwaysOn })
    }
    guard hasSingle else { return }
    if let current = Self.firstResponder as? KeyHost, current.presentation === presentation {
      return
    }
    _ = host.becomeFirstResponder()
  }

  func activeSingleKeys(for host: KeyHost, single: Bool, typing: Bool) -> [KeyAction] {
    guard let window = host.view.window,
      let presentation = host.presentation,
      presentation === Self.topPresentation(in: window)
    else { return [] }
    let groups = scopes.compactMap { scope -> [KeyAction]? in
      guard scope.active, scope.host?.presentation === presentation else { return nil }
      return scope.actions
    }
    return Self.resolvedSingleKeys(from: groups, single: single, typing: typing)
  }

  static func resolvedSingleKeys(from scopes: [[KeyAction]], single: Bool, typing: Bool)
    -> [KeyAction]
  {
    guard single && !typing else { return [] }
    var order = [String]()
    var chosen = [String: KeyAction]()
    for actions in scopes {
      for action in actions where !action.alwaysOn {
        let key = "\(action.uiInput)-\(action.uiModifiers.rawValue)"
        if chosen[key] == nil { order.append(key) }
        chosen[key] = action
      }
    }
    return order.compactMap { chosen[$0] }
  }

  static func topPresentation(in window: UIWindow) -> UIViewController? {
    var top = window.rootViewController
    while let presented = top?.presentedViewController, !presented.isBeingDismissed {
      top = presented
    }
    return top
  }

  static var firstResponder: UIResponder? {
    ResponderProbe.current = nil
    UIApplication.shared.sendAction(
      #selector(UIResponder.marginaliaCaptureFirstResponder(_:)), to: nil, from: nil, for: nil)
    return ResponderProbe.current
  }

  static func keepsFirstResponder(_ responder: UIResponder?) -> Bool {
    if isEditable(responder) { return true }
    guard let textView = responder as? UITextView, isVisibleInteractive(textView) else {
      return false
    }
    return textView.selectedRange.length > 0 || textView.selectedTextRange?.isEmpty == false
  }

  static func isEditable(_ responder: UIResponder?) -> Bool {
    guard let responder else { return false }
    if let view = responder as? UIView, !isVisibleInteractive(view) { return false }
    if responder is UITextField { return true }
    if let textView = responder as? UITextView { return textView.isEditable }
    return false
  }

  private static func isVisibleInteractive(_ view: UIView) -> Bool {
    var current: UIView? = view
    while let node = current {
      if node.isHidden || node.alpha <= 0.001 || !node.isUserInteractionEnabled { return false }
      current = node.superview
    }
    return true
  }
}

@MainActor final class KeyHost: UIViewController {
  let scopeID = UUID()

  private var single: Bool {
    UserDefaults.standard.object(forKey: KeyHelp.switchKey) as? Bool ?? true
  }

  var presentation: UIViewController? {
    var current: UIViewController? = self
    while let parent = current?.parent { current = parent }
    return current
  }

  override func loadView() {
    let view = UIView(frame: .zero)
    view.backgroundColor = .clear
    view.isUserInteractionEnabled = false
    self.view = view
  }

  override var canBecomeFirstResponder: Bool { true }

  override func didMove(toParent parent: UIViewController?) {
    super.didMove(toParent: parent)
    if parent != nil {
      KeyBoard.shared.claimIfNeeded(for: self)
      KeyBoard.shared.scheduleClaimTopmost()
    }
  }

  override func viewDidAppear(_ animated: Bool) {
    super.viewDidAppear(animated)
    KeyBoard.shared.claimIfNeeded(for: self)
  }

  override func viewDidDisappear(_ animated: Bool) {
    super.viewDidDisappear(animated)
    KeyBoard.shared.scheduleClaimTopmost()
  }

  override var keyCommands: [UIKeyCommand]? {
    let typing = KeyBoard.isEditable(KeyBoard.firstResponder)
    let actions = KeyBoard.shared.activeSingleKeys(for: self, single: single, typing: typing)
    guard !actions.isEmpty else { return nil }
    return actions.map { action in
      let command = UIKeyCommand(
        title: action.title,
        action: #selector(trigger(_:)),
        input: action.uiInput,
        modifierFlags: action.uiModifiers,
        propertyList: action.id)
      command.wantsPriorityOverSystemBehavior = true
      return command
    }
  }

  override func canPerformAction(_ action: Selector, withSender sender: Any?) -> Bool {
    guard action == #selector(trigger(_:)),
      let command = sender as? UIKeyCommand,
      let id = command.propertyList as? String
    else { return super.canPerformAction(action, withSender: sender) }
    let typing = KeyBoard.isEditable(KeyBoard.firstResponder)
    return KeyBoard.shared.activeSingleKeys(for: self, single: single, typing: typing)
      .contains { $0.id == id }
  }

  @objc private func trigger(_ command: UIKeyCommand) {
    guard let id = command.propertyList as? String else { return }
    let typing = KeyBoard.isEditable(KeyBoard.firstResponder)
    guard
      let action = KeyBoard.shared.activeSingleKeys(for: self, single: single, typing: typing)
        .first(where: { $0.id == id })
    else { return }
    action.run()
  }
}

private struct KeyBridge: UIViewControllerRepresentable {
  let active: Bool
  let actions: [KeyAction]

  func makeUIViewController(context: Context) -> KeyHost {
    let host = KeyHost()
    KeyBoard.shared.update(id: host.scopeID, host: host, active: active, actions: actions)
    return host
  }

  func updateUIViewController(_ host: KeyHost, context: Context) {
    KeyBoard.shared.update(id: host.scopeID, host: host, active: active, actions: actions)
  }

  static func dismantleUIViewController(_ host: KeyHost, coordinator: ()) {
    KeyBoard.shared.remove(id: host.scopeID)
  }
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
        KeyBridge(active: active && single, actions: actions)
          .frame(width: 1, height: 1)
          .allowsHitTesting(false)
          .accessibilityHidden(true)
        if active {
          ForEach(actions.filter(\.alwaysOn)) { action in
            Button(action: action.run) { Color.clear.frame(width: 1, height: 1) }
              .modifier(Shortcut(action: action))
              .accessibilityHidden(true)
          }
          .opacity(0).allowsHitTesting(false).accessibilityHidden(true)
        }
      }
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
