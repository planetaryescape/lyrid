import SwiftUI

struct OfflineDesk: View {
  let lastRead: String
  let open: (Story) -> Void
  let add: () -> Void
  let importAccount: () -> Void
  let online: () -> Void

  @Environment(Library.self) private var library
  @Environment(\.accessibilityReduceMotion) private var still
  @ScaledMetric(relativeTo: .largeTitle) private var display = 46.0
  @ScaledMetric(relativeTo: .title) private var numeral = 34.0
  @ScaledMetric(relativeTo: .title2) private var heading = 26.0
  @State private var time: DeskTime?
  @State private var query = ""
  @State private var deck: DeskDeck?
  @State private var index = 0
  @State private var direction = 0.0
  @State private var height = 0.0
  @State private var visible = false
  @State private var fetching: URL?
  @State private var failure: String?
  @FocusState private var typing: Bool

  init(
    lastRead: String, open: @escaping (Story) -> Void, add: @escaping () -> Void,
    importAccount: @escaping () -> Void, online: @escaping () -> Void
  ) {
    self.lastRead = lastRead
    self.open = open
    self.add = add
    self.importAccount = importAccount
    self.online = online
  }

  private struct Request: Equatable {
    let time: DeskTime?
    let topic: String
    let lastRead: String
    struct Entry: Equatable {
      let id: UUID
      let position: Int
      let saved: Bool
    }
    let unread: [Entry]
  }

  private var trimmed: String { query.trimmingCharacters(in: .whitespacesAndNewlines) }
  private var link: URL? { URL(string: trimmed).flatMap { $0.isArticle ? $0 : nil } }
  private var compact: Bool { height > 0 && height < 600 }
  private var motion: Animation {
    still ? .linear(duration: 0.12) : .timingCurve(0.2, 0.8, 0.2, 1, duration: 0.24)
  }
  private var request: Request {
    Request(
      time: time, topic: link == nil ? trimmed : "", lastRead: lastRead,
      unread: library.stories.filter { !$0.finished }.map {
        Request.Entry(id: $0.id, position: $0.position, saved: $0.saved == true)
      })
  }
  private var current: DeskPick? {
    guard let deck, deck.offers.indices.contains(index) else { return nil }
    return deck.offers[index]
  }

  var body: some View {
    ScrollView {
      VStack(alignment: .leading, spacing: 0) {
        if !typing { question }
        times
        Rectangle().fill(DeskColor.rule).frame(height: 1).padding(.top, 10)
        slot
          .frame(maxWidth: .infinity, minHeight: typing ? 0 : 236, alignment: .topLeading)
          .padding(.vertical, 18)
        bar
      }
      .frame(maxWidth: 712, alignment: .leading)
      .padding(.horizontal, 24)
      .padding(.top, 6)
      .padding(.bottom, 12)
      .frame(maxWidth: .infinity)
    }
    .scrollBounceBehavior(.basedOnSize)
    .scrollDismissesKeyboard(.interactively)
    .background(DeskColor.page.ignoresSafeArea())
    .foregroundStyle(DeskColor.ink)
    .tint(DeskColor.ink)
    .onGeometryChange(for: Double.self) {
      Double($0.size.height)
    } action: {
      height = $0
    }
    .animation(motion, value: typing)
    .sensoryFeedback(.selection, trigger: time)
    .onAppear { visible = true }
    .onDisappear { visible = false }
    .onChange(of: query) { failure = nil }
    .task(id: request) { await deal(request) }
  }

  private var question: some View {
    VStack(alignment: .leading, spacing: 8) {
      if !compact {
        TimelineView(.everyMinute) { context in
          Text(context.date, format: .dateTime.weekday(.wide).day().month(.wide))
            .font(.footnote).foregroundStyle(DeskColor.muted)
        }
      }
      Text("How much time do you have?")
        .font(.system(size: compact ? display * 0.76 : display, weight: .light, design: .serif))
        .tracking(-0.8)
        .fixedSize(horizontal: false, vertical: true)
        .accessibilityAddTraits(.isHeader)
    }
    .padding(.bottom, compact ? 6 : 14)
  }

  private var times: some View {
    HStack(spacing: 0) {
      ForEach(DeskTime.allCases) { choice in
        if choice != .five { Spacer(minLength: 4) }
        Button {
          direction = 0
          time = time == choice ? nil : choice
        } label: {
          HStack(alignment: .firstTextBaseline, spacing: 4) {
            Text(choice.numeral)
              .font(.system(size: numeral, design: .serif))
            Text("min").font(.footnote)
          }
          .lineLimit(1)
          .minimumScaleFactor(0.5)
          .foregroundStyle(time == nil || time == choice ? DeskColor.ink : DeskColor.muted)
          .padding(.bottom, 4)
          .overlay(alignment: .bottom) {
            Rectangle().fill(DeskColor.ink).frame(height: 1.5).opacity(time == choice ? 1 : 0)
          }
          .frame(minWidth: 44, minHeight: 52)
          .contentShape(Rectangle())
        }
        .buttonStyle(DeskPress())
        .accessibilityLabel(choice.spoken)
        .accessibilityHint(time == choice ? "Clears the time" : "Offers an article that fits")
        .accessibilityAddTraits(time == choice ? .isSelected : [])
      }
    }
    .animation(.easeOut(duration: 0.16), value: time)
  }

  private var slot: some View {
    ZStack(alignment: .topLeading) {
      if let link {
        linkCard(link).transition(.opacity)
      } else if let deck {
        if let pick = current ?? deck.longer,
          let story = library.stories.first(where: { $0.id == pick.id })
        {
          card(pick, story: story, deck: deck)
            .id(pick)
            .transition(
              .asymmetric(
                insertion: .offset(
                  x: still ? 0 : direction * 24, y: still || direction != 0 ? 0 : 8
                ).combined(with: .opacity),
                removal: .opacity))
        } else if !deck.offers.isEmpty {
          end(deck).transition(.opacity)
        } else {
          nothing(deck).transition(.opacity)
        }
      }
    }
  }

  private func card(_ pick: DeskPick, story: Story, deck: DeskDeck) -> some View {
    VStack(alignment: .leading, spacing: 0) {
      if pick.role == .longer, let time = deck.time {
        Text(
          deck.topic.isEmpty
            ? "Nothing fits in \(time.spoken)."
            : "Nothing about “\(deck.topic)” fits in \(time.spoken)."
        )
        .font(.subheadline).foregroundStyle(DeskColor.soft).lineLimit(2).padding(.bottom, 10)
      } else {
        label(title(pick, deck: deck))
      }
      VStack(alignment: .leading, spacing: 6) {
        Text(story.title)
          .font(.system(size: heading, design: .serif))
          .lineLimit(typing ? 2 : 3)
          .fixedSize(horizontal: false, vertical: true)
          .accessibilityAddTraits(.isHeader)
        Text("\(story.source) · \(pick.minutes) min\(story.position > 0 ? " left" : "")")
          .font(.footnote).foregroundStyle(DeskColor.muted).lineLimit(1)
      }
      if story.position > 0 {
        progress(story).padding(.top, 12)
      }
      Text(pick.reason)
        .font(.subheadline).foregroundStyle(DeskColor.pencil).lineLimit(2)
        .padding(.top, 10)
      HStack(spacing: 10) {
        Button(readLabel(pick)) { read(story) }
          .buttonStyle(DeskButton(primary: true))
        if pick.role == .longer {
          Button("Any length") {
            direction = 0
            time = nil
          }.buttonStyle(DeskButton())
        } else {
          Button("Another") { move(1) }.buttonStyle(DeskButton())
        }
      }
      .padding(.top, 16)
      HStack(spacing: 24) {
        Button(story.saved == true ? "Saved" : "Save for later") { toggleSaved(story.id) }
          .accessibilityHint(story.saved == true ? "Removes it from Saved" : "")
        if pick.role != .longer, index > 0 {
          Button("Previous") { move(-1) }
        }
      }
      .buttonStyle(DeskLink())
      .padding(.top, 2)
    }
    .accessibilityElement(children: .contain)
  }

  private func progress(_ story: Story) -> some View {
    let share = min(1, Double(story.position) / Double(max(1, story.paragraphs.count)))
    return Capsule().fill(DeskColor.rule)
      .overlay(alignment: .leading) {
        GeometryReader { proxy in
          Capsule().fill(DeskColor.ink).frame(width: proxy.size.width * share)
        }
      }
      .frame(height: 3)
      .accessibilityElement()
      .accessibilityLabel("Progress")
      .accessibilityValue(share.formatted(.percent.precision(.fractionLength(0))))
  }

  private func linkCard(_ url: URL) -> some View {
    VStack(alignment: .leading, spacing: 0) {
      label("Your link")
      Text(url.host() ?? url.absoluteString)
        .font(.system(size: heading, design: .serif)).lineLimit(2)
      Text(failure ?? "Downloads the article to this device, then opens it.")
        .font(.subheadline).foregroundStyle(failure == nil ? DeskColor.pencil : DeskColor.ink)
        .padding(.top, 10)
      Button(fetching == url ? "Downloading…" : failure == nil ? "Read now" : "Retry") {
        Task { await bring(url) }
      }
      .buttonStyle(DeskButton(primary: true))
      .disabled(fetching != nil)
      .padding(.top, 16)
    }
  }

  private func end(_ deck: DeskDeck) -> some View {
    VStack(alignment: .leading, spacing: 0) {
      Text(ending(deck))
        .font(.system(size: heading, design: .serif))
        .fixedSize(horizontal: false, vertical: true)
      HStack(spacing: 10) {
        Button("Previous") { move(-1) }.buttonStyle(DeskButton())
        Button("Start again") { restart() }.buttonStyle(DeskButton())
      }.padding(.top, 16)
    }
  }

  @ViewBuilder private func nothing(_ deck: DeskDeck) -> some View {
    if !deck.topic.isEmpty {
      message("Nothing here about “\(deck.topic)”.", "This searches the articles on this device.") {
        Button("Open Marginalia online", action: online).buttonStyle(DeskButton())
      }
    } else if library.busy || !library.loading.isEmpty {
      message("Your articles are downloading.", "The first one appears here when it is ready.") {}
    } else if library.stories.isEmpty, let problem = library.loadFailure {
      message("Your saved articles did not open.", problem) {
        Button("Open Marginalia online", action: online).buttonStyle(DeskButton())
      }
    } else if library.stories.isEmpty {
      message(
        "Nothing to read yet.", "Bring in your unread articles, or paste a link in the field below."
      ) {
        Button("Import unread articles", action: importAccount)
          .buttonStyle(DeskButton(primary: true))
        others
      }
    } else {
      message("You have read everything here.", "Import again when you want something new.") {
        Button("Import unread articles", action: importAccount).buttonStyle(DeskButton())
        others
      }
    }
  }

  private var others: some View {
    HStack(spacing: 24) {
      Button("Add an article", action: add)
      Button("Open online", action: online)
    }.buttonStyle(DeskLink())
  }

  private func message<Actions: View>(
    _ title: String, _ detail: String, @ViewBuilder actions: () -> Actions
  ) -> some View {
    VStack(alignment: .leading, spacing: 10) {
      Text(title).font(.system(size: heading, design: .serif))
        .lineLimit(3).fixedSize(horizontal: false, vertical: true)
      Text(detail).font(.subheadline).foregroundStyle(DeskColor.pencil)
        .fixedSize(horizontal: false, vertical: true)
      VStack(alignment: .leading, spacing: 4, content: actions).padding(.top, 6)
    }
  }

  private func label(_ text: String) -> some View {
    Text(text).font(.caption.weight(.medium)).textCase(.uppercase).tracking(0.9)
      .foregroundStyle(DeskColor.muted).lineLimit(1).padding(.bottom, 8)
  }

  private var bar: some View {
    HStack(spacing: 10) {
      Image(systemName: "magnifyingglass").foregroundStyle(DeskColor.muted)
        .accessibilityHidden(true)
      TextField(
        "Search", text: $query,
        prompt: Text("A topic, or paste a link").foregroundStyle(DeskColor.muted)
      )
      .focused($typing)
      .textInputAutocapitalization(.never)
      .autocorrectionDisabled()
      .submitLabel(link == nil ? .search : .go)
      .onSubmit {
        if let link { Task { await bring(link) } }
      }
      .accessibilityLabel("Find an article by topic, or paste a link")
      if !query.isEmpty {
        Button("Clear") { query = "" }
          .font(.subheadline).foregroundStyle(DeskColor.soft)
          .frame(minWidth: 44, minHeight: 44)
          .buttonStyle(DeskPress())
      }
    }
    .padding(.horizontal, 14)
    .frame(minHeight: 50)
    .background(DeskColor.surface, in: .rect(cornerRadius: 10))
    .overlay { RoundedRectangle(cornerRadius: 10).strokeBorder(DeskColor.rule) }
  }

  private func title(_ pick: DeskPick, deck: DeskDeck) -> String {
    switch pick.role {
    case .resume: return "Continue"
    case .best: return "Worth reading next"
    case .topic: return "About “\(deck.topic)”" + (deck.time.map { " · \($0.numeral) min" } ?? "")
    case .fit, .longer: return "For \(deck.time?.spoken ?? "now")"
    }
  }

  private func readLabel(_ pick: DeskPick) -> String {
    switch pick.role {
    case .resume: return "Continue"
    case .longer: return "Read it anyway"
    default: return "Read now"
    }
  }

  private func ending(_ deck: DeskDeck) -> String {
    let subject =
      deck.topic.isEmpty ? "That is everything" : "That is everything about “\(deck.topic)”"
    switch deck.time {
    case nil: return deck.topic.isEmpty ? "That is everything on this device." : subject + "."
    case .open: return subject + " for a long read."
    case .some(let time): return subject + " that fits in \(time.spoken)."
    }
  }

  private func deal(_ request: Request) async {
    if !request.topic.isEmpty, request.topic != deck?.topic {
      try? await Task.sleep(for: .milliseconds(250))
      guard !Task.isCancelled else { return }
    }
    let stories = library.stories
    let next = await Task.detached(priority: .userInitiated) {
      DeskDeck(
        stories: stories, time: request.time, topic: request.topic, lastRead: request.lastRead)
    }.value
    guard !Task.isCancelled else { return }
    var place = 0
    if let deck, deck.time == next.time, deck.topic == next.topic,
      next.time != nil || !next.topic.isEmpty || deck.lastRead == next.lastRead
    {
      let held = current.flatMap { pick in next.offers.firstIndex { $0.id == pick.id } }
      place = held ?? min(index, next.offers.count)
      if place == next.offers.count, current != nil { place = 0 }
    } else {
      direction = 0
    }
    withAnimation(motion) {
      deck = next
      index = place
    }
  }

  private func move(_ step: Int) {
    guard let deck else { return }
    direction = Double(step)
    withAnimation(motion) { index = min(max(0, index + step), deck.offers.count) }
    if let pick = current, let story = library.stories.first(where: { $0.id == pick.id }) {
      AccessibilityNotification.Announcement("\(story.title), \(pick.minutes) minutes").post()
    } else {
      AccessibilityNotification.Announcement(ending(deck)).post()
    }
  }

  private func restart() {
    direction = -1
    withAnimation(motion) { index = 0 }
  }

  private func read(_ story: Story) {
    typing = false
    open(story)
  }

  private func toggleSaved(_ id: UUID) {
    guard let place = library.stories.firstIndex(where: { $0.id == id }) else { return }
    library.stories[place].saved = library.stories[place].saved != true
    library.save()
  }

  private func bring(_ url: URL) async {
    guard fetching == nil else { return }
    fetching = url
    failure = nil
    defer { fetching = nil }
    do {
      try Inbox.save(url)
      await library.fetch(url)
    } catch {
      failure = error.localizedDescription
      return
    }
    guard let story = library.stories.first(where: { $0.url?.secured == url.secured }) else {
      if link == url {
        failure =
          library.failures[url] ?? "This article is still downloading. Try again in a moment."
      }
      return
    }
    guard visible, link == url else { return }
    query = ""
    read(story)
  }
}

private struct DeskPress: ButtonStyle {
  func makeBody(configuration: Configuration) -> some View {
    configuration.label.opacity(configuration.isPressed ? 0.55 : 1)
      .animation(.easeOut(duration: 0.09), value: configuration.isPressed)
  }
}

private struct DeskButton: ButtonStyle {
  var primary = false
  @Environment(\.isEnabled) private var enabled

  func makeBody(configuration: Configuration) -> some View {
    configuration.label
      .font(.subheadline.weight(.medium))
      .foregroundStyle(primary ? DeskColor.page : DeskColor.soft)
      .padding(.horizontal, 20)
      .frame(minHeight: 46)
      .background(primary ? DeskColor.ink : DeskColor.chip, in: .rect(cornerRadius: 6))
      .contentShape(Rectangle())
      .opacity(!enabled ? 0.5 : configuration.isPressed ? 0.7 : 1)
      .animation(.easeOut(duration: 0.09), value: configuration.isPressed)
  }
}

private struct DeskLink: ButtonStyle {
  func makeBody(configuration: Configuration) -> some View {
    configuration.label
      .font(.subheadline)
      .foregroundStyle(DeskColor.soft)
      .frame(minHeight: 44)
      .contentShape(Rectangle())
      .opacity(configuration.isPressed ? 0.55 : 1)
  }
}

private enum DeskColor {
  static let page = pair(0xFAF8F5, 0x201D1B)
  static let surface = pair(0xFFFFFF, 0x2A2623)
  static let ink = pair(0x201D1B, 0xF3F1EF)
  static let soft = pair(0x3B3733, 0xDCD7D2)
  static let muted = pair(0x70675F, 0xA3968C)
  static let pencil = pair(0x5E5751, 0xBDB3AA)
  static let rule = ink.opacity(0.2)
  static let chip = ink.opacity(0.06)

  private static func pair(_ paper: UInt32, _ night: UInt32) -> Color {
    Color(
      uiColor: UIColor { traits in
        let hex = traits.userInterfaceStyle == .dark ? night : paper
        return UIColor(
          red: CGFloat(hex >> 16 & 0xFF) / 255, green: CGFloat(hex >> 8 & 0xFF) / 255,
          blue: CGFloat(hex & 0xFF) / 255, alpha: 1)
      })
  }
}
