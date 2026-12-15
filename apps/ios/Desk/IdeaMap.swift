import SwiftUI

struct IdeaMap: View {
  let open: (Story, Int) -> Void
  let visit: (URL) -> Void
  @Environment(AccountReader.self) private var account

  var body: some View {
    Group {
      if let owner = account.owner {
        IdeaBrowser(owner: owner, open: open, visit: visit).id(owner)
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
  @AppStorage("notesList") private var list = false
  @State private var model = IdeaMapModel()
  @State private var query = ""
  @State private var matches = [IdeaGraph.Node]()
  @State private var searchFailed = false
  @State private var searching = false
  @State private var searchRetry = 0
  @State private var panel: IdeaPanel?
  @State private var opening = false
  @State private var trip: Task<Void, Never>?
  @State private var problem: URL?
  @State private var reading = false
  @FocusState private var focused: Bool

  private var term: String { query.trimmingCharacters(in: .whitespacesAndNewlines) }
  private var drawn: IdeaGraph? {
    guard let graph = model.graph, graph.nodes.count > 1, model.detail != nil,
      !typeSize.isAccessibilitySize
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
    .onDisappear { trip?.cancel() }
    .task { if model.graph == nil { await model.load(account) } }
    .task(id: [term, String(searchRetry)]) { await find(term) }
    .sheet(item: $panel) { sheet in
      IdeaMapPanel(panel: sheet, owner: owner) { target, pin in
        panel = nil
        Task {
          guard account.owner == owner else { return }
          await model.load(account, target: target, pin: pin)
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
        VStack(alignment: .leading, spacing: 18) {
          search.id("top")
          if !term.isEmpty { results } else { map }
        }
        .frame(maxWidth: 700, alignment: .leading)
        .padding()
        .frame(maxWidth: .infinity)
      }
      .onChange(of: model.graph?.current?.reference) { _, _ in proxy.scrollTo("top", anchor: .top)
      }
      .onChange(of: reading) { _, _ in proxy.scrollTo("detail", anchor: .top) }
      .scrollDismissesKeyboard(.interactively)
    }
  }

  private func canvas(_ graph: IdeaGraph) -> some View {
    IdeaMapCanvas(
      graph: graph, select: select, explain: { panel = .connection(graph, $0) },
      connect: { a, b in
        panel = .connection(graph, graph.edge(between: a, and: b), explain: false)
      }
    )
    .id(graph.nodes.map(\.reference)).disabled(model.loading || opening)
  }

  private var search: some View {
    HStack {
      if !model.history.isEmpty && term.isEmpty {
        Button("Previous idea", systemImage: "arrow.uturn.backward") {
          Task { await model.back(account) }
        }.buttonStyle(RoomyIcon()).disabled(model.loading)
      }
      HStack {
        Image(systemName: "magnifyingglass").foregroundStyle(DeskColor.muted)
        TextField("Find an idea", text: $query, prompt: .quiet("Find an idea")).focused($focused)
          .textInputAutocapitalization(.never).autocorrectionDisabled()
        if !query.isEmpty {
          Button("Clear search", systemImage: "xmark.circle.fill") {
            query = ""
            focused = false
          }
          .buttonStyle(RoomyIcon()).foregroundStyle(DeskColor.muted)
        }
      }
      .padding(.horizontal, 14).frame(minHeight: 46)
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
      RetryRow(message: issue) { Task { await model.retry(account) } }
    }
    if model.loading { ProgressView("Opening ideas") }
    if let graph = model.graph, let centre = graph.current, let detail = model.detail {
      Group {
        if let drawn, !split {
          canvas(drawn)
          IdeaMapLegend(kinds: graph.kinds)
        }
        idea(centre, detail).id("detail")
        if graph.nodes.count == 1 && detail.canWrite {
          Text("Write a connected note to start a thread here.").foregroundStyle(DeskColor.muted)
        } else if graph.nodes.count > 1 {
          Text("Connections").font(.headline).accessibilityAddTraits(.isHeader)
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
        if split { IdeaMapLegend(kinds: graph.kinds) }
      }.disabled(model.loading || opening)
    } else if !model.loading && model.issue == nil {
      PaperBlank(
        "No notes yet", systemImage: "pencil.line",
        description: Text("Write a note as you read, or search for a highlight or a kept answer."))
    }
  }

  private func nodeButton(_ node: IdeaGraph.Node) -> some View {
    Button {
      select(node)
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

  private func idea(_ node: IdeaGraph.Node, _ detail: IdeaGraph.Detail) -> some View {
    VStack(alignment: .leading, spacing: 12) {
      Label(node.title, systemImage: node.symbol).font(.subheadline.weight(.medium))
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
        if node.kind != "article" {
          Button("Reply", systemImage: "arrowshape.turn.up.left") {
            panel = .compose(node, detail.text)
          }.buttonStyle(DeskButton())
        }
        Button("New connected note", systemImage: "square.and.pencil") {
          panel = .compose(node, nil)
        }.buttonStyle(DeskButton())
      } else if node.kind == "vault" {
        Text("You can write beside a vault note once it connects to an article.")
          .font(.callout).foregroundStyle(DeskColor.muted)
      }
    }.frame(maxWidth: .infinity, alignment: .leading)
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

  private func select(_ node: IdeaGraph.Node) {
    guard !opening else { return }
    query = ""
    focused = false
    if model.graph?.current?.reference == node.reference {
      reading.toggle()
    } else {
      Task { await model.load(account, target: node.reference) }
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
