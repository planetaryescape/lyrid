import SwiftUI

struct ListStop {
  let id: String
  let open: () -> Void

  static func step(_ ids: [String], from current: String?, by move: Int) -> String? {
    guard let place = current.flatMap(ids.firstIndex(of:)) else { return ids.first }
    return ids[min(max(place + move, 0), ids.count - 1)]
  }
}

extension EnvironmentValues {
  @Entry var listKeys = false
  @Entry var listScroll: ScrollViewProxy?
}

private struct ListKeys: ViewModifier {
  private final class Latest { var stops = [ListStop]() }

  let stops: [ListStop]
  @Binding var cursor: String?
  let search: FocusState<Bool>.Binding?
  let turn: ((Int) -> Void)?
  @Environment(\.listKeys) private var keyed
  @Environment(\.listScroll) private var scroll
  @State private var showing = false
  @State private var latest = Latest()

  func body(content: Content) -> some View {
    ScrollViewReader { proxy in
      content
        .keys(
          actions(scroll ?? proxy), when: keyed && showing && search?.wrappedValue != true)
    }
    .onAppear { showing = true }
    .onDisappear { showing = false }
  }

  private var covered: Bool {
    let windows = UIApplication.shared.connectedScenes
      .compactMap { $0 as? UIWindowScene }.flatMap(\.windows)
    let top = windows.first(where: \.isKeyWindow)?.rootViewController?.presentedViewController
    return top.map { !($0 is UISearchController) } ?? false
  }

  private func actions(_ proxy: ScrollViewProxy) -> [KeyAction] {
    latest.stops = stops
    func act(_ title: String, _ key: KeyEquivalent, _ run: @escaping () -> Void) -> KeyAction {
      KeyAction(title, key) { if !covered { run() } }
    }
    func move(_ by: Int) {
      cursor = ListStop.step(latest.stops.map(\.id), from: cursor, by: by)
      if let cursor { gently { proxy.scrollTo(cursor) } }
    }
    var actions = [KeyAction]()
    if !stops.isEmpty {
      actions.append(act("Next", "j") { move(1) })
      actions.append(act("Previous", "k") { move(-1) })
    }
    if stops.contains(where: { $0.id == cursor }) {
      actions.append(
        act("Open", .return) { latest.stops.first { $0.id == cursor }?.open() })
    }
    if let search { actions.append(act("Search", "/") { search.wrappedValue = true }) }
    if let turn {
      actions.append(act("Previous tab", "[") { turn(-1) })
      actions.append(act("Next tab", "]") { turn(1) })
    }
    return actions
  }
}

extension View {
  func listKeys(
    _ stops: [ListStop] = [], at cursor: Binding<String?> = .constant(nil),
    search: FocusState<Bool>.Binding? = nil, turn: ((Int) -> Void)? = nil
  ) -> some View {
    modifier(ListKeys(stops: stops, cursor: cursor, search: search, turn: turn))
  }

  func listCursor(_ here: Bool) -> some View {
    overlay(alignment: .leading) {
      if here { Rectangle().fill(DeskColor.ink).frame(width: 2).offset(x: -12) }
    }
    .accessibilityAddTraits(here ? .isSelected : [])
  }
}

extension CaseIterable where Self: Equatable {
  func turned(_ move: Int) -> Self {
    let all = Array(Self.allCases)
    guard let place = all.firstIndex(of: self) else { return self }
    return all[(place + move + all.count) % all.count]
  }
}
