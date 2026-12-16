import SwiftUI

struct IdeaMap: View {
  let open: (Story, Int) -> Void
  let visit: (URL) -> Void
  var sharedModel: IdeaMapModel? = nil
  @Environment(AccountReader.self) private var account

  var body: some View {
    Group {
      if let owner = account.owner {
        IdeaBrowser(owner: owner, open: open, visit: visit, model: sharedModel).id(owner)
      } else {
        SignedOutBlank("Sign in to explore ideas")
      }
    }
    .frame(maxWidth: .infinity, maxHeight: .infinity)
    .onPaper().navigationTitle("Map of ideas")
    .navigationBarTitleDisplayMode(.inline)
  }
}

private struct IdeaBrowser: View {
  let owner: String
  let open: (Story, Int) -> Void
  let visit: (URL) -> Void
  @Environment(AccountReader.self) private var account
  @Environment(\.dynamicTypeSize) private var typeSize
  @Environment(\.verticalSizeClass) private var vertical
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @AppStorage("notesList") private var list = false
  @State private var model: IdeaMapModel
  @State private var query = ""
  @State private var matches = [IdeaGraph.Node]()
  @State private var searchFailed = false
  @State private var searching = false
  @State private var searchRetry = 0
  @State private var panel: IdeaPanel?
  @State private var opening = false
  @State private var trip: Task<Void, Never>?
  @State private var navTask: Task<Void, Never>?
  @State private var problem: URL?
  @State private var reading = false
  @State private var scrollToTopTrigger = 0
  @State private var reservedRows = 3
  @FocusState private var focused: Bool

  init(
    owner: String, open: @escaping (Story, Int) -> Void, visit: @escaping (URL) -> Void,
    model: IdeaMapModel?
  ) {
    self.owner = owner
    self.open = open
    self.visit = visit
    _model = State(initialValue: model ?? IdeaMapModel(prefetchNeighbors: true))
  }

  private var term: String { query.trimmingCharacters(in: .whitespacesAndNewlines) }
  private var drawn: IdeaGraph? {
    guard let graph = model.graph, graph.nodes.count > 1, !typeSize.isAccessibilitySize
    else { return nil }
    return graph
  }
  private var split: Bool { vertical == .compact && drawn != nil && term.isEmpty }

  var body: some View {
    HStack(spacing: 0) {
      if split, let drawn {
        ScrollView { canvas(drawn).padding(.horizontal) }
          .defaultScrollAnchor(.center).scrollBounceBehavior(.basedOnSize).padding(.bottom, 1)
      }
      page
    }
    .listKeys(search: $focused) { _ in list = true }
    .sensoryFeedback(.selection, trigger: model.committedGraph?.centre) { old, new in
      old != nil && new != nil && old != new
    }
    .onAppear {
      if let rows = model.graph?.rowSpan {
        reservedRows = max(reservedRows, rows)
      }
    }
    .onChange(of: model.graph?.rowSpan) { _, rows in
      if let rows {
        reservedRows = max(reservedRows, rows)
      }
    }
    .onDisappear {
      trip?.cancel()
      navTask?.cancel()
      model.cancelBackgroundWork()
    }
    .task {
      if model.committedGraph == nil {
        await model.load(account)
      } else if model.dirty {
        await model.revalidate(account)
      }
    }
    .task(id: [term, String(searchRetry)]) { await find(term) }
    .sheet(item: $panel) { sheet in
      IdeaMapPanel(panel: sheet, owner: owner) { target, pin in
        panel = nil
        navTask?.cancel()
        navTask = Task {
          guard account.owner == owner else { return }
          await model.load(account, target: target, pin: pin, forceRefresh: true)
        }
      }
    }
    .question(
      "Couldn’t open the article",
      isPresented: Binding(
        get: { problem != nil }, set: { if !$0 { problem = nil } }), presenting: problem
    ) { url in
      Button("Try again") { visit(url) }
      Button("Cancel", role: .cancel) {}
    } message: { _ in
      Text("Check your connection or try opening the article again.")
    }
  }

  private var page: some View {
    ScrollViewReader { proxy in
      ScrollView {
        VStack(alignment: .leading, spacing: 14) {
          search.id("top")
          if !term.isEmpty { results } else { map }
        }
        .frame(maxWidth: 700, alignment: .leading)
        .padding(.horizontal)
        .padding(.vertical, 12)
        .frame(maxWidth: .infinity)
      }
      .onChange(of: scrollToTopTrigger) { _, _ in
        if reduceMotion {
          proxy.scrollTo("top", anchor: .top)
        } else {
          withAnimation(.easeOut(duration: 0.2)) { proxy.scrollTo("top", anchor: .top) }
        }
      }
      .onChange(of: reading) { _, _ in
        if reduceMotion {
          proxy.scrollTo("detail", anchor: .top)
        } else {
          withAnimation(.easeOut(duration: 0.22)) { proxy.scrollTo("detail", anchor: .top) }
        }
      }
      .scrollDismissesKeyboard(.interactively)
    }
  }

  private func canvas(_ graph: IdeaGraph) -> some View {
    IdeaMapCanvas(
      graph: graph,
      minRows: max(3, reservedRows),
      select: { select($0, fromList: false) },
      explain: { panel = .connection(graph, $0) },
      connect: { a, b in
        panel = .connection(graph, graph.edge(between: a, and: b), explain: false)
      }
    )
    .disabled(opening)
  }

  private var search: some View {
    HStack(spacing: 6) {
      if (!model.history.isEmpty || !model.forwardHistory.isEmpty) && term.isEmpty {
        if !model.history.isEmpty {
          Button("Previous idea", systemImage: "arrow.uturn.backward") {
            navTask?.cancel()
            navTask = Task { await model.back(account) }
          }.buttonStyle(RoomyIcon())
        }
        if !model.forwardHistory.isEmpty {
          Button("Next idea", systemImage: "arrow.uturn.forward") {
            navTask?.cancel()
            navTask = Task { await model.forward(account) }
          }.buttonStyle(RoomyIcon())
        }
      }
      HStack {
        Image(systemName: "magnifyingglass").foregroundStyle(DeskColor.muted)
        TextField("Find an idea", text: $query, prompt: .quiet("Find an idea")).focused($focused)
          .textInputAutocapitalization(.never).autocorrectionDisabled()
        if model.refreshing && query.isEmpty {
          ProgressView().controlSize(.mini).accessibilityLabel("Updating map")
        }
        if !query.isEmpty {
          Button("Clear search", systemImage: "xmark.circle.fill") {
            query = ""
            focused = false
          }
          .buttonStyle(RoomyIcon()).foregroundStyle(DeskColor.muted)
        }
      }
      .padding(.horizontal, 14).frame(minHeight: 44)
      .background(DeskColor.chip, in: .capsule)
    }
  }

  @ViewBuilder private var results: some View {
    if term.count < 2 {
      Text("Type at least two characters.").foregroundStyle(DeskColor.muted)
    } else if searching {
      ProgressView("Finding ideas")
    } else if searchFailed {
      RetryRow(message: "Couldn’t search your ideas. Check your connection.") { searchRetry += 1 }
    } else if matches.isEmpty {
      PaperBlank(search: term)
    } else {
      ForEach(matches) { node in nodeButton(node) }
    }
  }

  @ViewBuilder private var map: some View {
    if let issue = model.issue {
      if model.issueRetryable {
        RetryRow(message: issue) {
          navTask?.cancel()
          navTask = Task { await model.retry(account) }
        }
      } else {
        Text(issue)
          .font(.callout)
          .foregroundStyle(DeskColor.muted)
      }
    }
    if let graph = model.graph, let centre = graph.current {
      Group {
        if let drawn, !split {
          canvas(drawn)
        }
        ZStack(alignment: .topLeading) {
          Group {
            if let detail = model.detail {
              idea(centre, detail)
            } else {
              ideaPreview(centre)
            }
          }
          .id(centre.key)
          .transition(reduceMotion ? .opacity : .opacity.combined(with: .offset(y: 6)))
        }
        .id("detail")
        .animation(reduceMotion ? nil : .easeOut(duration: 0.24), value: centre.key)
        if let detail = model.detail, graph.nodes.count == 1 && detail.canWrite {
          Text("Write a connected note to start a thread here.").foregroundStyle(DeskColor.muted)
        } else if graph.nodes.count > 1 {
          Text("Connections").font(.headline).accessibilityAddTraits(.isHeader)
            .padding(.top, 4)
          ForEach(graph.nodes.filter { $0.key != centre.key }) { node in
            VStack(alignment: .leading, spacing: 0) {
              HStack {
                nodeButton(node)
                Menu {
                  ForEach(graph.nodes.filter { $0.key != node.key }) { other in
                    Button(other.label.isEmpty ? other.title : other.label) {
                      panel = .connection(
                        graph, graph.edge(between: node, and: other), explain: false)
                    }
                  }
                } label: {
                  Image(systemName: "link").frame(width: 44, height: 44)
                }.accessibilityLabel("Connect \(node.label) to another idea")
              }
              ForEach(graph.edges.filter { graph.lists($0, under: node) }) { edge in
                let other = graph.node(edge.a == node.key ? edge.b : edge.a)
                Button {
                  panel = .connection(graph, edge)
                } label: {
                  Label(
                    [
                      other?.key == centre.key
                        ? "Why these connect" : "Connection to \(other?.label ?? "another idea")",
                      edge.phrase,
                    ].filter { !$0.isEmpty }.joined(separator: " · "),
                    systemImage: "link"
                  ).font(.subheadline).multilineTextAlignment(.leading)
                }.buttonStyle(RoomyButton())
              }
              Divider()
            }
          }
        }
        if drawn != nil {
          IdeaMapLegend(kinds: graph.kinds).padding(.top, 6)
        }
      }.disabled(opening)
    } else if model.loading {
      ProgressView("Opening ideas")
        .frame(maxWidth: .infinity, minHeight: 220)
    } else if model.issue == nil {
      PaperBlank(
        "No notes yet", systemImage: "pencil.line",
        description: Text("Write a note as you read, or search for a highlight or a kept answer."))
    }
  }

  private func nodeButton(_ node: IdeaGraph.Node) -> some View {
    Button {
      select(node, fromList: true)
    } label: {
      HStack {
        VStack(alignment: .leading, spacing: 4) {
          Label(node.title, systemImage: node.symbol).font(.caption).foregroundStyle(
            DeskColor.muted)
          Text(node.label).font(.system(.body, design: .serif)).multilineTextAlignment(.leading)
        }
        Spacer()
        Image(systemName: "chevron.right").font(.caption).foregroundStyle(DeskColor.muted)
      }.frame(minHeight: 44).contentShape(Rectangle())
    }.buttonStyle(.plain)
  }

  private func ideaPreview(_ node: IdeaGraph.Node) -> some View {
    VStack(alignment: .leading, spacing: 10) {
      Label(node.title, systemImage: node.symbol).font(.subheadline.weight(.medium))
        .foregroundStyle(DeskColor.muted)
        .accessibilityAddTraits(.isHeader)
      Text(node.label.isEmpty ? node.title : node.label)
        .font(.system(.body, design: node.kind == "answer" ? .default : .serif))
        .lineSpacing(5)
      RoundedRectangle(cornerRadius: 6)
        .fill(DeskColor.chip)
        .frame(height: 14)
        .frame(maxWidth: 220)
        .accessibilityHidden(true)
    }
    .padding(14)
    .frame(maxWidth: .infinity, alignment: .leading)
    .background(DeskColor.surface, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
    .overlay {
      RoundedRectangle(cornerRadius: 14, style: .continuous)
        .strokeBorder(DeskColor.rule.opacity(0.7), lineWidth: 1)
    }
  }

  private func idea(_ node: IdeaGraph.Node, _ detail: IdeaGraph.Detail) -> some View {
    VStack(alignment: .leading, spacing: 12) {
      Label(node.title, systemImage: node.symbol).font(.subheadline.weight(.medium))
        .foregroundStyle(DeskColor.muted)
        .accessibilityAddTraits(.isHeader)
      if let prompt = detail.prompt { Text(prompt).font(.callout).foregroundStyle(DeskColor.muted) }
      if let quote = detail.quote { Text(quote).italic().foregroundStyle(DeskColor.muted) }
      Text(detail.text).font(.system(.body, design: node.kind == "answer" ? .default : .serif))
        .lineSpacing(5).textSelection(.enabled)
        .padding(.leading, node.kind == "note" ? 12 : 0)
        .overlay(alignment: .leading) {
          if node.kind == "note" { Rectangle().fill(MarkColor.pen).frame(width: 2) }
        }
      if let path = detail.filePath { Text(path).font(.caption).foregroundStyle(DeskColor.muted) }
      Text(Date(timeIntervalSince1970: detail.createdAt / 1000), style: .date)
        .font(.caption).foregroundStyle(DeskColor.muted)
      if detail.articleId != nil {
        Button {
          go(detail)
        } label: {
          Label(detail.articleTitle ?? "Open article", systemImage: "book.pages")
            .multilineTextAlignment(.leading)
        }.buttonStyle(RoomyButton())
        if opening { ProgressView("Opening article") }
      }
      if detail.canWrite {
        ViewThatFits(in: .horizontal) {
          HStack(spacing: 10) {
            writeActions(node, detail)
          }
          VStack(alignment: .leading, spacing: 8) {
            writeActions(node, detail)
          }
        }
      } else if node.kind == "vault" {
        Text("You can write beside a vault note once it connects to an article.")
          .font(.callout).foregroundStyle(DeskColor.muted)
      }
    }
    .padding(14)
    .frame(maxWidth: .infinity, alignment: .leading)
    .background(DeskColor.surface, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
    .overlay {
      RoundedRectangle(cornerRadius: 14, style: .continuous)
        .strokeBorder(DeskColor.rule.opacity(0.7), lineWidth: 1)
    }
  }

  @ViewBuilder private func writeActions(_ node: IdeaGraph.Node, _ detail: IdeaGraph.Detail)
    -> some View
  {
    if node.kind != "article" {
      Button("Reply", systemImage: "arrowshape.turn.up.left") {
        panel = .compose(node, detail.text)
      }.buttonStyle(DeskButton())
    }
    Button("New connected note", systemImage: "square.and.pencil") {
      panel = .compose(node, nil)
    }.buttonStyle(DeskButton())
  }

  private func find(_ text: String) async {
    matches = []
    searchFailed = false
    searching = text.count >= 2
    guard searching else { return }
    defer { if !Task.isCancelled { searching = false } }
    do {
      try await Task.sleep(for: .milliseconds(240))
      guard account.owner == owner else { return }
      let found: [IdeaGraph.Node] = try await account.query("ideaGraph:search", ["query": text])
      if !Task.isCancelled && owner == account.owner { matches = found }
    } catch { if !Task.isCancelled { searchFailed = true } }
  }

  private func select(_ node: IdeaGraph.Node, fromList: Bool) {
    guard !opening else { return }
    query = ""
    focused = false
    if model.committedGraph?.current?.reference == node.reference && model.detail != nil {
      reading.toggle()
    } else {
      if fromList { scrollToTopTrigger += 1 }
      navTask?.cancel()
      navTask = Task { await model.load(account, target: node.reference) }
    }
  }

  private func go(_ detail: IdeaGraph.Detail) {
    guard !opening, let article = detail.articleId else { return }
    opening = true
    trip = Task {
      defer { opening = false }
      guard account.owner == owner else { return }
      var place = Notebook.Place(article: article)
      do {
        place = try await detail.place(using: account)
        guard account.owner == owner else { return }
        let story = try await account.readArticle(article, unit: place.unit)
        if account.owner == owner, !Task.isCancelled { open(story, place.index(in: story)) }
      } catch {
        if account.owner == owner, !Task.isCancelled { problem = place.url }
      }
    }
  }
}
