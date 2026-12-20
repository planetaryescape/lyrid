import CryptoKit
import Network
import Security
import XCTest

@testable import Marginalia

private final class PlanStreamStub: URLProtocol {
  override class func canInit(with request: URLRequest) -> Bool { true }
  override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
  override func startLoading() {
    let response = HTTPURLResponse(
      url: request.url!, statusCode: 200, httpVersion: nil,
      headerFields: ["Content-Type": "text/event-stream"])!
    client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
    let frames = [
      #"event: response.output_text.delta"#,
      #"data: {"type":"response.output_text.delta","delta":"The "}"#, "",
      #"data: {"type":"response.output_text.delta","delta":"first crossing."}"#, "",
      #"data: {"type":"response.completed"}"#, "", "",
    ].joined(separator: "\r\n")
    client?.urlProtocol(self, didLoad: Data(frames.utf8))
    client?.urlProtocolDidFinishLoading(self)
  }
  override func stopLoading() {}
}

private final class PlanListingStub: URLProtocol {
  override class func canInit(with request: URLRequest) -> Bool { true }
  override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
  override func startLoading() {
    var status = 200
    let body: String
    switch request.url?.lastPathComponent {
    case "models" where request.value(forHTTPHeaderField: "Authorization") == "Bearer new":
      body = #"{"models":[{"slug":"gpt-6.3-astra","display_name":"Astra","visibility":"list"}]}"#
    case "models":
      status = 401
      body = #"{"error":{"code":"invalid_token"}}"#
    case "jwks.json":
      body = #"{"keys":[]}"#
    case "token":
      body =
        #"{"access_token":"new","refresh_token":"rotated","token_type":"bearer","expires_in":1800}"#
    default:
      status = 404
      body = "{}"
    }
    let response = HTTPURLResponse(
      url: request.url!, statusCode: status, httpVersion: nil, headerFields: nil)!
    client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
    client?.urlProtocol(self, didLoad: Data(body.utf8))
    client?.urlProtocolDidFinishLoading(self)
  }
  override func stopLoading() {}
}

private final class PlanReplyStub: URLProtocol {
  @MainActor static var reply: ((URLRequest) -> (Int, String))?
  override class func canInit(with request: URLRequest) -> Bool { true }
  override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
  override func startLoading() {
    Task { @MainActor in
      guard let (status, body) = Self.reply?(request), let url = request.url,
        let response = HTTPURLResponse(
          url: url, statusCode: status, httpVersion: nil, headerFields: nil)
      else {
        client?.urlProtocol(self, didFailWithError: URLError(.badServerResponse))
        return
      }
      client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
      client?.urlProtocol(self, didLoad: Data(body.utf8))
      client?.urlProtocolDidFinishLoading(self)
    }
  }
  override func stopLoading() {}
}

@MainActor final class ChatGPTPlanTests: XCTestCase {
  private func withPlan(
    _ work: (PlanSession, PlanVault) async throws -> Void
  ) async throws {
    let config = URLSessionConfiguration.ephemeral
    config.protocolClasses = [PlanReplyStub.self]
    let session = URLSession(configuration: config)
    let reader = UUID().uuidString
    let vault = PlanVault(reader: reader)
    defer {
      PlanReplyStub.reply = nil
      session.invalidateAndCancel()
      try? vault.remove()
    }
    let credentials = PlanProfile.Credentials(
      access: "old", refresh: "prior", identity: "sample", expires: .distantFuture,
      scopes: [PlanAuthorization.grant])
    let profile = PlanProfile(
      id: "existing", subject: "one", email: nil,
      credentials: credentials, status: .ready)
    try vault.write(PlanState(profiles: [profile], selected: profile.id, welcomed: true))
    try await work(PlanSession(client: PlanClient(session: session), reader: reader), vault)
  }

  func testExpiredCodeReusesOnlyTheIssuedRegistrationForOneNewAttempt() async throws {
    try await withPlan { plan, box in
      let callback = try XCTUnwrap(URL(string: "http://127.0.0.1:1455/auth/callback"))
      var requests = [[String: String]]()
      PlanReplyStub.reply = { request in
        if request.url?.lastPathComponent == "jwks.json" { return (200, #"{"keys":[]}"#) }
        return (400, #"{"error":"invalid_grant"}"#)
      }
      do {
        _ = try await plan.connect(redirect: callback, previous: nil, session: plan.generation) {
          url in
          let params = try self.form(url)
          requests.append(params)
          let state = try XCTUnwrap(params["state"])
          let add = requests.count == 1 ? "&client_id=issued" : ""
          return try XCTUnwrap(
            URL(string: "marginalia-chatgpt://callback?code=test&state=" + state + add))
        }
        XCTFail("An expired code cannot sign in.")
      } catch { XCTAssertEqual(error as? PlanFailure, .expiredCode) }
      XCTAssertEqual(requests.map { $0["client_id"] }, [PlanAuthorization.register, "issued"])
      XCTAssertNil(requests.last?["agent_name_hint"])
      for field in ["nonce", "state", "code_challenge"] {
        XCTAssertNotEqual(requests.first?[field], requests.last?[field])
      }
      XCTAssertEqual(try box.read().profiles.map(\.id), ["existing"])
      let retry = try PlanAuthorization(
        host: "test", redirect: callback, previous: nil, issued: "issued")
      let answer = "marginalia-chatgpt://callback?code=again&state=" + retry.state
      XCTAssertThrowsError(try retry.exchange(XCTUnwrap(URL(string: answer + "&client_id=other"))))
    }
  }

  func testChangingReaderDuringRenewalPersistsOnlyTheOriginalReadersNewCredentials() async throws {
    try await withPlan { plan, box in
      let other = UUID().uuidString
      PlanReplyStub.reply = { request in
        switch request.url?.lastPathComponent {
        case "models": return (401, #"{"error":{"code":"invalid_token"}}"#)
        case "jwks.json": return (200, #"{"keys":[]}"#)
        case "token":
          plan.use(other)
          return (
            200,
            #"{"access_token":"updated","refresh_token":"rotated","token_type":"bearer","expires_in":1800}"#
          )
        default: return (404, "{}")
        }
      }
      do {
        try await plan.loadModels()
        XCTFail("The original request must stop on an account change.")
      } catch is CancellationError {}
      XCTAssertEqual(plan.reader, other)
      XCTAssertNil(plan.active)
      XCTAssertTrue(plan.models.isEmpty)
      XCTAssertTrue(try PlanVault(reader: other).read().profiles.isEmpty)
      XCTAssertEqual(try box.read().active?.credentials?.refresh, "rotated")
    }
  }

  func testOnlyARejectedModelCanAdvanceToTheNextListedModel() async throws {
    let fault = #"{"code":"subscription_sharing_unsupported_capability","param":"model"}"#
    let event = "data: {\"type\":\"response.failed\",\"response\":{\"error\":" + fault + "}}\n\n"
    let catalog =
      #"{"models":[{"slug":"gpt-6.3-astra","display_name":"Astra","visibility":"list"},{"slug":"other","display_name":"Other","visibility":"list"}]}"#
    let content = "data: {\"type\":\"response.output_text.delta\",\"delta\":\"The ferry.\"}\n\n"
    for partial in [false, true] {
      try await withPlan { plan, _ in
        var calls = 0
        PlanReplyStub.reply = { request in
          if request.url?.lastPathComponent == "models" { return (200, catalog) }
          calls += 1
          if calls == 1 { return (200, (partial ? content : "") + event) }
          return (200, content + "data: {\"type\":\"response.completed\"}\n\n")
        }
        var received = [String]()
        do {
          let answer = try await plan.answer(instructions: "Explain", input: "Which one?") {
            _, model in
            received.append(model.id)
          }
          XCTAssertFalse(partial)
          XCTAssertEqual(answer, "The ferry.")
        } catch {
          XCTAssertTrue(partial)
          XCTAssertEqual(error as? PlanFailure, .interrupted)
        }
        XCTAssertEqual(calls, partial ? 1 : 2)
        XCTAssertEqual(received, [partial ? "gpt-6.3-astra" : "other"])
        XCTAssertEqual(plan.active?.status, .ready)
      }
    }
    XCTAssertEqual(PlanClient.failure(400, Data(("{\"error\":" + fault + "}").utf8)), .model)
    XCTAssertEqual(
      PlanClient.failure(
        400,
        Data(
          #"{"error":{"code":"subscription_sharing_unsupported_capability","param":"tools"}}"#.utf8)
      ), .configuration)
    XCTAssertEqual(
      PlanClient.failure(
        403, Data(#"{"error":{"code":"subscription_sharing_route_not_supported"}}"#.utf8)),
      .configuration)
  }

  func testListingRenewsASessionOnceIfAccessExpiredEarlierThanExpected() async throws {
    let config = URLSessionConfiguration.ephemeral
    config.protocolClasses = [PlanListingStub.self]
    let session = URLSession(configuration: config)
    defer { session.invalidateAndCancel() }
    let reader = UUID().uuidString
    let vault = PlanVault(reader: reader)
    defer { try? vault.remove() }
    let credentials = PlanProfile.Credentials(
      access: "old", refresh: "old-refresh", identity: "sample", expires: .distantFuture,
      scopes: [PlanAuthorization.grant])
    let profile = PlanProfile(
      id: "sample", subject: "reader", email: nil, credentials: credentials, status: .ready)
    try vault.write(PlanState(profiles: [profile], selected: profile.id, welcomed: true))
    let plan = PlanSession(client: PlanClient(session: session), reader: reader)
    try await plan.loadModels()
    XCTAssertEqual(plan.models.first?.id, "gpt-6.3-astra")
    XCTAssertEqual(plan.active?.status, .ready)
    XCTAssertEqual(try vault.read().active?.credentials?.refresh, "rotated")
  }

  func testReadsResponsesFromTheNativeTransport() async throws {
    let config = URLSessionConfiguration.ephemeral
    config.protocolClasses = [PlanStreamStub.self]
    let session = URLSession(configuration: config)
    defer { session.invalidateAndCancel() }
    let client = PlanClient(session: session)
    let model = PlanModel(slug: "sample", display_name: "Sample", visibility: "list")
    var parts = [String]()
    let text = try await client.stream(
      model, access: "sample", instructions: "Briefly", input: "Which?"
    ) {
      fragment, _ in parts.append(fragment)
    }
    XCTAssertEqual(parts, ["The ", "first crossing."])
    XCTAssertEqual(text, "The first crossing.")
  }

  func testTheCallbackAnswersOnlyTheSignInPath() {
    let reply = ChatGPTCallback.reply(
      to: "GET /auth/callback?code=a%2Bb&state=s&client_id=c HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n")
    XCTAssertTrue(reply.hasPrefix("HTTP/1.1 302 Found\r\n"))
    XCTAssertTrue(
      reply.contains(
        "\r\nLocation: marginalia-chatgpt://callback?code=a%2Bb&state=s&client_id=c\r\n"))
    XCTAssertTrue(reply.contains("Cache-Control: no-store"))
    for request in [
      "GET /favicon.ico HTTP/1.1\r\n", "GET /auth/callback HTTP/1.1\r\n",
      "POST /auth/callback?code=a HTTP/1.1\r\n", "GET /auth/callbacks?code=a HTTP/1.1\r\n", "",
    ] { XCTAssertTrue(ChatGPTCallback.reply(to: request).hasPrefix("HTTP/1.1 404")) }
  }

  private func form(_ url: URL) throws -> [String: String] {
    let query = try XCTUnwrap(URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems)
    return Dictionary(uniqueKeysWithValues: query.map { ($0.name, $0.value ?? "") })
  }

  private func encode(_ data: Data) -> String {
    data.base64EncodedString().replacingOccurrences(of: "=", with: "")
      .replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "+", with: "-")
  }

  func testRegistrationBindsTheAnswerToTheDeviceAndBrowserAttempt() throws {
    let host = "urn:uuid:" + UUID().uuidString
    let callback = try XCTUnwrap(URL(string: "http://127.0.0.1:1455/auth/callback"))
    let request = try PlanAuthorization(host: host, redirect: callback, previous: nil)
    let url = try request.start()
    let query = try form(url)
    XCTAssertEqual(url.host, "auth.openai.com")
    XCTAssertEqual(query["client_id"], "dynamic_agent_client")
    XCTAssertEqual(query["agent_name_hint"], "Marginalia")
    XCTAssertEqual(query["redirect_uri"], callback.absoluteString)
    XCTAssertEqual(query["ext_agent_host_id"], host)
    XCTAssertEqual(query["code_challenge_method"], "S256")
    XCTAssertEqual(
      query["code_challenge"], encode(Data(SHA256.hash(data: Data(request.verifier.utf8)))))
    XCTAssertNotEqual(request.state, request.nonce)
    XCTAssertNil(query["code_verifier"])
    let answer = "marginalia-chatgpt://callback?state=\(request.state)"
    let suffix = "&code=a%2Bb&client_id=oaiapp_test"
    let fields = try request.exchange(XCTUnwrap(URL(string: answer + suffix)))
    XCTAssertEqual(fields["client_id"], "oaiapp_test")
    XCTAssertEqual(fields["code"], "a+b")
    XCTAssertEqual(fields["code_verifier"], request.verifier)
    for wrong in [
      answer + "&code=c", answer + suffix + "&state=s", answer + suffix + "&client_id=c",
      answer + "s" + suffix, answer + "&code=c&client_id=dynamic_agent_client",
      "https://reader.bhekani.com/callback?state=" + request.state + suffix,
    ] {
      XCTAssertThrowsError(try request.exchange(XCTUnwrap(URL(string: wrong))))
    }
    XCTAssertThrowsError(
      try request.exchange(XCTUnwrap(URL(string: answer + "&error=access_denied")))
    ) {
      XCTAssertEqual($0 as? PlanFailure, .cancelled)
    }
  }

  func testVerifiesSignatureAndIdentityBeforeUsingTheProfile() throws {
    let options =
      [kSecAttrKeyType: kSecAttrKeyTypeRSA, kSecAttrKeySizeInBits: 2048] as CFDictionary
    let secret = try XCTUnwrap(SecKeyCreateRandomKey(options, nil))
    let publicKey = try XCTUnwrap(SecKeyCopyPublicKey(secret))
    let rsa = try XCTUnwrap(SecKeyCopyExternalRepresentation(publicKey, nil) as Data?)
    let modulus = encode(Data(rsa.suffix(261).prefix(256)))
    let keys = try JSONSerialization.data(withJSONObject: [
      "keys": [["kid": "test", "kty": "RSA", "n": modulus, "e": "AQAB", "use": "sig"]]
    ])
    let header = encode(Data(#"{"kid":"test","alg":"RS256"}"#.utf8))
    let claims = encode(
      Data(
        #"{"iss":"https://auth.openai.com","aud":"oaiapp_test","nonce":"fresh","sub":"sample","email":"reader@example.test","iat":99,"exp":300}"#
          .utf8))
    let input = header + "." + claims
    let signature = try XCTUnwrap(
      SecKeyCreateSignature(
        secret, .rsaSignatureMessagePKCS1v15SHA256, Data(input.utf8) as CFData, nil) as Data?)
    let token = input + "." + encode(signature)
    func verify(
      _ token: String, nonce: String = "fresh", client: String = "oaiapp_test", at: Double = 110
    ) throws -> PlanIdentity {
      try PlanIdentity.verify(
        token, keys: keys, client: client, nonce: nonce, now: Date(timeIntervalSince1970: at))
    }
    XCTAssertEqual(try verify(token).subject, "sample")
    XCTAssertThrowsError(try verify(token, nonce: "wrong"))
    XCTAssertThrowsError(try verify(token, client: "another"))
    XCTAssertThrowsError(try verify(token, at: 301))
    XCTAssertThrowsError(try verify(input + "." + encode(Data(repeating: 0, count: 256))))
  }

  func testPlanPermissionAndRefreshStayWithOneIdentity() throws {
    let id = PlanIdentity(subject: "user-a", email: "a@example.test")
    func tokens(_ grant: String?) -> PlanClient.Tokens {
      PlanClient.Tokens(
        access_token: "access", token_type: "Bearer", refresh_token: "next", id_token: "identity",
        scope: grant, expires_in: 3600)
    }
    let declined = try tokens("openid profile").profile(
      client: "first", previous: nil, verified: id, refreshing: false)
    XCTAssertEqual(declined.status, .permission)
    let allowed = try tokens(PlanAuthorization.grant).profile(
      client: "first", previous: declined, verified: id, refreshing: false)
    XCTAssertEqual(allowed.status, .ready)
    let changed = PlanIdentity(subject: "user-b", email: "a@example.test")
    XCTAssertThrowsError(
      try tokens(PlanAuthorization.grant).profile(
        client: "first", previous: allowed, verified: changed, refreshing: false))
    let refresh = PlanClient.Tokens(
      access_token: "new", token_type: "bearer", refresh_token: "rotated", id_token: nil,
      scope: nil, expires_in: 3600)
    let renewed = try refresh.profile(
      client: "first", previous: allowed, verified: nil, refreshing: true)
    XCTAssertEqual(renewed.credentials?.refresh, "rotated")
    XCTAssertEqual(renewed.credentials?.identity, "identity")
    XCTAssertEqual(renewed.status, .ready)
    let auth = try PlanAuthorization(
      host: "host", redirect: XCTUnwrap(URL(string: "http://127.0.0.1:54321/auth/callback")),
      previous: declined)
    let again = try form(auth.start())
    XCTAssertEqual(again["client_id"], "first")
    XCTAssertNil(again["agent_name_hint"])
    XCTAssertEqual(again["prompt"], "consent")
    XCTAssertEqual(again["login_hint"], "a@example.test")
    XCTAssertEqual(again["id_token_hint"], "identity")
  }

  func testUsesAstraOnlyWhenListedAndRequiresStreamCompletion() throws {
    let catalog = Data(
      #"{"models":[{"slug":"next","display_name":"Next","visibility":"list"},{"slug":"hidden","display_name":"Hidden","visibility":"hide"},{"slug":"gpt-6.3-astra","display_name":"Astra","visibility":"list"}]}"#
        .utf8)
    let models = try PlanModel.listed(catalog)
    XCTAssertEqual(models.map(\.id), ["next", "gpt-6.3-astra"])
    XCTAssertEqual(PlanModel.choices(models, preferred: nil).first?.id, "gpt-6.3-astra")
    XCTAssertEqual(PlanModel.choices(models, preferred: "next").first?.id, "next")
    XCTAssertEqual(PlanModel.choices([models[0]], preferred: nil).map(\.id), ["next"])
    let request = try PlanClient.request(
      models[1].id, access: "sample", instructions: "Briefly", input: "Why?")
    XCTAssertEqual(request.url?.absoluteString, "https://api.openai.com/v1/responses")
    let payload = try XCTUnwrap(
      JSONSerialization.jsonObject(with: XCTUnwrap(request.httpBody)) as? [String: Any])
    XCTAssertEqual(payload["store"] as? Bool, false)
    XCTAssertEqual(payload["stream"] as? Bool, true)
    XCTAssertEqual(payload["model"] as? String, models[1].id)
    XCTAssertNil(payload["max_output_tokens"])
    var events = PlanEvents()
    _ = try events.read(#"data: {"type":"response.output_text.delta","delta":"Blue."}"#)
    XCTAssertEqual(try events.read(""), "Blue.")
    XCTAssertThrowsError(try events.finish())
    _ = try events.read(#"data: {"type":"response.completed"}"#)
    _ = try events.read("")
    XCTAssertEqual(try events.finish(), "Blue.")
  }

  func testSafetyRefusalsStopEvenAfterAnOpeningSentence() throws {
    for event in [
      #"{"type":"response.refusal.delta","delta":"Sorry"}"#,
      #"{"type":"response.refusal.done"}"#,
      #"{"type":"response.content_part.added","part":{"type":"refusal"}}"#,
      #"{"type":"response.output_item.done","item":{"content":[{"type":"refusal"}]}}"#,
      #"{"type":"response.completed","response":{"output":[{"content":[{"type":"refusal"}]}]}}"#,
      #"{"type":"response.incomplete","response":{"incomplete_details":{"reason":"content_filter"}}}"#,
      #"{"type":"response.failed","response":{"error":{"code":"content_policy_violation"}}}"#,
    ] {
      var events = PlanEvents()
      _ = try events.read(#"data: {"type":"response.output_text.delta","delta":"Opening."}"#)
      XCTAssertEqual(try events.read(""), "Opening.")
      _ = try events.read("data: " + event)
      XCTAssertThrowsError(try events.read("")) { XCTAssertEqual($0 as? PlanFailure, .filtered) }
      XCTAssertThrowsError(try events.finish())
    }
  }

  func testUsageLimitPausesOneProfileAndDoesNotTryOtherAccounts() async throws {
    let reader = UUID().uuidString
    let box = PlanVault(reader: reader)
    defer { try? box.remove() }
    let profile = PlanProfile(
      id: "one", subject: "one", email: nil, credentials: nil, status: .limit)
    let other = PlanProfile(
      id: "two", subject: "two", email: nil, credentials: nil, status: .signedOut)
    try box.write(PlanState(profiles: [profile, other], selected: profile.id, welcomed: true))
    let plan = PlanSession(reader: reader)
    XCTAssertEqual(plan.active?.id, profile.id)
    let data = Data(#"{"error":{"code":"subscription_sharing_usage_limit_exceeded"}}"#.utf8)
    XCTAssertEqual(PlanClient.failure(429, data), .limit)
    do {
      _ = try await plan.answer(instructions: "", input: "A test")
      XCTFail("Expected a paused account")
    } catch { XCTAssertEqual(error as? PlanFailure, .limit) }
    XCTAssertEqual(plan.active?.id, profile.id)
    plan.use(UUID().uuidString)
    XCTAssertNil(plan.active)
    plan.use(reader)
    XCTAssertEqual(plan.active?.status, .limit)
    try plan.select(nil)
    XCTAssertNil(try box.read().selected)
    XCTAssertEqual(try box.read().profiles.count, 2)
  }

  func testListensOnLoopbackAndHandsTheBrowserBack() async throws {
    let callback = ChatGPTCallback()
    defer { callback.close() }
    let url = try await callback.open()
    XCTAssertEqual(url.host, "127.0.0.1")
    XCTAssertEqual(url.path, "/auth/callback")
    let port = try XCTUnwrap(url.port.flatMap { NWEndpoint.Port(rawValue: UInt16($0)) })
    XCTAssertGreaterThanOrEqual(port.rawValue, 1024)
    let reply = await exchange(
      port, ["GET /auth/callback?code=one", "&state=two HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n"])
    XCTAssertTrue(reply.contains("Location: marginalia-chatgpt://callback?code=one&state=two\r\n"))
  }

  private func exchange(_ port: NWEndpoint.Port, _ parts: [String]) async -> String {
    let connection = NWConnection(host: .ipv4(.loopback), port: port, using: .tcp)
    connection.start(queue: .main)
    defer { connection.cancel() }
    for part in parts {
      await withCheckedContinuation { done in
        connection.send(
          content: Data(part.utf8), completion: .contentProcessed { _ in done.resume() })
      }
      try? await Task.sleep(for: .milliseconds(50))
    }
    return await withCheckedContinuation { done in
      connection.receive(minimumIncompleteLength: 1, maximumLength: 4096) { data, _, _, _ in
        done.resume(returning: String(decoding: data ?? Data(), as: UTF8.self))
      }
    }
  }

}
