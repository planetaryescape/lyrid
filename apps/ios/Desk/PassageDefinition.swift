import SwiftUI
import UIKit

struct PassageDefinition: View {
  let story: Story
  let paragraph: Int
  let followUp: ((AnswerThread) -> Void)?
  let settled: ((AnswerThread) -> Void)?
  @Environment(AccountReader.self) private var account
  @Environment(Library.self) private var library
  @Environment(\.dismiss) private var dismiss
  @State private var context: DefinitionContext?
  @State private var answer: CompanionAnswer?
  @State private var problem: String?
  @State private var working = false
  @State private var attempt = 0
  @AppStorage(Companion.deviceOnlyKey) private var deviceOnly = false
  @ScaledMetric(relativeTo: .body) private var base: CGFloat = 20
  @State private var entries: [WordMeaning]?
  @State private var expanded = false
  @State private var moreContext = false
  @State private var dictionaryUnavailable = false
  @State private var detent: PresentationDetent = .medium
  @Environment(\.dynamicTypeSize) private var typeSize
  private var choice: TypeChoice { ReadingType.shared.choice }
  private var size: CGFloat { base * choice.scale }
  private var readingFont: Font { Font(choice.face.font(size)) }
  private var leading: CGFloat { choice.spacing * size }
  @State private var kept = false
  @State private var thread: AnswerThread?
  @State private var unsaved: DefinitionRecord?
  @State private var typedWord = ""

  private var canAsk: Bool {
    !deviceOnly && account.canAsk(story) || OfflineModels.shared.available
  }

  private struct Lookup: Equatable {
    let context: DefinitionContext?
    let attempt: Int
    let owner: String?
    let deviceOnly: Bool
  }

  init(
    story: Story, paragraph: Int, selection: String = "", offset: Int? = nil,
    followUp: ((AnswerThread) -> Void)? = nil, settled: ((AnswerThread) -> Void)? = nil
  ) {
    self.story = story
    self.paragraph = paragraph
    self.followUp = followUp
    self.settled = settled
    _context = State(
      initialValue: DefinitionContext(
        story: story, paragraph: paragraph, selection: selection, offset: offset))
  }

  var body: some View {
    VStack(spacing: 0) {
      HStack {
        Text("Define").font(.caption.weight(.medium)).textCase(.uppercase).tracking(0.9)
          .foregroundStyle(DeskColor.muted)
        Spacer()
        Button("Done") { dismiss() }.font(.subheadline.weight(.medium)).buttonStyle(RoomyButton())
      }
      .escape { dismiss() }
      .padding(.horizontal, 24).padding(.top, 12)
      ScrollView {
        VStack(alignment: .leading, spacing: 18) {
          if let context {
            entry(context)
          } else if story.paragraphs.indices.contains(paragraph) {
            Text("Which word?").font(.system(.title, design: .serif, weight: .light))
            Text("Tap a word, or select a phrase and choose Define in context.")
              .font(.subheadline).foregroundStyle(DeskColor.pencil)
            DefinitionSelection(text: story.paragraphs[paragraph], tapWord: true) {
              selection, offset in
              context = DefinitionContext(
                story: story, paragraph: paragraph, selection: selection, offset: offset)
              problem = context == nil ? "Select a word or phrase up to 200 characters long." : nil
            }
            .accessibilityIdentifier("definition.passage")
            HStack(spacing: 8) {
              TextField("Or type a word from this passage", text: $typedWord, prompt: .quiet("Or type a word from this passage"))
                .textFieldStyle(.plain)
                .padding(.horizontal, 12).frame(minHeight: 44)
                .background(DeskColor.surface, in: .rect(cornerRadius: 6))
                .overlay { RoundedRectangle(cornerRadius: 6).strokeBorder(DeskColor.rule) }
                .onSubmit { chooseTypedWord() }
              Button("Define") { chooseTypedWord() }
                .buttonStyle(DeskButton(primary: true))
                .disabled(typedWord.trimmed.isEmpty)
            }
            if let problem { Text(problem).font(.subheadline).foregroundStyle(DeskColor.pencil) }
          } else {
            Text("This passage is unavailable.")
          }
        }
        .frame(maxWidth: 620, alignment: .leading)
        .padding(.horizontal, 24).padding(.top, 8).padding(.bottom, 32)
        .frame(maxWidth: .infinity)
      }
      .scrollBounceBehavior(.basedOnSize)
    }
    .foregroundStyle(DeskColor.ink).tint(DeskColor.ink)
    .presentationBackground(DeskColor.page)
    .presentationDetents([.medium, .large], selection: $detent)
    .presentationDragIndicator(.visible)
    .task(
      id: Lookup(context: context, attempt: attempt, owner: account.owner, deviceOnly: deviceOnly)
    ) {
      guard let context else { return }
      if entries == nil {
        do {
          let words = try await EnglishDictionary.shared.meanings(in: context)
          try Task.checkCancellation()
          entries = words
        } catch {
          guard !Task.isCancelled else { return }
          entries = []
          dictionaryUnavailable = true
        }
      }
      if answer == nil { await define(context) }
    }
  }

  @ViewBuilder private func entry(_ context: DefinitionContext) -> some View {
    let line = context.passage(expanded: moreContext)
    let choices = WordMeaning.preview(entries ?? [])
    let previews = answer == nil || choices.count > 1 ? choices : []
    VStack(alignment: .leading, spacing: 9) {
      if context.word.count <= 64 {
        Text(context.word).font(
          context.word.count > 20
            ? readingFont : Font(choice.face.font(size * 1.55, bold: true))
        ).bold()
          .accessibilityAddTraits(.isHeader)
      }
      Text(sentence(line.text, selection: line.selection)).font(readingFont)
        .lineSpacing(leading).foregroundStyle(DeskColor.pencil)
        .accessibilityIdentifier("definition.sentence")
      if moreContext || line.text != context.sentence {
        Button(moreContext ? "Less context" : "More context") {
          moreContext.toggle()
          if moreContext { detent = .large }
        }.font(.subheadline.weight(.medium)).frame(minHeight: 44)
      }
    }
    Divider().overlay(DeskColor.pencil.opacity(0.18))
    if let answer {
      Text(AnswerText.inline(answer.text))
        .font(readingFont).lineSpacing(leading).textSelection(.enabled)
        .accessibilityIdentifier("definition.reply")
      HStack {
        Text(answer.onDevice ? "On this device" : "In this sentence")
        Spacer()
        ReadingSupport.report.labelStyle(.iconOnly).frame(minWidth: 44, minHeight: 44)
      }.font(.subheadline).foregroundStyle(DeskColor.pencil)
      if let thread { actions(thread) }
      if let unsaved {
        Text("This definition isn’t in your dictionary yet.").font(.subheadline).foregroundStyle(
          DeskColor.pencil)
        Button("Save it again") { save(unsaved) }.buttonStyle(DeskButton())
      }
    } else if working {
      ProgressView("Reading the sentence…").font(.subheadline).tint(DeskColor.pencil)
    }
    if let entries {
      ForEach(previews) { entry in meaning(entry, for: context) }
      if entries.isEmpty && answer == nil && !working {
        Text(
          dictionaryUnavailable
            ? "The English dictionary couldn’t open." : "No English entry for this selection."
        )
        .foregroundStyle(DeskColor.pencil)
      }
    } else if answer == nil && !working {
      ProgressView("Looking up the word…").font(.subheadline).tint(DeskColor.pencil)
    }
    if answer == nil && !working, let word = previews.first, settled != nil {
      let found = AnswerThread(
        mode: .define, selection: context.word, paragraph: paragraph,
        turns: [.answer(word.definition)], onDevice: true, localOnly: true)
      actions(found)
    }
    if let problem, !working {
      Problem(problem)
      Button("Try again") { attempt += 1 }.buttonStyle(DeskButton())
    }
    if let entries, !entries.isEmpty {
      let remaining = entries.filter { !previews.contains($0) }
      if !remaining.isEmpty {
        DisclosureGroup(
          isExpanded: Binding(
            get: { expanded },
            set: { value in
              expanded = value
              if value { detent = .large }
            })
        ) {
          LazyVStack(alignment: .leading, spacing: 16) {
            ForEach(remaining) { entry in
              Divider()
              meaning(entry, for: context)
            }
          }.padding(.vertical, 10)
        } label: {
          Text(
            previews.isEmpty
              ? "Dictionary meanings (\(entries.count))" : "Other meanings (\(remaining.count))"
          )
          .font(.subheadline.weight(.medium)).frame(minHeight: 44)
        }
      }
      Text("Open English Wordnet · 2026").font(.caption).foregroundStyle(DeskColor.pencil)
    }
    Button("Another word") {
      self.context = nil
      answer = nil
      problem = nil
      kept = false
      thread = nil
      unsaved = nil
      entries = nil
      expanded = false
      dictionaryUnavailable = false
      moreContext = false
      working = false
    }.buttonStyle(DeskButton())
  }

  private func actions(_ found: AnswerThread) -> some View {
    let layout =
      typeSize.isAccessibilitySize
      ? AnyLayout(VStackLayout(alignment: .leading, spacing: 2))
      : AnyLayout(HStackLayout(spacing: 24))
    return layout {
      if let followUp, canAsk {
        Button {
          let current = thread ?? found
          settled?(current)
          followUp(current)
        } label: {
          Label("Ask a follow-up", systemImage: "text.bubble")
            .frame(minHeight: 44)
            .contentShape(Rectangle())
        }
      }
      if let settled {
        if kept {
          Label("Kept", systemImage: "checkmark")
            .foregroundStyle(DeskColor.soft)
            .frame(minHeight: 44)
        } else {
          Button {
            var done = found
            done.kept = true
            done.dirty = done.localOnly != true
            thread = done
            settled(done)
            library.save()
            kept = true
          } label: {
            Label(
              found.localOnly == true ? "Keep on device" : "Keep in the margin",
              systemImage: "bookmark"
            )
            .frame(minHeight: 44)
            .contentShape(Rectangle())
          }
        }
      }
    }.font(.subheadline.weight(.medium))
  }

  private func sentence(_ text: String, selection: NSRange) -> AttributedString {
    var line = AttributedString(text)
    if let match = Range(selection, in: text),
      let range = Range(match, in: line)
    {
      line[range].foregroundColor = DeskColor.ink
      line[range].underlineStyle = .single
    }
    return line
  }

  private func meaning(_ entry: WordMeaning, for context: DefinitionContext) -> some View {
    VStack(alignment: .leading, spacing: 6) {
      Text(
        entry.word == context.word.lowercased() ? entry.heading : entry.word + " · " + entry.heading
      )
      .font(.subheadline.italic()).foregroundStyle(DeskColor.pencil)
      Text(entry.definition).font(readingFont).lineSpacing(leading)
        .textSelection(.enabled)
    }.frame(maxWidth: .infinity, alignment: .leading)
  }

  private func chooseTypedWord() {
    let term = typedWord.trimmed
    guard !term.isEmpty, story.paragraphs.indices.contains(paragraph) else { return }
    if term.count > 200 {
      problem = "Select a word or phrase up to 200 characters long."
      return
    }
    let line = story.paragraphs[paragraph]
    let nsLine = line as NSString
    let escaped = NSRegularExpression.escapedPattern(for: term)
    let wordRange: NSRange? = {
      guard let regex = try? NSRegularExpression(pattern: "\\b\(escaped)\\b", options: .caseInsensitive),
        let match = regex.firstMatch(in: line, range: NSRange(location: 0, length: nsLine.length))
      else { return nil }
      return match.range
    }()
    let range =
      wordRange
      ?? nsLine.range(of: term, options: [.caseInsensitive, .diacriticInsensitive])
    guard range.location != NSNotFound else {
      problem = "“\(term)” wasn’t found in this passage."
      return
    }
    let matched = nsLine.substring(with: range)
    context = DefinitionContext(story: story, paragraph: paragraph, selection: matched, offset: range.location)
    if context == nil {
      problem = "“\(term)” wasn’t found in this passage."
    } else {
      problem = nil
      typedWord = ""
    }
  }

  private func save(_ record: DefinitionRecord) {
    do {
      try library.recordDefinition(record, for: story)
      unsaved = nil
    } catch { unsaved = record }
  }

  private func define(_ context: DefinitionContext) async {
    problem = nil
    let owner = account.owner
    let registration = account.plan.active?.id
    let plan = account.canUsePlan(story)
    let online =
      !deviceOnly
      && (plan
        || (!account.plan.inUse && owner != nil && owner == story.accountID
          && account.canAnswer(story)))
    guard online || OfflineModels.shared.available else {
      working = false
      return
    }
    working = true
    defer { if !Task.isCancelled { working = false } }
    do {
      let result = try await Companion.answer(
        deviceOnly: deviceOnly,
        cloud: online
          ? {
            if plan {
              return try await account.plan.answer(
                instructions: Companion.definitionInstructions,
                input: Companion.definitionPrompt(context))
            }
            return try await account.companion(
              context.request(title: story.title, sync: story.sync))
          }
          : nil,
        device: OfflineModels.shared.available
          ? { try await context.onDevice(meanings: entries ?? []) } : nil)
      try Task.checkCancellation()
      guard owner == account.owner else { return }
      let local = plan || result.onDevice
      let record = try DefinitionRecord(context: context, answer: result.text, localOnly: local)
      answer = result
      if let settled {
        let found = AnswerThread(
          mode: .define, selection: context.word, paragraph: paragraph,
          turns: [.answer(result.text)], onDevice: result.onDevice, localOnly: local ? true : nil,
          planRegistration: plan && !result.onDevice ? registration : nil,
          definitionOffset: context.selectionRange.location)
        thread = found
        settled(found)
      }
      save(record)
    } catch {
      guard !Task.isCancelled else { return }
      problem =
        error is PlainError
        ? error.plain : ReaderError.unanswered.rawValue
    }
  }
}

extension DefinitionContext {
  func onDevice(meanings: [WordMeaning]) async throws -> String {
    let reply = try await Insights.localAnswer(
      instructions: Companion.definitionInstructions,
      input: Companion.definitionPrompt(self, meanings: meanings),
      definition: true)
    let entry = Self.sense(reply.text)
    guard !entry.isEmpty, entry != sentence else { throw LocalModelError.empty }
    return entry
  }
}

struct DefinitionSelection: UIViewRepresentable {
  let text: String
  var tapWord = false
  let select: (String, Int) -> Void

  func makeCoordinator() -> Coordinator { Coordinator(select: select) }

  func makeUIView(context: Context) -> UITextView {
    let view = UITextView()
    view.isEditable = false
    view.isSelectable = true
    view.isScrollEnabled = false
    view.backgroundColor = .clear
    view.textContainerInset = .zero
    view.textContainer.lineFragmentPadding = 0
    let typography = ReadingType.shared.choice
    view.font = UIFontMetrics(forTextStyle: .body).scaledFont(
      for: typography.face.font(20 * typography.scale))
    view.textColor = UIColor(DeskColor.ink)
    view.tintColor = UIColor(DeskColor.pencil)
    view.adjustsFontForContentSizeCategory = true
    view.text = text
    view.delegate = context.coordinator
    if tapWord {
      let tap = UITapGestureRecognizer(
        target: context.coordinator, action: #selector(Coordinator.tapped(_:)))
      tap.cancelsTouchesInView = false
      tap.delegate = context.coordinator
      view.addGestureRecognizer(tap)
    }
    return view
  }

  func updateUIView(_ uiView: UITextView, context: Context) {
    context.coordinator.select = select
    if uiView.text != text { uiView.text = text }
  }

  func sizeThatFits(_ proposal: ProposedViewSize, uiView: UITextView, context: Context) -> CGSize? {
    guard let width = proposal.width else { return nil }
    return uiView.sizeThatFits(CGSize(width: width, height: .greatestFiniteMagnitude))
  }

  @MainActor final class Coordinator: NSObject, UITextViewDelegate, UIGestureRecognizerDelegate {
    var select: (String, Int) -> Void

    @objc func tapped(_ tap: UITapGestureRecognizer) {
      guard let view = tap.view as? UITextView, view.selectedRange.length == 0 else { return }
      let point = tap.location(in: view)
      guard let position = view.characterRange(at: point)?.start,
        let word = view.tokenizer.rangeEnclosingPosition(
          position, with: .word,
          inDirection: UITextDirection(rawValue: UITextStorageDirection.forward.rawValue)),
        view.firstRect(for: word).insetBy(dx: -3, dy: -3).contains(point),
        let term = view.text(in: word), !term.trimmed.isEmpty
      else { return }
      select(term, view.offset(from: view.beginningOfDocument, to: word.start))
    }

    func gestureRecognizer(
      _ gestureRecognizer: UIGestureRecognizer, shouldRequireFailureOf other: UIGestureRecognizer
    ) -> Bool {
      ((other as? UITapGestureRecognizer)?.numberOfTapsRequired ?? 0) > 1
    }

    init(select: @escaping (String, Int) -> Void) { self.select = select }

    func textViewDidChangeSelection(_ textView: UITextView) {
      if textView.selectedRange.length == 0 {
        KeyBoard.shared.scheduleClaimTopmost()
      }
    }

    func textView(
      _ textView: UITextView, editMenuForTextIn range: NSRange,
      suggestedActions: [UIMenuElement]
    ) -> UIMenu? {
      guard let text = textView.text, range.length > 0, let selected = Range(range, in: text) else {
        return nil
      }
      let term = String(text[selected])
      let action = UIAction(
        title: "Define in context", image: UIImage(systemName: "character.book.closed")
      ) {
        [weak self] _ in self?.select(term, range.location)
      }
      return UIMenu(children: [action] + readingActions(suggestedActions))
    }
  }
}
