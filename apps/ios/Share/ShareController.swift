import SwiftUI
import UIKit
import UniformTypeIdentifiers

final class ShareController: UIViewController {
  private let save = ShareSave()
  private var work: Task<Void, Never>?

  override func viewDidLoad() {
    super.viewDidLoad()
    DeskLook.shared.follow()
    view.backgroundColor = UIColor(DeskColor.page)
    save.close = { [weak self] in self?.finish() }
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

  private func keep() async {
    let items = extensionContext?.inputItems as? [NSExtensionItem] ?? []
    let providers = items.flatMap { $0.attachments ?? [] }
    do {
      if let pdf = providers.first(where: {
        $0.hasItemConformingToTypeIdentifier(UTType.pdf.identifier)
      }) {
        try await keepPDF(pdf)
      } else {
        let hint = items.lazy.compactMap { $0.attributedTitle ?? $0.attributedContentText }
          .first?.string
        try await keepLink(providers, hint: hint)
      }
    } catch { if !Task.isCancelled { save.stage = .failed(Self.plain(error)) } }
  }

  private func keepPDF(_ provider: NSItemProvider) async throws {
    save.title = provider.suggestedName ?? "PDF"
    let name = provider.suggestedName
    let kept: PDFInbox.Delivery = try await withCheckedThrowingContinuation { done in
      provider.loadFileRepresentation(forTypeIdentifier: UTType.pdf.identifier) { url, error in
        done.resume(
          with: Result {
            if let error { throw error }
            guard let url else { throw PDFReadError.damaged }
            return try PDFInbox().save(try PDFText.read(url, name: name))
          })
      }
    }
    save.undo = { [weak self] in self?.save.forget { try PDFInbox().remove(kept) } }
    save.read = { [weak self] in self?.open(.desk) }
    save.stage = .saved("Ready to read offline")
  }

  private func keepLink(_ providers: [NSItemProvider], hint: String?) async throws {
    let page = try? await capture(providers)
    var link = page?.url
    if link == nil { link = try await address(providers) }
    guard let link else { throw ShareProblem.noLink }
    save.source = (link.host() ?? "").replacing(/^www\./, with: "")
    save.title = Self.title(page?.title ?? hint, for: link)
    try Inbox.save(link)
    var ready = false
    if let html = page?.html {
      let copy = SharedPage(url: link, html: html)
      ready = await Task.detached { (try? SharedPage.inbox.save(copy)) != nil }.value
    }
    save.undo = { [weak self] in self?.forget(link) }
    save.read = { [weak self] in self?.open(.saved(link)) }
    save.stage = .saved(ready ? "Ready to read offline" : "Downloads when you open Marginalia")
  }

  private func forget(_ link: URL) {
    save.forget {
      try SharedPage.discard(link)
      try Inbox.remove(link)
    }
  }

  private func capture(_ providers: [NSItemProvider]) async throws
    -> (url: URL, title: String?, html: String?)?
  {
    let type = UTType.propertyList.identifier
    for provider in providers where provider.hasItemConformingToTypeIdentifier(type) {
      let item = try await provider.loadItem(forTypeIdentifier: type, options: nil)
      guard let found = item as? [String: Any],
        let page = found[NSExtensionJavaScriptPreprocessingResultsKey] as? [String: Any],
        let url = (page["url"] as? String).flatMap(URL.init), url.isArticle
      else { continue }
      let html = (page["html"] as? String).flatMap { $0.utf8.count <= 8_000_000 ? $0 : nil }
      return (url, page["title"] as? String, html)
    }
    return nil
  }

  private func address(_ providers: [NSItemProvider]) async throws -> URL? {
    for type in [UTType.url, .plainText] {
      for provider in providers where provider.hasItemConformingToTypeIdentifier(type.identifier) {
        let item = try await provider.loadItem(forTypeIdentifier: type.identifier, options: nil)
        if let link = item as? URL, link.isArticle { return link }
        guard let text = item as? String else { continue }
        let detector = try NSDataDetector(types: NSTextCheckingResult.CheckingType.link.rawValue)
        let found = detector.matches(in: text, range: NSRange(text.startIndex..., in: text))
        if let url = found.compactMap(\.url).first(where: \.isArticle) { return url }
      }
    }
    return nil
  }

  private static func plain(_ error: Error) -> String {
    (error as? PDFReadError)?.rawValue ?? (error as? ShareProblem)?.errorDescription
      ?? "Couldn’t save this. Close this card and share it again."
  }

  static func title(_ given: String?, for link: URL) -> String {
    let given = given?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
    if !given.isEmpty, URL(string: given)?.scheme == nil { return String(given.prefix(200)) }
    let words = link.deletingPathExtension().lastPathComponent
      .split(whereSeparator: { "-_".contains($0) }).joined(separator: " ")
    guard words.contains(" ") else { return link.host() ?? "Your link" }
    return words.prefix(1).uppercased() + words.dropFirst()
  }

  private func open(_ errand: DeskErrand) {
    var responder: UIResponder? = self
    while let current = responder {
      if let app = current as? UIApplication {
        app.open(errand.url, options: [:]) { [weak self] _ in self?.finish() }
        return
      }
      responder = current.next
    }
    finish()
  }
}

enum ShareProblem: LocalizedError {
  case noLink
  var errorDescription: String? { "There’s no article link here. Share a web page or a PDF." }
}
