import Foundation
import LyridEffect
import XCTest

private final class ShareMockProtocol: URLProtocol, @unchecked Sendable {
  struct Reply {
    let status: Int
    let body: Data
  }

  static let lock = NSLock()
  static var requests: [URLRequest] = []
  static var bodies: [Data] = []
  static var handler: ((URLRequest, Data) -> Reply)?

  static func reset(_ handler: @escaping (URLRequest, Data) -> Reply) {
    lock.lock()
    requests = []
    bodies = []
    self.handler = handler
    lock.unlock()
  }

  static func captured() -> ([URLRequest], [Data]) {
    lock.lock()
    defer { lock.unlock() }
    return (requests, bodies)
  }

  override class func canInit(with request: URLRequest) -> Bool { true }
  override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

  override func startLoading() {
    let body = request.httpBody ?? request.httpBodyStream.flatMap { stream -> Data? in
      stream.open()
      defer { stream.close() }
      var data = Data()
      var buffer = [UInt8](repeating: 0, count: 4_096)
      while true {
        let count = stream.read(&buffer, maxLength: buffer.count)
        if count <= 0 { break }
        data.append(buffer, count: count)
      }
      return data
    } ?? Data()
    Self.lock.lock()
    Self.requests.append(request)
    Self.bodies.append(body)
    let handler = Self.handler
    Self.lock.unlock()
    let reply = handler?(request, body)
      ?? Reply(status: 500, body: Data("{}".utf8))
    let response = HTTPURLResponse(
      url: request.url!, statusCode: reply.status, httpVersion: nil,
      headerFields: ["Content-Type": "application/json"])!
    client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
    client?.urlProtocol(self, didLoad: reply.body)
    client?.urlProtocolDidFinishLoading(self)
  }

  override func stopLoading() {}
}

final class EffectShareTests: XCTestCase {
  private let server = "https://reader.example.test"
  private let authBase = "https://reader.example.test/api/auth"
  private let convex = "https://convex.example.test"
  private let convexSite = "https://convex.example.test.site"

  private var snapshot: ShareAccountSnapshot {
    ShareAccountSnapshot(
      serverOrigin: server, authBaseUrl: authBase, convexUrl: convex,
      convexSiteUrl: convexSite, sessionHandle: "server:\(server)",
      authUserId: "user-1", readerId: "reader-1", sessionId: "session-1")
  }

  private func token(snapshot: ShareAccountSnapshot, exp: Double = 4_102_444_800) -> String {
    let header = Data("{\"alg\":\"RS256\",\"typ\":\"JWT\"}".utf8).base64EncodedString()
      .replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "/", with: "_")
      .replacingOccurrences(of: "=", with: "")
    let payload = try! JSONSerialization.data(withJSONObject: [
      "aud": "convex", "iss": snapshot.convexSiteUrl, "sub": snapshot.authUserId,
      "sessionId": snapshot.sessionId, "exp": exp,
    ], options: [.sortedKeys])
    let encoded = payload.base64EncodedString()
      .replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "/", with: "_")
      .replacingOccurrences(of: "=", with: "")
    return "\(header).\(encoded).signature"
  }

  private func makeOutbox() -> EffectShareOutbox {
    EffectShareOutbox(
      servicePrefix: "xyz.planetaryescape.lyrid.effectui.share.test-\(UUID().uuidString)")
  }

  private func clean(_ outbox: EffectShareOutbox) {
    for item in outbox.items() { outbox.remove(item.id) }
  }

  private func makeDirectory() throws -> URL {
    let url = FileManager.default.temporaryDirectory
      .appendingPathComponent("EffectShareTests-\(UUID().uuidString)", isDirectory: true)
    try FileManager.default.createDirectory(at: url, withIntermediateDirectories: true)
    return url
  }

  private func makeClient(handler: @escaping (URLRequest, Data) -> ShareMockProtocol.Reply) -> EffectShareClient {
    ShareMockProtocol.reset(handler)
    let configuration = URLSessionConfiguration.ephemeral
    configuration.protocolClasses = [ShareMockProtocol.self]
    let session = URLSession(configuration: configuration)
    let account = snapshot
    return EffectShareClient(
      session: session,
      now: { Date(timeIntervalSince1970: 1_700_000_000) },
      tokenProvider: { _ in self.token(snapshot: account) })
  }

  func testOutboxKeepsAndReleasesQueuedItems() throws {
    let dir = try makeDirectory()
    defer { try? FileManager.default.removeItem(at: dir) }
    let outbox = makeOutbox()
    defer { clean(outbox) }
    let link = try outbox.enqueueLink(
      url: "https://example.test/story", title: "  Story title  ", accountKey: "acct")
    XCTAssertEqual(link.title, "Story title")
    XCTAssertEqual(outbox.count(), 1)
    let source = dir.appendingPathComponent("source.pdf")
    let pdfBytes = Data("%PDF-1.4 synthetic".utf8)
    try pdfBytes.write(to: source)
    let document = try outbox.enqueueDocument(
      fileURL: source, fileName: "Paper.pdf", format: "pdf", accountKey: "acct")
    XCTAssertEqual(document.fileName, "Paper.pdf")
    let materialized = try XCTUnwrap(outbox.materializeFile(for: document))
    XCTAssertEqual(try Data(contentsOf: materialized), pdfBytes)
    XCTAssertNil(try outbox.materializeFile(for: link))
    XCTAssertEqual(outbox.count(), 2)

    XCTAssertTrue(outbox.claim(link.id))
    XCTAssertFalse(outbox.claim(link.id))
    outbox.release(link.id, problem: "Offline")
    XCTAssertTrue(outbox.claim(link.id))
    outbox.remove(link.id)
    XCTAssertEqual(outbox.count(), 1)

    outbox.remove(document.id)
    XCTAssertEqual(outbox.count(), 0)
  }

  func testSnapshotAndTokenValidation() throws {
    let account = snapshot
    XCTAssertNoThrow(try account.validate())
    let good = token(snapshot: account)
    XCTAssertNoThrow(try EffectShareClient.validateToken(
      good, snapshot: account, now: Date(timeIntervalSince1970: 1_700_000_000)))
    XCTAssertThrowsError(try EffectShareClient.validateToken(
      token(snapshot: account, exp: 1_600_000_000), snapshot: account,
      now: Date(timeIntervalSince1970: 1_700_000_000)))
    let wrong = ShareAccountSnapshot(
      serverOrigin: server, authBaseUrl: authBase, convexUrl: convex,
      convexSiteUrl: convexSite, sessionHandle: "server:\(server)",
      authUserId: "user-1", readerId: "reader-1", sessionId: "other-session")
    XCTAssertThrowsError(try EffectShareClient.validateToken(
      good, snapshot: wrong, now: Date(timeIntervalSince1970: 1_700_000_000)))
    let insecure = ShareAccountSnapshot(
      serverOrigin: "http://reader.example.test", authBaseUrl: "http://reader.example.test/api/auth",
      convexUrl: convex, convexSiteUrl: convexSite, sessionHandle: "server:http://reader.example.test",
      authUserId: "user-1", readerId: "reader-1", sessionId: "session-1")
    XCTAssertThrowsError(try insecure.validate())
  }

  func testLinkSavesThroughConvexActionAndMutation() async throws {
    let outbox = makeOutbox()
    defer { clean(outbox) }
    let client = makeClient { request, body in
      let json = try! JSONSerialization.jsonObject(with: body) as! [String: Any]
      let path = json["path"] as! String
      if path == "actions/addArticleByUrl:add" {
        return .init(status: 200, body: Data("{\"status\":\"success\",\"value\":{\"articleId\":\"art-1\"}}".utf8))
      }
      if path == "savedArticles:save" {
        return .init(status: 200, body: Data("{\"status\":\"success\",\"value\":null}".utf8))
      }
      return .init(status: 500, body: Data("{}".utf8))
    }
    let item = try outbox.enqueueLink(
      url: "https://example.test/story", title: "Story", accountKey: snapshot.accountKey)
    let delivery = EffectShareDelivery(outbox: outbox, client: client)
    let report = await delivery.attempt(item, snapshot: snapshot)
    XCTAssertEqual(report.outcome, .saved)
    XCTAssertEqual(report.articleId, "art-1")
    XCTAssertEqual(outbox.count(), 0)
    let (requests, bodies) = ShareMockProtocol.captured()
    XCTAssertEqual(requests.count, 2)
    XCTAssertEqual(requests[0].url?.absoluteString, convex + "/api/action")
    XCTAssertEqual(requests[0].value(forHTTPHeaderField: "Authorization"), "Bearer \(token(snapshot: snapshot))")
    let first = try! JSONSerialization.jsonObject(with: bodies[0]) as! [String: Any]
    XCTAssertEqual(first["format"] as? String, "convex_encoded_json")
    XCTAssertEqual((first["args"] as? [[String: Any]])?.first?["url"] as? String, "https://example.test/story")
    let second = try! JSONSerialization.jsonObject(with: bodies[1]) as! [String: Any]
    XCTAssertEqual(second["path"] as? String, "savedArticles:save")
  }

  func testLinkNeedsTextSavesPageTextWhenProvided() async throws {
    let outbox = makeOutbox()
    defer { clean(outbox) }
    let client = makeClient { request, body in
      let json = try! JSONSerialization.jsonObject(with: body) as! [String: Any]
      let path = json["path"] as! String
      if path == "actions/addArticleByUrl:add" {
        return .init(status: 200, body: Data("{\"status\":\"success\",\"value\":{\"articleId\":\"art-2\",\"needsText\":true}}".utf8))
      }
      if path == "articleExtraction:saveText" || path == "savedArticles:save" {
        return .init(status: 200, body: Data("{\"status\":\"success\",\"value\":null}".utf8))
      }
      return .init(status: 500, body: Data("{}".utf8))
    }
    let item = try outbox.enqueueLink(
      url: "https://example.test/story", title: "Story", text: "The page body text.",
      accountKey: snapshot.accountKey)
    let delivery = EffectShareDelivery(outbox: outbox, client: client)
    let report = await delivery.attempt(item, snapshot: snapshot)
    XCTAssertEqual(report.outcome, .saved)
    XCTAssertEqual(report.articleId, "art-2")
    XCTAssertEqual(outbox.count(), 0)
    let (_, bodies) = ShareMockProtocol.captured()
    let paths = bodies.compactMap { body -> String? in
      let json = try? JSONSerialization.jsonObject(with: body) as? [String: Any]
      return json?["path"] as? String
    }
    XCTAssertEqual(
      paths,
      ["actions/addArticleByUrl:add", "articleExtraction:saveText", "savedArticles:save"])
    let saved = try JSONSerialization.jsonObject(with: bodies[1]) as! [String: Any]
    XCTAssertEqual((saved["args"] as? [[String: Any]])?.first?["text"] as? String, "The page body text.")
  }

  func testLinkNeedsTextFetchesPageAndSavesText() async throws {
    let outbox = makeOutbox()
    defer { clean(outbox) }
    let client = makeClient { request, body in
      if request.httpMethod == "GET" {
        let html = "<html><head><title>Fetched Story</title></head><body><article><h1>Fetched Story</h1><p>First paragraph of the fetched article.</p><p>Second paragraph.</p></article></body></html>"
        return .init(status: 200, body: Data(html.utf8))
      }
      let json = try! JSONSerialization.jsonObject(with: body) as! [String: Any]
      let path = json["path"] as! String
      if path == "actions/addArticleByUrl:add" {
        return .init(status: 200, body: Data("{\"status\":\"success\",\"value\":{\"articleId\":\"art-3\",\"needsText\":true}}".utf8))
      }
      if path == "articleExtraction:saveText" || path == "savedArticles:save" {
        return .init(status: 200, body: Data("{\"status\":\"success\",\"value\":null}".utf8))
      }
      return .init(status: 500, body: Data("{}".utf8))
    }
    let item = try outbox.enqueueLink(
      url: "https://share.google/abc", title: "share.google",
      accountKey: snapshot.accountKey)
    let delivery = EffectShareDelivery(outbox: outbox, client: client)
    let report = await delivery.attempt(item, snapshot: snapshot)
    XCTAssertEqual(report.outcome, .saved)
    XCTAssertEqual(report.articleId, "art-3")
    let (requests, bodies) = ShareMockProtocol.captured()
    XCTAssertEqual(requests.first?.httpMethod, "POST")
    XCTAssertEqual(requests[1].httpMethod, "GET")
    let saved = try JSONSerialization.jsonObject(with: bodies[2]) as! [String: Any]
    let args = (saved["args"] as? [[String: Any]])?.first
    XCTAssertEqual(args?["title"] as? String, "Fetched Story")
    XCTAssertTrue((args?["text"] as? String)?.contains("First paragraph of the fetched article.") == true)
  }

  func testDocumentUploadsThroughImportPipeline() async throws {
    let dir = try makeDirectory()
    defer { try? FileManager.default.removeItem(at: dir) }
    let outbox = makeOutbox()
    defer { clean(outbox) }
    let pdfBytes = Data("%PDF-1.4 synthetic document".utf8)
    let source = dir.appendingPathComponent("Paper.pdf")
    try pdfBytes.write(to: source)
    let client = makeClient { request, body in
      if request.url?.host == "upload.example.test" {
        XCTAssertEqual(request.value(forHTTPHeaderField: "Content-Type"), "application/pdf")
        let received = ShareMockProtocol.captured().1.last
        XCTAssertEqual(received, pdfBytes)
        return .init(status: 200, body: Data("{\"storageId\":\"storage-1\"}".utf8))
      }
      let json = try! JSONSerialization.jsonObject(with: body) as! [String: Any]
      let path = json["path"] as! String
      if path == "documentImports:generateUploadUrl" {
        return .init(status: 200, body: Data("{\"status\":\"success\",\"value\":\"https://upload.example.test/upload/1\"}".utf8))
      }
      if path == "documentImports:start" {
        return .init(status: 200, body: Data("{\"status\":\"success\",\"value\":{\"ok\":true,\"importId\":\"import-1\"}}".utf8))
      }
      return .init(status: 500, body: Data("{}".utf8))
    }
    let item = try outbox.enqueueDocument(
      fileURL: source, fileName: "Paper.pdf", format: "pdf", accountKey: snapshot.accountKey)
    let delivery = EffectShareDelivery(outbox: outbox, client: client)
    let report = await delivery.attempt(item, snapshot: snapshot)
    XCTAssertEqual(report.outcome, .importing)
    XCTAssertEqual(report.importId, "import-1")
    XCTAssertEqual(outbox.count(), 0)
    let (requests, _) = ShareMockProtocol.captured()
    XCTAssertEqual(requests.count, 3)
    XCTAssertEqual(requests[2].url?.absoluteString, convex + "/api/mutation")
    let start = try! JSONSerialization.jsonObject(with: ShareMockProtocol.captured().1[2]) as! [String: Any]
    let args = (start["args"] as? [[String: Any]])?.first
    XCTAssertEqual(args?["storageId"] as? String, "storage-1")
    XCTAssertEqual(args?["format"] as? String, "pdf")
  }

  func testModuleRegistration() {
    XCTAssertEqual(LyridShareInbox.moduleName(), "LyridShareInbox")
    let module = LyridShareInbox()
    XCTAssertTrue(module.responds(to: NSSelectorFromString("setAccount:resolve:reject:")))
    XCTAssertTrue(module.responds(to: NSSelectorFromString("clearAccount:authUserId:readerId:resolve:reject:")))
    XCTAssertTrue(module.responds(to: NSSelectorFromString("drain:reject:")))
  }
}
