import SwiftUI
import UIKit
import UniformTypeIdentifiers

@MainActor
final class ShareController: UIViewController {
  private let save = ShareSave()
  private let outbox = EffectShareOutbox.shared
  private let delivery = EffectShareDelivery()
  private var work: Task<Void, Never>?

  override func viewDidLoad() {
    super.viewDidLoad()
    view.backgroundColor = UIColor(red: 0xfa / 255, green: 0xf8 / 255, blue: 0xf5 / 255, alpha: 1)
    save.close = { [weak self] in self?.finish() }
    save.open = { [weak self] in self?.openApp() }
    let card = UIHostingController(rootView: ShareCard(save: save))
    card.view.backgroundColor = .clear
    addChild(card)
    card.view.frame = view.bounds
    card.view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
    view.addSubview(card.view)
    card.didMove(toParent: self)
    work = Task { await keep() }
  }

  private func finish() {
    work?.cancel()
    extensionContext?.completeRequest(returningItems: nil)
  }

  private func openApp() {
    let url = save.openURL ?? URL(string: "lyrid-effect://")
    guard let url else { finish(); return }
    var responder: UIResponder? = self
    while let current = responder {
      if let app = current as? UIApplication {
        app.open(url, options: [:]) { [weak self] _ in self?.finish() }
        return
      }
      responder = current.next
    }
    extensionContext?.open(url) { [weak self] _ in self?.finish() }
  }

  private func keep() async {
    let items = extensionContext?.inputItems as? [NSExtensionItem] ?? []
    let providers = items.flatMap { $0.attachments ?? [] }
    var snapshot = EffectShareAccount.current()
    if snapshot == nil {
      snapshot = await EffectShareRecovery.resolve()
    }
    guard let snapshot else {
      save.stage = .failed("Open Lyrid Effect and sign in to share this.")
      save.openURL = URL(string: "lyrid-effect://")
      return
    }
    do {
      if let pdf = providers.first(where: {
        $0.hasItemConformingToTypeIdentifier(UTType.pdf.identifier)
      }) {
        try await keepDocument(pdf, format: "pdf", type: UTType.pdf.identifier, snapshot: snapshot)
      } else if let epub = providers.first(where: {
        $0.hasItemConformingToTypeIdentifier("org.idpf.epub-container")
      }) {
        try await keepDocument(
          epub, format: "epub", type: "org.idpf.epub-container", snapshot: snapshot)
      } else {
        try await keepLink(providers, items: items, snapshot: snapshot)
      }
    } catch {
      save.stage = .failed(Self.plain(error))
    }
  }

  private func keepDocument(
    _ provider: NSItemProvider, format: String, type: String, snapshot: ShareAccountSnapshot
  ) async throws {
    let suggested = provider.suggestedName
      ?? (format == "epub" ? "Untitled.epub" : "Untitled.pdf")
    save.title = suggested
    save.source = format == "epub" ? "EPUB" : "PDF"
    save.stage = .working
    let item: ShareOutboxItem = try await withCheckedThrowingContinuation { continuation in
      provider.loadFileRepresentation(forTypeIdentifier: type) { url, error in
        if let error {
          continuation.resume(throwing: error)
          return
        }
        guard let url else {
          continuation.resume(throwing: EffectShareError.unreadable)
          return
        }
        do {
          let item = try self.outbox.enqueueDocument(
            fileURL: url, fileName: suggested, format: format,
            accountKey: snapshot.accountKey)
          continuation.resume(returning: item)
        } catch {
          continuation.resume(throwing: error)
        }
      }
    }
    save.title = item.title ?? suggested
    await deliver(item, snapshot: snapshot)
  }

  private func keepLink(
    _ providers: [NSItemProvider], items: [NSExtensionItem], snapshot: ShareAccountSnapshot
  ) async throws {
    let hint = items.lazy.compactMap {
      $0.attributedTitle ?? $0.attributedContentText
    }.first?.string
    var url: URL?
    var title: String?
    var pageHTML: String?
    var pageText: String?
    for provider in providers where provider.hasItemConformingToTypeIdentifier(
      UTType.propertyList.identifier)
    {
      guard let loaded = try? await load(provider, type: UTType.propertyList.identifier),
        let dict = loaded as? [String: Any],
        let page = dict[NSExtensionJavaScriptPreprocessingResultsKey] as? [String: Any],
        let raw = page["url"] as? String,
        let found = EffectShareValidation.articleURL(raw)
      else { continue }
      url = found
      title = page["title"] as? String
      pageHTML = page["html"] as? String
      pageText = page["text"] as? String
      break
    }
    if url == nil {
      for type in [UTType.url.identifier, UTType.plainText.identifier] {
        for provider in providers where provider.hasItemConformingToTypeIdentifier(type) {
          guard let loaded = try? await load(provider, type: type) else { continue }
          if let found = loaded as? URL, let article = EffectShareValidation.articleURL(found.absoluteString) {
            url = article
            break
          }
          if let text = loaded as? String,
            let article = Self.firstArticleURL(in: text)
          {
            url = article
            break
          }
        }
        if url != nil { break }
      }
    }
    guard let url else { throw EffectShareError.invalidLink }
    let host = (url.host() ?? "").replacing(/^www\./, with: "")
    let cleanTitle = Self.cleanTitle(title ?? hint, for: url)
    save.title = cleanTitle
    save.source = host
    save.stage = .working
    let item = try outbox.enqueueLink(
      url: url.absoluteString, title: cleanTitle, html: pageHTML, text: pageText,
      accountKey: snapshot.accountKey)
    await deliver(item, snapshot: snapshot)
  }

  private func deliver(_ item: ShareOutboxItem, snapshot: ShareAccountSnapshot) async {
    let report = await delivery.attempt(item, snapshot: snapshot)
    switch report.outcome {
    case .saved:
      save.stage = .saved("Saved to your library.")
      save.openURL = report.articleId.flatMap {
        URL(string: "lyrid-effect://article/\($0)")
      } ?? URL(string: "lyrid-effect://")
    case .importing:
      save.stage = .saved("Saved. Preparing it for reading.")
      save.openURL = URL(string: "lyrid-effect://")
    case .queued:
      save.stage = .queued(
        report.message ?? "Queued. It will sync when Lyrid Effect is online.")
      save.openURL = URL(string: "lyrid-effect://")
    case .rejected:
      save.stage = .failed(report.message ?? "Lyrid could not save this. Try again.")
      save.openURL = URL(string: "lyrid-effect://")
    }
  }

  private func load(_ provider: NSItemProvider, type: String) async throws -> Any? {
    try await withCheckedThrowingContinuation { continuation in
      provider.loadItem(forTypeIdentifier: type, options: nil) { item, error in
        if let error {
          continuation.resume(throwing: error)
        } else {
          continuation.resume(returning: item)
        }
      }
    }
  }

  private static func firstArticleURL(in text: String) -> URL? {
    guard let detector = try? NSDataDetector(
      types: NSTextCheckingResult.CheckingType.link.rawValue)
    else { return nil }
    let range = NSRange(text.startIndex..., in: text)
    return detector.matches(in: text, range: range).compactMap(\.url)
      .compactMap { EffectShareValidation.articleURL($0.absoluteString) }.first
  }

  private static func cleanTitle(_ given: String?, for link: URL) -> String {
    let trimmed = given?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
    if !trimmed.isEmpty, URL(string: trimmed)?.scheme == nil {
      return String(trimmed.prefix(200))
    }
    let words = link.deletingPathExtension().lastPathComponent
      .split(whereSeparator: { "-_".contains($0) }).joined(separator: " ")
    guard words.contains(" ") else { return link.host() ?? "Your link" }
    return words.prefix(1).uppercased() + words.dropFirst()
  }

  private static func plain(_ error: Error) -> String {
    (error as? EffectShareError)?.errorDescription
      ?? "Couldn’t save this. Close this card and share it again."
  }
}
