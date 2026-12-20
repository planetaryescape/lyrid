import WebKit
import XCTest

@testable import Marginalia

@MainActor final class SignInTests: XCTestCase {
  func testServerChoiceIsRememberedAndRequiresSignOutToChange() async throws {
    let preferences = try XCTUnwrap(UserDefaults(suiteName: UUID().uuidString))
    let reader = AccountReader(preferences: preferences)
    XCTAssertEqual(reader.server, .hosted)
    let custom = try XCTUnwrap(ReaderServer(" https://READ.example.org:443/ "))
    XCTAssertEqual(custom.origin, "https://read.example.org")
    try await reader.select(custom) { XCTAssertEqual($0, custom) }
    reader.browser.stopLoading()
    let restored = AccountReader(preferences: preferences)
    XCTAssertEqual(restored.server, custom)
    restored.connected(custom.localKey("default_user"))
    do {
      try await restored.select(.hosted) { _ in XCTFail("A signed-in reader contacted another server.") }
      XCTFail("Changed servers before sign-out.")
    } catch is Refusal {}
    XCTAssertEqual(restored.server, custom)
    XCTAssertEqual(ReaderServer.hosted.localKey("default_user"), "default_user")
    XCTAssertNotEqual(custom.localKey("default_user"), "default_user")
    let other = try XCTUnwrap(ReaderServer("https://other.example.org"))
    XCTAssertEqual(custom.remoteKey(custom.localKey("default_user")), "default_user")
    XCTAssertNil(other.remoteKey(custom.localKey("default_user")))
    XCTAssertNil(ReaderServer.hosted.remoteKey(custom.localKey("default_user")))
    XCTAssertNil(custom.remoteKey("default_user"))
  }

  func testCustomReaderTrustsOnlyItsOwnInvitesAndBridge() throws {
    let custom = try XCTUnwrap(ReaderServer("https://read.example.org"))
    for address in [
      "http://read.example.org", "https://read.example.org:0", "https://read.example.org:65536",
      "https://read.example.org:", "https://*.example.org", "https://read.convex.site",
      "https://read.convex.cloud", "https://read.example.org/..",
      "https://user@read.example.org", "https://read.example.org/path",
      "https://read.example.org?q", "https://read.example.org#invite=fake", "example.org",
    ] { XCTAssertNil(ReaderServer(address), address) }
    let invite = "https://read.example.org/#invite=a-long-enough-invitation-token"
    XCTAssertEqual(SignInForm.invitation(in: invite, server: custom), "a-long-enough-invitation-token")
    XCTAssertNil(SignInForm.invitation(in: invite))
    XCTAssertEqual(
      custom.readingLists.absoluteString, "https://read.example.org/feeds?section=reading-lists")
    XCTAssertEqual(
      ReaderServer.hosted.readingLists.absoluteString,
      "https://reader.bhekani.com/feeds?section=reading-lists")
    XCTAssertTrue(custom.contains(custom.root.appending(path: "ios")))
    XCTAssertFalse(custom.contains(ReaderServer.hosted.root))
    XCTAssertFalse(custom.contains(try XCTUnwrap(URL(string: "https://read.example.org:8443/ios"))))
  }

  func testThePortIsPartOfTheServerAndItsDownloads() throws {
    let custom = try XCTUnwrap(ReaderServer.entered(" READ.Example.org:8443/ "))
    XCTAssertEqual(custom.origin, "https://read.example.org:8443")
    let standard = try XCTUnwrap(ReaderServer.entered("read.example.org"))
    XCTAssertTrue(custom.acceptsConnection(custom.root.appending(path: "ios")))
    XCTAssertFalse(custom.acceptsConnection(custom.readingLists))
    XCTAssertFalse(custom.contains(standard.root))
    XCTAssertFalse(standard.contains(custom.root))
    XCTAssertNil(custom.remoteKey(standard.localKey("reader")))
    XCTAssertNil(SignInForm.invitation(
      in: "https://read.example.org/#invite=a-long-enough-invitation-token", server: custom))
    XCTAssertEqual(custom.readingLists.absoluteString,
      "https://read.example.org:8443/feeds?section=reading-lists")
  }

  func testFailedAndSupersededChoicesKeepTheOriginalServer() async throws {
    let suite = UUID().uuidString
    let preferences = try XCTUnwrap(UserDefaults(suiteName: suite))
    defer { preferences.removePersistentDomain(forName: suite) }
    let reader = AccountReader(preferences: preferences)
    let original = reader.browser
    let next = try XCTUnwrap(ReaderServer("https://another.example.org:8443"))
    do {
      try await reader.select(next) { _ in throw ServerCheck.missing }
      XCTFail("The server never answered.")
    } catch let error as Refusal { XCTAssertEqual(error, ServerCheck.missing) }
    XCTAssertTrue(reader.browser === original)
    XCTAssertNil(preferences.string(forKey: ReaderServer.preference))
    do {
      try await reader.select(next) { _ in reader.connected("signed-in-during-check") }
      XCTFail("Changed servers after a sign-in.")
    } catch is Refusal {}
    XCTAssertEqual(reader.server, .hosted)
    XCTAssertEqual(reader.owner, "signed-in-during-check")
    XCTAssertEqual(ReaderServer.selected(in: preferences), .hosted)
  }

  func testWebPageNeedsTheReaderConnectionBeforeReceivingSignInDetails() async throws {
    let reader = AccountReader(preferences: try XCTUnwrap(UserDefaults(suiteName: UUID().uuidString)))
    let page = reader.browser
    page.loadHTMLString("<body>An unrelated site</body>",baseURL: ReaderServer.hosted.root.appending(path: "ios"))
    for _ in 0..<100 where page.isLoading || page.url == nil {
      try await Task.sleep(for:.milliseconds(40))
    }
    let missing = await ServerCheck.ready(page,for:.hosted)
    XCTAssertFalse(missing)
    _ = try await page.evaluateJavaScript("window.marginaliaGuest = function(){}; null")
    let ready = await ServerCheck.ready(page,for:.hosted)
    XCTAssertTrue(ready)
    let other = try XCTUnwrap(ReaderServer("https://read.example.org"))
    let wrong = await ServerCheck.ready(page,for:other)
    XCTAssertFalse(wrong)
  }

  func testDisconnectLocksTheOfflineLibraryAndSeparatesCookiesByPort() async throws {
    let suite = UUID().uuidString
    let preferences = try XCTUnwrap(UserDefaults(suiteName: suite))
    defer { preferences.removePersistentDomain(forName: suite) }
    let first = try XCTUnwrap(ReaderServer.entered("https://read.example.org"))
    let next = try XCTUnwrap(ReaderServer.entered("https://read.example.org:8443"))
    preferences.set(first.origin,forKey:ReaderServer.preference)
    preferences.set(first.localKey("same"), forKey:"downloadOwner")
    let reader = AccountReader(preferences:preferences)
    let before = reader.browser.configuration.websiteDataStore.identifier
    XCTAssertNotNil(before)
    XCTAssertTrue(reader.signedIn)
    reader.failed = true
    await reader.leaveOnDevice()
    reader.browser.stopLoading()
    XCTAssertFalse(reader.signedIn)
    XCTAssertNil(preferences.string(forKey:"downloadOwner"))
    try await reader.select(next) { _ in }
    reader.browser.stopLoading()
    XCTAssertNotEqual(before,reader.browser.configuration.websiteDataStore.identifier)
    XCTAssertEqual(reader.server,next)
    XCTAssertNil(reader.offlineOwner)
    preferences.set(first.localKey("same"), forKey:"downloadOwner")
    XCTAssertNil(AccountReader(preferences:preferences).offlineOwner)
  }

  func testLateAuthenticationReplyCannotSignInToAnotherServer() async throws {
    let reader = AccountReader(preferences:try XCTUnwrap(UserDefaults(suiteName: UUID().uuidString)))
    let another = try XCTUnwrap(ReaderServer("https://second.example.org"))
    reader.door = { [weak reader] _,_,_ in
      try await reader?.select(another) { _ in }
      reader?.browser.stopLoading()
      return DoorReply(status:200, body:Data("{}".utf8))
    }
    do {
      let _:Acknowledgement = try await reader.auth("/sign-in/email", [:])
      XCTFail("Used a sign-in response from the previous server.")
    } catch ReaderError.login {}
    XCTAssertNil(reader.owner)
  }

  private struct Knock: Equatable {
    let path: String
    let fields: [String: String]
    let invite: String?
  }
  private var knocks = [Knock]()

  private func account(owner: String? = "reader", _ replies: [(Int, String)]) -> AccountReader {
    let account = AccountReader(preferences: UserDefaults(suiteName: UUID().uuidString)!)
    account.owner = owner
    var left = replies
    account.door = { path, body, headers in
      self.knocks.append(
        Knock(
          path: path, fields: body as? [String: String] ?? [:], invite: headers["x-reader-invite"]))
      let (status, text) = left.removeFirst()
      return DoorReply(status: status, body: Data(text.utf8))
    }
    return account
  }

  func testPasswordThenAuthenticatorCodeOpensTheDesk() async {
    let form = SignInForm()
    form.step = .password
    form.email = " me@example.com "
    form.password = "correct horse"
    let account = account([(200, #"{"twoFactorRedirect":true}"#), (200, "{}")])
    let first = await form.submit(account)
    XCTAssertFalse(first)
    XCTAssertEqual(form.step, .code)
    XCTAssertFalse(form.ready)
    form.code = " 123456 "
    let second = await form.submit(account)
    XCTAssertTrue(second)
    XCTAssertEqual(
      knocks,
      [
        Knock(
          path: "/sign-in/email",
          fields: ["email": "me@example.com", "password": "correct horse"], invite: nil),
        Knock(path: "/two-factor/verify-totp", fields: ["code": "123456"], invite: nil),
      ])
  }

  func testARecoveryCodeGoesToItsOwnCheck() async {
    let form = SignInForm()
    form.step = .recovery
    form.code = "abcd-efgh"
    let done = await form.submit(account([(200, "{}")]))
    XCTAssertTrue(done)
    XCTAssertEqual(knocks.map(\.path), ["/two-factor/verify-backup-code"])
  }

  func testWrongPasswordAndTooManyTriesSayWhatToDo() async {
    let form = SignInForm()
    form.step = .password
    form.email = "me@example.com"
    form.password = "wrong"
    let account = account([
      (401, #"{"code":"INVALID_EMAIL_OR_PASSWORD"}"#), (429, "Too many requests"),
    ])
    _ = await form.submit(account)
    XCTAssertEqual(
      form.problem, "Couldn’t sign in. Check your email and password, or use your passkey.")
    _ = await form.submit(account)
    XCTAssertEqual(form.problem, "Too many attempts. Wait a minute and try again.")
    form.step = .passkey
    XCTAssertNil(form.problem)
  }

  func testInviteIsSentOnlyWithAStrongPassword() async {
    let form = SignInForm()
    form.step = .invite
    form.link = "https://reader.bhekani.com/#invite=a-long-enough-invitation-token"
    form.name = "Sam"
    form.email = "sam@example.com"
    form.password = "short"
    let account = account([(200, "{}")])
    let early = await form.submit(account)
    XCTAssertFalse(early)
    XCTAssertTrue(knocks.isEmpty)
    form.password = "long enough now"
    let done = await form.submit(account)
    XCTAssertTrue(done)
    XCTAssertEqual(knocks.first?.invite, "a-long-enough-invitation-token")
    XCTAssertEqual(knocks.first?.path, "/sign-up/email")
  }

  func testInviteLinksFromOtherPlacesAreRefused() {
    let token = "a-long-enough-invitation-token"
    XCTAssertEqual(SignInForm.invitation(in: " \(token)\n"), token)
    for text in [
      "", "short", "two words that are long enough", "https://reader.bhekani.com/",
      "http://reader.bhekani.com/#invite=\(token)", "https://example.com/#invite=\(token)",
      "https://reader.bhekani.com/#invite=",
    ] { XCTAssertNil(SignInForm.invitation(in: text), text) }
  }

  func testPasskeyOffersKeepTheSiteAndDecodeSafeText() throws {
    let offer = try JSONDecoder().decode(
      PasskeyOffer.self,
      from: Data(
        #"{"challenge":"-_8","rpId":"reader.bhekani.com","allowCredentials":[{"id":"AQID"}]}"#.utf8)
    )
    XCTAssertNoThrow(try offer.signIn())
    XCTAssertThrowsError(try offer.enrol())
    XCTAssertEqual(Data(passkey: "-_8"), Data([0xFB, 0xFF]))
    XCTAssertEqual(Data([0xFB, 0xFF]).passkeyText, "-_8")
    XCTAssertNil(Data(passkey: "not base64!"))
  }
}

@MainActor final class AccountSettingsTests: XCTestCase {
  private var sent = [String]()

  private func account(_ replies: [String: String]) -> AccountReader {
    let account = AccountReader(preferences: UserDefaults(suiteName: UUID().uuidString)!)
    account.owner = "reader"
    account.transport = { kind, path, _ in
      self.sent.append("\(kind) \(path)")
      guard let reply = replies[path] else { throw ReaderError.service }
      return Data(reply.utf8)
    }
    return account
  }

  func testProviderKeysAreSavedReplacedAndRemoved() async {
    let ring = ProviderKeyring()
    let openAI = ProviderKeyring.providers[1]
    let account = account([
      "providerCredentials:capabilities": #"{"unavailable":["anthropic"]}"#,
      "providerCredentials:list":
        #"[{"provider":"openai","last4":"1111","needsPermission":true,"updatedAt":4}]"#,
      "providerCredentials:allowSaved": "null",
      "providerCredentials:save": #"{"provider":"openai","last4":"2222"}"#,
      "providerCredentials:remove": "null",
    ])
    await ring.load(account)
    XCTAssertEqual(ring.ending("openai"), "1111")
    XCTAssertTrue(ring.unavailable.contains("anthropic"))
    XCTAssertTrue(ring.saved[0].needsPermission == true)
    let allowed = await ring.allow(openAI, account)
    XCTAssertTrue(allowed)
    XCTAssertNil(ring.saved[0].needsPermission)
    let saved = await ring.save("sk-new", for: openAI, account)
    XCTAssertTrue(saved)
    XCTAssertEqual(ring.ending("openai"), "2222")
    XCTAssertEqual(ring.saved.count, 1)
    let removed = await ring.remove(openAI, account)
    XCTAssertTrue(removed)
    XCTAssertNil(ring.ending("openai"))
  }

  func testUnavailableServicesAndOldPermissionsNeverSendAKey() async {
    let ring = ProviderKeyring()
    let voices = VoiceServices()
    let account = account([
      "providerCredentials:capabilities": #"{"unavailable":["openai"]}"#,
      "providerCredentials:list": "[]",
      "speechConnections:list": #"{"providers":["xai"],"bases":[],"saved":[]}"#,
    ])
    await ring.load(account)
    await voices.load(account)
    sent.removeAll()
    let denied = await ring.save("unused", for: ProviderKeyring.providers[1], account)
    XCTAssertFalse(denied)
    await XCTAssertThrowsErrorAsync(
      try await voices.connect(
        "deepgram", key: "unused", base: "", model: "", voice: "", account: account)
    ) { _ in }
    account.owner = "another-reader"
    let stale = await ring.save("unused", for: ProviderKeyring.providers[0], account)
    XCTAssertFalse(stale)
    await XCTAssertThrowsErrorAsync(
      try await voices.connect(
        "xai", key: "unused", base: "", model: "", voice: "", account: account)
    ) { _ in }
    XCTAssertTrue(sent.isEmpty)
  }

  func testTheServersOwnReasonReachesTheReader() async {
    let ring = ProviderKeyring()
    let reader = account([
      "providerCredentials:capabilities": "{}", "providerCredentials:list": "[]",
    ])
    await ring.load(reader)
    reader.transport = { _, _, _ in throw Refusal(reason: "OpenRouter refused this key.") }
    let saved = await ring.save("bad", for: ProviderKeyring.providers[0], reader)
    XCTAssertFalse(saved)
    XCTAssertEqual(ring.problem?.text, "OpenRouter refused this key.")
  }

  func testAppTokensShowOnceAndCanBeRevoked() async throws {
    let tokens = AppTokens()
    let account = account([
      "apiTokens:list": #"[{"id":"t","name":"Shortcut","last4":"abcd","createdAt":0}]"#,
      "apiTokens:create": #"{"id":"t","token":"secret"}"#, "apiTokens:revoke": "null",
    ])
    let made = await tokens.create("Shortcut", account)
    XCTAssertTrue(made)
    XCTAssertEqual(tokens.created?.token, "secret")
    await tokens.revoke(try XCTUnwrap(tokens.tokens.first), account)
    XCTAssertTrue(tokens.tokens.isEmpty)
    XCTAssertNil(tokens.created)
  }
}

final class DeskRouteTests: XCTestCase {
  private func route(_ path: String) -> DeskRoute? {
    URL(string: "https://reader.bhekani.com" + path).flatMap(DeskRoute.init)
  }

  func testEveryReaderPageHasAScreenInTheApp() {
    XCTAssertEqual(route("/"), .desk)
    XCTAssertEqual(route("/notes"), .notes)
    XCTAssertEqual(route("/library"), .shelves)
    XCTAssertEqual(route("/reading"), .room)
    XCTAssertEqual(route("/display"), .display)
    XCTAssertEqual(route("/feeds"), .feeds)
    XCTAssertEqual(route("/bible"), .bible)
    XCTAssertEqual(route("/account"), .settings)
    XCTAssertEqual(route("/readers"), .readers)
    XCTAssertEqual(route("/setup"), .setup)
    XCTAssertEqual(
      route("/read/abc?p=4&unit=2&quote=tea%20time"),
      .article(Notebook.Place(article: "abc", quote: "tea time", paragraph: 4, unit: 2)))
  }

  func testSavedLinksNameTheirShelf() {
    for (path, shelf) in [
      ("/saved", AccountShelf.saved), ("/library?shelf=saved", .saved),
      ("/library?shelf=loved", .loved), ("/library?shelf=finished", .finished),
    ] {
      guard case .library(let request) = route(path) else { return XCTFail(path) }
      XCTAssertEqual(request.shelf, shelf, path)
      XCTAssertEqual(request.text, "", path)
    }
    guard case .library(let search) = route("/library?shelf=saved&q=tea") else {
      return XCTFail("Expected a search")
    }
    XCTAssertNil(search.shelf)
    XCTAssertEqual(search.text, "tea")
  }

  func testTimedSessionsStayInTheAppAndTheWebResolvesUnknownDurations() {
    XCTAssertEqual(route("/help/deep-study"), .studyHelp)
    XCTAssertNil(route("/help/deep-study/other"))
    XCTAssertEqual(route("/session/abc"), .web)
    XCTAssertEqual(route("/feeds?section=reading-lists"), .web)
    XCTAssertEqual(route("/session/abc?m=10"), .time(10))
    XCTAssertEqual(route("/session/abc?m=25"), .time(20))
    XCTAssertEqual(route("/?m=3&session=abc"), .time(5))
    XCTAssertEqual(route("/?m=90"), .time(30))
    XCTAssertEqual(route("/?m=soon"), .desk)
    XCTAssertEqual(route("/?m=-4"), .desk)
  }

  func testLegalPagesAndOtherSitesLeaveTheApp() {
    XCTAssertNil(route("/privacy"))
    XCTAssertNil(route("/terms"))
    XCTAssertNil(URL(string: "https://example.com/notes").flatMap(DeskRoute.init))
    XCTAssertNil(URL(string: "http://reader.bhekani.com/notes").flatMap(DeskRoute.init))
  }
}
