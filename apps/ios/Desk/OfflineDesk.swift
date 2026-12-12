import SwiftUI

struct OfflineDesk: View {
  let lastRead: String
  let open: (Story) -> Void
  let add: () -> Void
  let importAccount: () -> Void
  let online: () -> Void

  @Environment(Library.self) private var library
  @Environment(AccountReader.self) private var account
  @Environment(\.scenePhase) private var phase
  @Environment(\.accessibilityReduceMotion) private var still
  @ScaledMetric(relativeTo: .largeTitle) private var display = 46.0
  @ScaledMetric(relativeTo: .title) private var numeral = 34.0
  @ScaledMetric(relativeTo: .title2) private var heading = 26.0
  @State private var time: DeskTime?
  @State private var bibleOnly = false
  @State private var bibleQuestion = ""
  @State private var query = ""
  @State private var picks = AccountPicks()
  @State private var spread: Spread?
  @State private var visit = 0
  @State private var opening: String?
  @State private var problem: (id: String, text: String)?
  @AppStorage("accountSeen") private var known = false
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
    let ask: AccountAsk?
    let deal: AccountDeal
  }

  private struct Spread {
    let hand: DeskHand
    let pending: Bool
    let answered: Bool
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
      }, ask: ask, deal: picks.deal)
  }
  private var ask: AccountAsk? {
    guard !bibleOnly else { return nil }
    return account.owner.map {
      AccountAsk(owner: $0, time: time, topic: link == nil ? trimmed : "", visit: visit)
    }
  }
  private var current: DeskOffer? {
    guard let hand = spread?.hand, hand.offers.indices.contains(index) else { return nil }
    return hand.offers[index]
  }
  private var shown: DeskOffer? { current ?? spread?.hand.longer }
  private var connected: Bool { account.owner != nil && picks.deal.phase != .failed }
  private var searching: Bool {
    account.owner != nil && picks.deal.more && !picks.deal.stalled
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
        if !typing { status }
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
    .pdfDrop(isEnabled: !bibleOnly)
    .onAppear { visible = true }
    .onDisappear { visible = false }
    .onChange(of: query) { failure = nil; if trimmed.isEmpty { bibleQuestion = "" } }
    .onChange(of: account.owner, initial: true) { _, owner in
      if owner != nil { known = true }
    }
    .onChange(of: phase) { _, value in
      guard value == .active, let ask else { return }
      if ask.resting || picks.deal.phase == .failed { visit += 1 }
    }
    .task(id: "\(account.owner ?? "")-\(account.preferenceRevision)") {
      bibleOnly = false
      guard account.owner != nil else { return }
      let preferences: ReadingPreferences? = try? await account.query("bible:preferences")
      if !Task.isCancelled { bibleOnly = preferences?.bibleOnly == true }
    }
    .task(id: ask) { await picks.load(ask, from: account) }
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
          choose(time == choice ? nil : choice)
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
      if bibleOnly {
        BibleChoice(time: time, question: bibleQuestion, online: online)
          .id("\(time?.rawValue ?? 0)-\(bibleQuestion)")
      } else if let link {
        linkCard(link).transition(.opacity)
      } else if let spread {
        if let revisit = picks.deal.revisit, ask?.resting == true, current?.role != .resume, index == 0 {
          RevisitChoice(item: revisit, open: open) {
            visit += 1
          }.id(revisit.articleId)
        } else if spread.pending {
          waiting(spread.hand).transition(.opacity)
        } else if let offer = shown, current != nil || spread.hand.offers.isEmpty {
          card(offer, hand: spread.hand)
            .id(offer.id)
            .transition(
              .asymmetric(
                insertion: .offset(
                  x: still ? 0 : direction * 24, y: still || direction != 0 ? 0 : 8
                ).combined(with: .opacity),
                removal: .opacity))
        } else if !spread.hand.offers.isEmpty {
          if searching {
            waiting(spread.hand).transition(.opacity)
          } else {
            end(spread.hand).transition(.opacity)
          }
        } else {
          nothing(spread.hand).transition(.opacity)
        }
      }
    }
  }

  private func waiting(_ hand: DeskHand) -> some View {
    DeskWait(
      size: heading, label: hand.time.map { "For \($0.spoken)" } ?? "From your account")
  }

  private func card(_ offer: DeskOffer, hand: DeskHand) -> some View {
    VStack(alignment: .leading, spacing: 0) {
      if offer.role == .longer, let time = hand.time {
        Text(
          hand.topic.isEmpty
            ? "Nothing fits in \(time.spoken)."
            : "Nothing about “\(hand.topic)” fits in \(time.spoken)."
        )
        .font(.subheadline).foregroundStyle(DeskColor.soft).lineLimit(2).padding(.bottom, 10)
      } else {
        label(title(offer, hand: hand))
      }
      VStack(alignment: .leading, spacing: 6) {
        Text(offer.title)
          .font(.system(size: heading, design: .serif))
          .lineLimit(typing ? 2 : 3)
          .fixedSize(horizontal: false, vertical: true)
          .accessibilityAddTraits(.isHeader)
        Text(detail(offer))
          .font(.footnote).foregroundStyle(DeskColor.muted).lineLimit(1)
      }
      if offer.progress > 0 {
        progress(offer.progress).padding(.top, 12)
      }
      if !offer.reason.isEmpty {
        Text(offer.reason)
          .font(.subheadline).foregroundStyle(DeskColor.pencil).lineLimit(2)
          .padding(.top, 10)
      }
      HStack(spacing: 10) {
        Button(opening == offer.id ? "Opening…" : readLabel(offer)) {
          Task { await read(offer) }
        }
        .buttonStyle(DeskButton(primary: true))
        .disabled(opening != nil)
        if offer.role == .longer {
          Button("Any length") { choose(nil) }.buttonStyle(DeskButton())
        } else {
          Button("Another") { move(1) }.buttonStyle(DeskButton())
        }
      }
      .padding(.top, 16)
      if let problem, problem.id == offer.id {
        Text(problem.text)
          .font(.subheadline).foregroundStyle(DeskColor.ink)
          .fixedSize(horizontal: false, vertical: true)
          .padding(.top, 12)
      }
      HStack(spacing: 24) {
        if opening == offer.id, let copy = self.copy(of: offer) {
          Button("Open the copy on this device") { read(copy) }
        } else {
          Button(isSaved(offer) ? "Saved" : "Save for later") { toggleSaved(offer) }
            .accessibilityHint(isSaved(offer) ? "Removes it from Saved" : "")
            .disabled(offer.card.map { picks.saving.contains($0.article) } ?? false)
        }
        if offer.role != .longer, index > 0 {
          Button("Previous") { move(-1) }
        }
      }
      .buttonStyle(DeskLink())
      .padding(.top, 2)
    }
    .accessibilityElement(children: .contain)
  }

  private func detail(_ offer: DeskOffer) -> String {
    guard let minutes = offer.minutes else {
      let share = offer.progress.formatted(.percent.precision(.fractionLength(0)))
      return "\(offer.source) · \(share) read"
    }
    return "\(offer.source) · \(minutes) min\(offer.progress > 0 ? " left" : "")"
  }

  private func progress(_ share: Double) -> some View {
    Capsule().fill(DeskColor.rule)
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
      if account.owner != nil {
        Button("Save to account and read") {
          Task {
            fetching = url
            defer { fetching = nil }
            do {
              let story = try await account.saveLink(url)
              guard visible, link == url else { return }
              query = ""
              read(story)
            } catch { failure = error.localizedDescription }
          }
        }.buttonStyle(DeskLink()).disabled(fetching != nil)
      }
    }
  }

  private func end(_ hand: DeskHand) -> some View {
    VStack(alignment: .leading, spacing: 0) {
      Text(ending(hand))
        .font(.system(size: heading, design: .serif))
        .fixedSize(horizontal: false, vertical: true)
      HStack(spacing: 10) {
        Button("Previous") { move(-1) }.buttonStyle(DeskButton())
        if picks.deal.stalled {
          Button("Retry") { Task { await picks.more(from: account) } }.buttonStyle(DeskButton())
        } else {
          Button("Start again") { restart() }.buttonStyle(DeskButton())
        }
      }.padding(.top, 16)
    }
  }

  @ViewBuilder private func nothing(_ hand: DeskHand) -> some View {
    if !hand.topic.isEmpty {
      message(
        "Nothing here about “\(hand.topic)”.",
        connected
          ? "This searches your account and this device."
          : "This searches the articles on this device."
      ) {
        Button("Open Marginalia online", action: online).buttonStyle(DeskButton())
      }
    } else if connected, hand.time != nil {
      message(
        "You have read everything waiting.", "New articles arrive as your sources update."
      ) {
        Button("Open Marginalia online", action: online).buttonStyle(DeskButton())
      }
    } else if connected {
      message(
        "Nothing in progress.", "Choose a time, and your account offers an article that fits."
      ) {}
    } else if library.busy || !library.loading.isEmpty {
      message("Your articles are downloading.", "The first one appears here when it is ready.") {}
    } else if library.stories.isEmpty, let problem = library.loadFailure {
      message("Your saved articles did not open.", problem) {
        Button("Open Marginalia online", action: online).buttonStyle(DeskButton())
      }
    } else if library.stories.isEmpty, account.owner != nil {
      message(
        "Your account did not load.", "Try again, or paste a link in the field below."
      ) {
        Button("Retry") { visit += 1 }.buttonStyle(DeskButton(primary: true))
        others
      }
    } else if library.stories.isEmpty {
      message(
        "Start with your account.",
        "Your desk then offers one article for the time you have. You can also paste a link in the field below."
      ) {
        Button(known ? "Open your account" : "Sign in", action: online)
          .buttonStyle(DeskButton(primary: true))
        HStack(spacing: 24) {
          Button("Add an article", action: add)
          Button("Import unread articles", action: importAccount)
        }.buttonStyle(DeskLink())
      }
    } else {
      message("You have read everything here.", "Import again when you want something new.") {
        Button("Import unread articles", action: importAccount).buttonStyle(DeskButton())
        others
      }
    }
  }

  @ViewBuilder private var status: some View {
    if account.owner == nil {
      if !library.stories.isEmpty {
        Button(
          known ? "Open your account for more picks" : "Sign in for picks from your account",
          action: online
        )
        .buttonStyle(DeskLink()).padding(.top, 6)
      }
    } else if picks.deal.phase == .failed, !library.stories.isEmpty {
      HStack(spacing: 16) {
        Text("Your account did not load.").font(.subheadline).foregroundStyle(DeskColor.pencil)
        Button("Retry") { visit += 1 }.buttonStyle(DeskLink())
          .accessibilityLabel("Retry your account")
      }.padding(.top, 6)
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
        prompt: Text(bibleOnly ? "A topic or Bible passage" : "A topic, or paste a link").foregroundStyle(DeskColor.muted)
      )
      .focused($typing)
      .textInputAutocapitalization(.never)
      .autocorrectionDisabled()
      .submitLabel(link == nil ? .search : .go)
      .onSubmit {
        if bibleOnly { bibleQuestion = trimmed }
        else if let link { Task { await bring(link) } }
      }
      .accessibilityLabel(bibleOnly ? "Find a Bible passage" : "Find an article by topic, or paste a link")
      if !query.isEmpty {
        Button("Clear") { query = ""; bibleQuestion = "" }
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

  private func title(_ offer: DeskOffer, hand: DeskHand) -> String {
    switch offer.role {
    case .resume: return "Continue"
    case .best: return "Worth reading next"
    case .topic: return "About “\(hand.topic)”" + (hand.time.map { " · \($0.numeral) min" } ?? "")
    case .fit, .longer: return "For \(hand.time?.spoken ?? "now")"
    }
  }

  private func readLabel(_ offer: DeskOffer) -> String {
    switch offer.role {
    case .resume: return "Continue"
    case .longer: return "Read it anyway"
    default: return "Read now"
    }
  }

  private func ending(_ hand: DeskHand) -> String {
    if picks.deal.stalled { return "The rest of your account did not load." }
    let subject =
      hand.topic.isEmpty ? "That is everything" : "That is everything about “\(hand.topic)”"
    switch hand.time {
    case nil:
      guard hand.topic.isEmpty else { return subject + "." }
      return connected
        ? "That is everything on this device. Choose a time for more from your account."
        : "That is everything on this device."
    case .open: return subject + " for a long read."
    case .some(let time): return subject + " that fits in \(time.spoken)."
    }
  }

  private func choose(_ choice: DeskTime?) {
    direction = 0
    visit += 1
    time = choice
  }

  private func deal(_ request: Request) async {
    if !request.topic.isEmpty, request.topic != spread?.hand.topic {
      try? await Task.sleep(for: .milliseconds(250))
      guard !Task.isCancelled else { return }
    }
    let stories = library.stories
    let prior = spread.flatMap { old -> Spread? in
      let hand = old.hand
      guard hand.time == request.time, hand.topic == request.topic,
        hand.time != nil || !hand.topic.isEmpty || hand.lastRead == request.lastRead
      else { return nil }
      return old
    }
    var account = AccountDeal()
    if let ask = request.ask, request.deal.covers(ask) { account = request.deal }
    let showing = prior.map { !$0.pending && !$0.hand.offers.isEmpty } ?? false
    var lead = prior.flatMap { $0.pending ? nil : $0.hand.lead }
    if showing, prior?.answered == false, !account.cards.isEmpty {
      lead = max(lead ?? 0, index + 1)
    }
    let next = await Task.detached(priority: .userInitiated) { [account, lead] in
      DeskHand(
        stories: stories, time: request.time, topic: request.topic, lastRead: request.lastRead,
        account: account, lead: lead)
    }.value
    guard !Task.isCancelled else { return }
    let brief = account.phase == .idle || account.phase == .waiting
    let pending =
      request.ask != nil && account.loading
      && (next.offers.isEmpty || (brief && next.topic.isEmpty && next.lead == 0 && !showing))
    var place = 0
    if prior != nil {
      let held = current.flatMap { offer in next.offers.firstIndex { $0.matches(offer) } }
      place = held ?? min(index, next.offers.count)
      if place == next.offers.count, current != nil, !searching { place = 0 }
    } else {
      direction = 0
      problem = nil
    }
    withAnimation(motion) {
      spread = Spread(hand: next, pending: pending, answered: !account.cards.isEmpty)
      index = place
    }
    extend()
  }

  private func extend() {
    guard let spread, !spread.pending, let ask, picks.deal.ask == ask else { return }
    if let offer = current, let card = offer.card {
      if !ask.resting { picks.record(.presented, card, to: account) }
      if copy(of: offer)?.sync == nil {
        Task { await picks.checkSaved(card, from: account) }
      }
    }
    let offers = spread.hand.offers
    let near = offers.dropFirst(index).prefix(3).compactMap(\.card)
    Task { await picks.prepare(near, with: account) }
    if offers.count - index <= 3, index > 0 || picks.deal.cards.count < 2, !picks.deal.stalled {
      Task { await picks.more(from: account) }
    }
  }

  private func move(_ step: Int) {
    guard let hand = spread?.hand else { return }
    if step > 0, ask?.resting == false, let card = current?.card {
      picks.record(.skipped, card, to: account)
    }
    direction = Double(step)
    opening = nil
    problem = nil
    withAnimation(motion) { index = min(max(0, index + step), hand.offers.count) }
    if let offer = current {
      AccessibilityNotification.Announcement("\(offer.title), \(detail(offer))").post()
    } else {
      AccessibilityNotification.Announcement(searching ? "Finding another article" : ending(hand))
        .post()
    }
    extend()
  }

  private func restart() {
    direction = -1
    withAnimation(motion) { index = 0 }
  }

  private func copy(of offer: DeskOffer) -> Story? {
    offer.story.flatMap { id in library.stories.first { $0.id == id } }
  }

  private func read(_ story: Story) {
    typing = false
    opening = nil
    open(story)
  }

  private func read(_ offer: DeskOffer) async {
    guard opening == nil else { return }
    typing = false
    problem = nil
    opening = offer.id
    defer { if opening == offer.id { opening = nil } }
    do {
      let story = try await picks.open(offer, copy: copy(of: offer), from: account)
      guard visible, opening == offer.id, shown?.id == offer.id else { return }
      if let card = offer.card { picks.record(.opened, card, to: account) }
      read(story)
    } catch {
      guard opening == offer.id, !(error is CancellationError) else { return }
      report(error.localizedDescription, for: offer)
    }
  }

  private func report(_ text: String, for offer: DeskOffer) {
    problem = (offer.id, text)
    AccessibilityNotification.Announcement(text).post()
  }

  private func isSaved(_ offer: DeskOffer) -> Bool {
    let copy = self.copy(of: offer)
    if copy?.saved == true { return true }
    guard copy?.sync == nil, let card = offer.card else { return false }
    return picks.saved[card.article] == true
  }

  private func toggleSaved(_ offer: DeskOffer) {
    let value = !isSaved(offer)
    let place = library.stories.firstIndex { $0.id == offer.story }
    if let place {
      library.stories[place].saved = value
      library.save()
      if library.stories[place].sync != nil { return }
    }
    guard let card = offer.card else { return }
    problem = nil
    Task {
      do {
        try await picks.save(value, card, to: account)
      } catch {
        report(
          place == nil
            ? "Your account did not save this change. Try again."
            : "This change is on this device only. Your account did not save it.", for: offer)
      }
    }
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

private struct DeskWait: View {
  let size: Double
  let label: String
  @State private var late = false

  var body: some View {
    VStack(alignment: .leading, spacing: 12) {
      Text(label).font(.caption.weight(.medium)).textCase(.uppercase).tracking(0.9)
        .foregroundStyle(DeskColor.muted).lineLimit(1)
      VStack(alignment: .leading, spacing: 12) {
        RoundedRectangle(cornerRadius: 4).fill(DeskColor.chip)
          .frame(maxWidth: 360).frame(height: size)
        RoundedRectangle(cornerRadius: 4).fill(DeskColor.chip).frame(width: 140, height: 12)
      }
      .opacity(late ? 1 : 0)
    }
    .accessibilityElement(children: .ignore)
    .accessibilityLabel("Finding an article")
    .task {
      try? await Task.sleep(for: .milliseconds(150))
      if !Task.isCancelled { late = true }
    }
  }
}

private struct DeskPress: ButtonStyle {
  func makeBody(configuration: Configuration) -> some View {
    configuration.label.opacity(configuration.isPressed ? 0.55 : 1)
      .animation(.easeOut(duration: 0.09), value: configuration.isPressed)
  }
}

struct DeskButton: ButtonStyle {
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
