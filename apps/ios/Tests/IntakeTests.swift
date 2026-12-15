import UIKit
import UniformTypeIdentifiers
import XCTest

@testable import Marginalia

@MainActor final class IntakeTests: XCTestCase {
  private var directory = URL.temporaryDirectory
  private var calls = [(path: String, args: [String: Any])]()

  override func setUp() async throws {
    directory = URL.temporaryDirectory.appending(path: UUID().uuidString)
    try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
  }

  override func tearDown() async throws {
    try? FileManager.default.removeItem(at: directory)
  }

  private func reader(
    _ owner: String?, remembered: String? = nil, _ library: Library,
    failing: Error? = nil
  ) -> AccountReader {
    let reader = AccountReader(preferences: UserDefaults(suiteName: UUID().uuidString)!)
    reader.owner = owner
    reader.offlineOwner = remembered ?? owner
    reader.library = library
    library.activate(owner)
    reader.transport = { [weak self] _, path, args in
      self?.calls.append((path, args))
      if let failing { throw failing }
      switch path {
      case "actions/addText:add", "actions/addArticleByUrl:add":
        return Data(#"{"articleId":"a1"}"#.utf8)
      case "savedArticles:save": return Data("null".utf8)
      case "readerBootstrap:get":
        return Data(
          #"{"article":{"_id":"a1","url":"","title":"Tea","content":"Green tea."},"isBook":false,"images":[],"notes":[],"highlights":[],"isRead":false,"isSaved":true,"isLoved":false,"position":null}"#
            .utf8)
      default: throw ReaderError.service
      }
    }
    return reader
  }

  private func paste() -> ArticleDraft {
    let draft = ArticleDraft()
    draft.pasting = true
    draft.title = "Tea"
    draft.text = "Green tea.\n\nBlack tea."
    return draft
  }

  func testPastedTextGoesToTheAccountWhenSignedIn() async throws {
    let library = Library(directory: directory)
    let account = reader("me", library)
    let draft = paste()
    let saved = await draft.save(to: account, library)
    XCTAssertTrue(saved)
    XCTAssertTrue(draft.saved)
    XCTAssertEqual(
      calls.prefix(2).map(\.path), ["actions/addText:add", "savedArticles:save"])
    XCTAssertEqual(calls.first?.args["title"] as? String, "Tea")
    XCTAssertEqual(calls.first?.args["text"] as? String, "Green tea.\nBlack tea.")
    XCTAssertFalse(library.stories.contains { $0.accountID == nil })
  }

  func testALinkGoesToTheAccountWhenSignedIn() async throws {
    let library = Library(directory: directory)
    let account = reader("me", library)
    let draft = ArticleDraft()
    draft.link = "https://example.com/tea"
    let saved = await draft.save(to: account, library)
    XCTAssertTrue(saved)
    XCTAssertEqual(
      calls.prefix(2).map(\.path), ["actions/addArticleByUrl:add", "savedArticles:save"])
    XCTAssertEqual(calls.first?.args["url"] as? String, "https://example.com/tea")
  }

  func testPastedTextStaysOnTheDeviceWhenAskedOrSignedOut() async throws {
    for (owner, deviceOnly) in [("me", true), (nil, false)] as [(String?, Bool)] {
      let library = Library(directory: directory.appending(path: UUID().uuidString))
      let account = reader(owner, library)
      let draft = paste()
      draft.deviceOnly = deviceOnly
      let saved = await draft.save(to: account, library)
      XCTAssertTrue(saved)
      XCTAssertTrue(calls.isEmpty)
      XCTAssertEqual(library.stories.map(\.paragraphs), [["Green tea.", "Black tea."]])
      XCTAssertNil(library.stories.first?.accountID)
    }
  }

  func testAFailedAccountSaveKeepsTheWordsAndSaysWhatToDo() async throws {
    for (failure, words) in [
      (ReaderError.service as Error, "This device only"),
      (Refusal(reason: "This text is too long to keep in your account."), "too long"),
    ] {
      let library = Library(directory: directory.appending(path: UUID().uuidString))
      let account = reader("me", library, failing: failure)
      let draft = paste()
      let saved = await draft.save(to: account, library)
      XCTAssertFalse(saved)
      XCTAssertFalse(draft.saving)
      XCTAssertEqual(draft.text, "Green tea.\n\nBlack tea.")
      XCTAssertTrue(draft.problem?.contains(words) == true, draft.problem ?? "")
      XCTAssertTrue(library.stories.isEmpty)
      draft.deviceOnly = true
      let kept = await draft.save(to: account, library)
      XCTAssertTrue(kept)
      XCTAssertNil(draft.problem)
      XCTAssertEqual(library.stories.count, 1)
    }
  }

  func testAnAccountThatIsOfflineNeverSavesToTheDeviceUnasked() async throws {
    let library = Library(directory: directory)
    let account = reader(nil, remembered: "me", library)
    let draft = paste()
    let saved = await draft.save(to: account, library, within: .milliseconds(200))
    XCTAssertFalse(saved)
    XCTAssertTrue(draft.problem?.contains("This device only") == true)
    XCTAssertTrue(library.stories.isEmpty)
    XCTAssertTrue(calls.isEmpty)
  }

  func testAnEndedSessionAsksForSignInAtOnce() async throws {
    let library = Library(directory: directory)
    let account = reader("me", library)
    account.connected(nil)
    let draft = paste()
    XCTAssertTrue(draft.needsSignIn(account))
    let saved = await draft.save(to: account, library, within: .seconds(30))
    XCTAssertFalse(saved)
    XCTAssertEqual(draft.problem.flatMap(WayOn.init), .signIn)
    XCTAssertEqual(account.offlineOwner, "me")
    XCTAssertTrue(library.stories.isEmpty)
    XCTAssertTrue(calls.isEmpty)
    draft.deviceOnly = true
    XCTAssertFalse(draft.needsSignIn(account))
    XCTAssertNil(draft.problem)
    let local = await draft.save(to: account, library)
    XCTAssertTrue(local)
    XCTAssertEqual(library.stories.map(\.title), ["Tea"])
    XCTAssertTrue(calls.isEmpty)
  }

  func testStoppingWhileConnectingNeverSendsTheDraft() async throws {
    let library = Library(directory: directory)
    let account = reader(nil, remembered: "me", library)
    let draft = paste()
    Task {
      draft.stop()
      account.owner = "me"
    }
    let saved = await draft.save(to: account, library)
    XCTAssertFalse(saved)
    XCTAssertFalse(draft.saved)
    XCTAssertFalse(draft.saving)
    XCTAssertTrue(calls.isEmpty)
    XCTAssertEqual(draft.text, "Green tea.\n\nBlack tea.")
  }

  func testAReconnectionToADifferentAccountKeepsTheDraftPrivate() async throws {
    let library = Library(directory: directory)
    let account = reader(nil, remembered: "me", library)
    let draft = paste()
    Task { account.owner = "someone else" }
    let saved = await draft.save(to: account, library)
    XCTAssertFalse(saved)
    XCTAssertTrue(draft.problem?.contains("account changed") == true)
    XCTAssertTrue(calls.isEmpty)
    XCTAssertTrue(library.stories.isEmpty)
    XCTAssertEqual(draft.text, "Green tea.\n\nBlack tea.")
  }

  func testPastedTextTakesThePlaceOfAWaitingLink() async throws {
    let library = Library(directory: directory)
    let account = reader(nil, library)
    let link = try XCTUnwrap(URL(string: "https://example.com/\(UUID().uuidString).pdf"))
    library.pending = [link]
    library.failures[link] = ReaderError.format.rawValue
    let draft = ArticleDraft(replacing: link)
    XCTAssertTrue(draft.pasting)
    XCTAssertFalse(draft.started)
    draft.text = "Green tea."
    XCTAssertTrue(draft.started)
    let saved = await draft.save(to: account, library)
    XCTAssertTrue(saved)
    XCTAssertEqual(library.stories.first?.url, link)
    XCTAssertTrue(library.pending.isEmpty)
    XCTAssertNil(library.failures[link])
  }

  func testStoppingASaveKeepsTheWords() async throws {
    let library = Library(directory: directory)
    let account = reader("me", library)
    let draft = paste()
    account.transport = { _, _, _ in
      await draft.stop()
      return Data(#"{"articleId":"a1"}"#.utf8)
    }
    let saved = await draft.save(to: account, library)
    XCTAssertFalse(saved)
    XCTAssertFalse(draft.saving)
    XCTAssertEqual(draft.text, "Green tea.\n\nBlack tea.")
    XCTAssertNotNil(draft.problem)
    XCTAssertFalse(draft.saved)
  }

  func testNotesWrittenWhileAPDFUploadsStayOnTheDevice() async throws {
    let library = Library(directory: directory)
    let account = reader("me", library)
    let local = Story(title: "Tea", paragraphs: ["Green tea."])
    try library.add(local)
    let replies = try XCTUnwrap(account.transport)
    account.transport = { kind, path, args in
      if path == "actions/addText:add" {
        await MainActor.run { library.stories[0].notes[0] = "Try it cold" }
      }
      return try await replies(kind, path, args)
    }
    _ = try await account.adopt(SharedPDF(id: local.id, fresh: true))
    XCTAssertEqual(library.stories.first { $0.id == local.id }?.notes[0], "Try it cold")
  }

  func testDroppedFilesKeepTheirNameAndBytes() async throws {
    for (name, type) in [("Tea.pdf", UTType.pdf), ("Tea.epub", .epub)] {
      let file = directory.appending(path: name)
      try Data(name.utf8).write(to: file)
      let provider = try XCTUnwrap(NSItemProvider(contentsOf: file))
      provider.suggestedName = "Tea"
      XCTAssertTrue(provider.hasItemConformingToTypeIdentifier(type.identifier))
      let dropped = try await withCheckedThrowingContinuation { done in
        DroppedDocument.take(provider) { done.resume(with: $0) }
      }
      try FileManager.default.removeItem(at: file)
      XCTAssertEqual(dropped.lastPathComponent, name)
      XCTAssertEqual(try Data(contentsOf: dropped), Data(name.utf8))
      XCTAssertEqual(BookUpload.isBook(dropped), type == .epub)
    }
  }

  func testASharedPDFCanMoveToTheAccount() async throws {
    let library = Library(directory: directory)
    let account = reader("me", library)
    let local = Story(title: "Tea", paragraphs: ["Green tea."], author: "A. Reader")
    try library.add(local)
    let story = try await account.adopt(SharedPDF(id: local.id, fresh: true))
    XCTAssertEqual(calls.first?.path, "actions/addText:add")
    XCTAssertEqual(calls.first?.args["author"] as? String, "A. Reader")
    XCTAssertEqual(story.accountID, "me")
    XCTAssertEqual(library.stories.map(\.id), [story.id])
  }

  func testASharedPDFStaysOnTheDeviceWhenTheAccountFailsOrItWasAlreadyThere() async throws {
    let library = Library(directory: directory)
    let local = Story(title: "Tea", paragraphs: ["Green tea."])
    let failing = reader("me", library, failing: ReaderError.service)
    try library.add(local)
    do {
      _ = try await failing.adopt(SharedPDF(id: local.id, fresh: true))
      XCTFail("Expected a failure")
    } catch {}
    XCTAssertEqual(library.stories.map(\.id), [local.id])
    _ = try await reader("me", library).adopt(SharedPDF(id: local.id, fresh: false))
    XCTAssertEqual(library.stories.count, 2)
    XCTAssertTrue(library.stories.contains { $0.id == local.id })
  }

  func testAnUploadWaitsForTheAccountInsteadOfAskingToSignIn() async throws {
    let library = Library(directory: directory)
    let account = reader(nil, remembered: "me", library)
    Task {
      try await Task.sleep(for: .milliseconds(150))
      account.owner = "me"
    }
    try await account.ready(within: .seconds(5))
    XCTAssertEqual(account.owner, "me")
    do {
      try await reader(nil, library).ready()
      XCTFail("Expected a failure")
    } catch { XCTAssertEqual(error as? ReaderError, .login) }
  }
}
