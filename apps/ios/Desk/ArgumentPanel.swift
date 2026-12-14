import SwiftUI

struct ArgumentPanel: View {
  @Binding var story: Story
  @Binding var open: Bool
  let jump: (Int) -> Void
  let define: () -> Void
  @Environment(AccountReader.self) private var account
  @Environment(Library.self) private var library
  @State private var working = false
  @State private var problem: String?
  @State private var more = false
  @State private var map = false

  private var words: Int {
    story.paragraphs.reduce(0) { $0 + $1.split(whereSeparator: \.isWhitespace).count }
  }
  private var canWrite: Bool {
    story.sync != nil && story.sync?.unit == nil && account.owner != nil
      && account.owner == story.accountID
  }

  var body: some View {
    if story.argument != nil || canWrite {
      VStack(alignment: .leading, spacing: 14) {
        if working {
          HStack(spacing: 10) {
            ProgressView()
            Text("Reading all \(words.formatted()) words")
          }.foregroundStyle(DeskColor.muted).accessibilityElement(children: .combine)
        } else if let argument = story.argument {
          summary(argument)
        } else {
          Button(action: write) {
            HStack(spacing: 6) {
              Text("Summary, key claims and a map, before you start")
                .multilineTextAlignment(.leading)
              Image(systemName: "arrow.right").accessibilityHidden(true)
            }.frame(minHeight: 44).contentShape(Rectangle())
          }.buttonStyle(.plain).foregroundStyle(DeskColor.pencil)
        }
        if let problem { Problem(problem) }
      }
      .font(.subheadline)
    }
  }

  @ViewBuilder private func summary(_ argument: Argument) -> some View {
    VStack(alignment: .leading, spacing: 16) {
      Button {
        withAnimation(.snappy) { open.toggle() }
      } label: {
        HStack {
          ViewThatFits(in: .horizontal) {
            HStack {
              Text("Summary").fontWeight(.semibold)
              Text(count(argument)).foregroundStyle(DeskColor.muted)
            }.fixedSize()
            VStack(alignment: .leading, spacing: 2) {
              Text("Summary").fontWeight(.semibold)
              Text(count(argument)).foregroundStyle(DeskColor.muted)
            }.multilineTextAlignment(.leading)
          }
          Spacer()
          Image(systemName: "chevron.down").rotationEffect(.degrees(open ? 180 : 0))
            .foregroundStyle(DeskColor.muted).accessibilityHidden(true)
        }.frame(minHeight: 44).contentShape(Rectangle())
      }.buttonStyle(.plain).accessibilityValue(open ? "Open" : "Folded")
      if open {
        if let thesis = argument.thesis {
          label("The one point")
          Text(thesis).font(.system(.title3, design: .serif)).textSelection(.enabled)
          layer("In short", $more)
          if more { body(argument.gist) }
        } else {
          body(argument.gist)
        }
        layer("The map", $map)
        if map { connections(argument) }
        HStack {
          Text(
            [argument.modelName, "\(words.formatted()) words"].compactMap { $0 }
              .joined(separator: " · ")
          ).font(.caption).foregroundStyle(DeskColor.muted)
          Spacer()
          Button("Define a word", action: define)
          if canWrite { Button("Redo", action: write).padding(.leading, 12) }
        }.buttonStyle(RoomyButton())
      }
    }
    .padding(.horizontal, 16).padding(.vertical, 4)
    .background(DeskColor.surface, in: .rect(cornerRadius: 8))
    .overlay { RoundedRectangle(cornerRadius: 8).strokeBorder(DeskColor.rule) }
  }

  private func count(_ argument: Argument) -> String {
    if let ideas = argument.ideas {
      return "\(ideas.count) ideas · \(argument.links?.count ?? 0) connections"
    }
    return argument.claims.map { "\($0.count) claims" } ?? ""
  }

  private func label(_ text: String) -> some View {
    Text(text).font(.caption.weight(.medium)).foregroundStyle(DeskColor.muted)
      .accessibilityAddTraits(.isHeader)
  }

  private func body(_ text: String) -> some View {
    Text(text).font(.system(.body, design: .serif)).lineSpacing(5).foregroundStyle(DeskColor.soft)
      .textSelection(.enabled)
  }

  private func layer(_ title: String, _ shown: Binding<Bool>) -> some View {
    Button {
      withAnimation(.snappy) { shown.wrappedValue.toggle() }
    } label: {
      HStack(spacing: 6) {
        Text(title)
        Image(systemName: "chevron.down").font(.caption)
          .rotationEffect(.degrees(shown.wrappedValue ? 180 : 0)).accessibilityHidden(true)
      }.frame(minHeight: 44).contentShape(Rectangle())
    }
    .buttonStyle(.plain).foregroundStyle(DeskColor.pencil)
    .accessibilityValue(shown.wrappedValue ? "Open" : "Folded")
  }

  @ViewBuilder private func connections(_ argument: Argument) -> some View {
    if let ideas = argument.ideas {
      label("How the ideas connect")
      ArgumentMap(ideas: ideas, links: argument.links ?? [], jump: go)
      if let flow = argument.flow {
        label("How it fits together")
        body(flow)
      }
    } else {
      ForEach(Array((argument.claims ?? []).enumerated()), id: \.offset) { index, claim in
        VStack(alignment: .leading, spacing: 6) {
          body("\(index + 1). \(claim.text)")
          PassageChips(paragraphs: claim.paragraphs, jump: go)
        }
      }
      Text("Redo this summary to get the idea map.").foregroundStyle(DeskColor.muted)
    }
  }

  private func go(_ paragraph: Int) {
    if let index = story.native(paragraph - 1) { jump(index) }
  }

  func write() {
    guard !working, canWrite, let sync = story.sync else { return }
    working = true
    problem = nil
    let id = story.id
    Task {
      defer { working = false }
      do {
        var args: [String: Any] = [
          "articleId": sync.article, "title": story.title, "paragraphs": story.sharedLines,
        ]
        if let old = story.argument { args["expectedSummaryId"] = old._id }
        let _: Acknowledgement = try await account.invoke(
          "action", "actions/summarize:generate", args)
        await account.enrich(id)
        open = true
      } catch {
        problem = (error as? Refusal)?.reason ?? "Couldn’t summarise this one. Try again."
      }
    }
  }
}

struct PassageChips: View {
  let paragraphs: [Int]
  let jump: (Int) -> Void

  var body: some View {
    ScrollView(.horizontal) {
      HStack(spacing: 8) {
        ForEach(paragraphs, id: \.self) { number in
          Button {
            jump(number)
          } label: {
            Text("¶\(number)").font(.caption.monospacedDigit()).foregroundStyle(DeskColor.soft)
              .padding(.horizontal, 10).frame(minWidth: 44, minHeight: 32)
              .background(DeskColor.chip, in: .rect(cornerRadius: 6))
              .frame(minHeight: 44).contentShape(Rectangle())
          }.buttonStyle(.plain).accessibilityLabel("Paragraph \(number)")
        }
      }
    }.scrollIndicators(.hidden)
  }
}

struct ArgumentMap: View {
  let ideas: [Argument.Idea]
  let links: [Argument.Link]
  let jump: (Int) -> Void
  @State private var chosen: String?

  static func phrase(_ relation: String) -> String {
    switch relation {
    case "leads_to": "Leads to"
    case "contrasts": "Contrasts with"
    case "illustrates": "Illustrates"
    default: "Supports"
    }
  }

  private func near(_ id: String) -> Bool {
    guard let chosen else { return true }
    return id == chosen
      || links.contains { ($0.from == chosen && $0.to == id) || ($0.to == chosen && $0.from == id) }
  }

  private func tint(_ role: String) -> Color {
    switch role {
    case "counterpoint": Color(uiColor: Annotation.tint(.pushback, question: false))
    case "evidence": Color(uiColor: Annotation.tint(.support, question: false))
    case "premise": Color(uiColor: Annotation.tint(.connection, question: false))
    case "conclusion": DeskColor.ink
    default: DeskColor.pencil
    }
  }

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      ForEach(Array(ideas.enumerated()), id: \.element.id) { index, idea in
        node(idea, last: index == ideas.count - 1).opacity(near(idea.id) ? 1 : 0.4)
      }
    }
  }

  private func node(_ idea: Argument.Idea, last: Bool) -> some View {
    HStack(alignment: .top, spacing: 14) {
      Circle().fill(tint(idea.role)).frame(width: 12, height: 12).padding(.top, 6)
        .frame(maxHeight: .infinity, alignment: .top)
        .background(alignment: .top) {
          if !last { Rectangle().fill(DeskColor.rule).frame(width: 1).padding(.top, 18) }
        }
      VStack(alignment: .leading, spacing: 8) {
        Button {
          withAnimation(.snappy) { chosen = chosen == idea.id ? nil : idea.id }
        } label: {
          VStack(alignment: .leading, spacing: 4) {
            Text(idea.role.capitalized).font(.caption).foregroundStyle(tint(idea.role))
            Text(idea.label).font(.system(.headline, design: .serif))
              .multilineTextAlignment(.leading)
          }.frame(minHeight: 44, alignment: .leading).contentShape(Rectangle())
        }.buttonStyle(.plain).accessibilityHint("Shows what this idea connects to")
        Text(idea.detail).foregroundStyle(DeskColor.soft)
        ForEach(links.indices.filter { links[$0].from == idea.id }, id: \.self) { index in
          if let target = ideas.first(where: { $0.id == links[index].to }) {
            (Text(Self.phrase(links[index].relation) + " ").foregroundStyle(DeskColor.muted)
              + Text(target.label).foregroundStyle(DeskColor.soft)).font(.footnote)
          }
        }
        PassageChips(paragraphs: idea.paragraphs, jump: jump)
      }.padding(.bottom, 18)
    }
  }
}
