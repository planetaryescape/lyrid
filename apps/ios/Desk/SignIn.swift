import AuthenticationServices
import SwiftUI

@MainActor @Observable final class SignInForm {
  enum Step: Equatable { case passkey, password, code, recovery, join, refused }
  enum Focus: Hashable { case name, email, password, code }

  private struct Entry: Decodable { let twoFactorRedirect: Bool? }
  private struct HandoffCapabilities: Decodable { let browserPasskeySignIn: Bool? }

  static let shortest = 12

  var step = Step.passkey {
    didSet {
      guard step != oldValue else { return }
      problem = nil
      waiting = false
    }
  }
  var email = ""
  var password = ""
  var name = ""
  var code = ""
  private(set) var busy = false
  var problem: String?
  private(set) var waiting = false

  var ready: Bool {
    if waiting { return true }
    return switch step {
    case .passkey: true
    case .password: !email.trimmed.isEmpty && !password.isEmpty
    case .code, .recovery: !code.trimmed.isEmpty
    case .join: !name.trimmed.isEmpty && !email.trimmed.isEmpty && !password.isEmpty
    case .refused: false
    }
  }

  func submit(_ account: AccountReader) async -> Bool {
    await run {
      if waiting { return await enter(account) }
      switch step {
      case .password:
        let entry: Entry = try await account.auth(
          "/sign-in/email", ["email": email.trimmed, "password": password])
        if entry.twoFactorRedirect == true {
          step = .code
          return false
        }
        return await enter(account)
      case .code, .recovery:
        let path = step == .code ? "/two-factor/verify-totp" : "/two-factor/verify-backup-code"
        let _: Acknowledgement = try await account.auth(path, ["code": code.trimmed])
        return await enter(account)
      case .join:
        guard password.utf16.count >= Self.shortest else {
          problem = "Use at least \(Self.shortest) characters in your password."
          return false
        }
        let _: Acknowledgement = try await account.auth(
          "/sign-up/email",
          ["email": email.trimmed, "password": password, "name": name.trimmed])
        return await enter(account)
      case .passkey, .refused: return false
      }
    }
  }

  func passkey(
    _ account: AccountReader,
    associatedDomains: [String] = ReaderServer.associatedWebCredentialDomains,
    ask: (ASAuthorizationRequest) async throws -> ASAuthorizationResult,
    browserAsk: (URL, String) async throws -> URL = BrowserPasskeySession.authenticate
  ) async -> Bool {
    await run {
      let target = account.server
      if target.supportsNativePasskey(associatedDomains: associatedDomains) {
        let offer: PasskeyOffer = try await account.auth("/passkey/generate-authenticate-options")
        guard case .passkeyAssertion(let assertion) = try await ask(offer.signIn()) else {
          throw ReaderError.unreachable
        }
        guard account.server == target else { throw BrowserPasskeyError.serverChanged }
        let _: Acknowledgement = try await account.auth(
          "/passkey/verify-authentication", ["response": PasskeyOffer.answer(assertion)])
        guard account.server == target else { throw BrowserPasskeyError.serverChanged }
        return await enter(account)
      }

      do {
        let capabilities: HandoffCapabilities = try await account.auth(
          "/ios-handoff/capabilities")
        guard capabilities.browserPasskeySignIn == true else {
          throw BrowserPasskeyError.disabledByServer
        }
      } catch let failure as DoorFailure where failure.status == 404 {
        throw BrowserPasskeyError.unsupportedServer
      }

      guard account.server == target else { throw BrowserPasskeyError.serverChanged }
      let handoff = PasskeyHandoff()
      let callback = try await browserAsk(
        handoff.signInURL(for: target), PasskeyHandoff.callbackScheme)
      guard account.server == target else { return false }
      guard let code = handoff.extractCode(from: callback) else {
        throw BrowserPasskeyError.invalidCallback
      }
      do {
        let _: Acknowledgement = try await account.auth(
          "/ios-handoff/redeem", ["code": code, "verifier": handoff.verifier])
      } catch let failure as DoorFailure where failure.code == "READER_REFUSED" {
        step = .refused
        return false
      }
      guard account.server == target else { return false }
      return await enter(account)
    }
  }

  func leave(_ account: AccountReader) async {
    _ = await run {
      try await account.signOut()
      step = .passkey
      return false
    }
  }

  private func enter(_ account: AccountReader) async -> Bool {
    waiting = false
    switch await account.admit() {
    case .welcome: return true
    case .refused: step = .refused
    case .waiting:
      waiting = true
      problem = "You’re in, but your library didn’t answer. Try opening it again."
    }
    return false
  }

  private func run(_ work: () async throws -> Bool) async -> Bool {
    guard !busy else { return false }
    busy = true
    problem = nil
    defer { busy = false }
    do { return try await work() } catch let error as ASAuthorizationError
      where error.code == .canceled
    {
      return false
    } catch BrowserPasskeyError.cancelled {
      return false
    } catch is CancellationError {
      return false
    } catch {
      problem = explain(error)
      return false
    }
  }

  private func explain(_ error: Error) -> String {
    if let handoffError = error as? BrowserPasskeyError {
      switch handoffError {
      case .cancelled:
        return ""
      case .unsupportedServer:
        return
          "This server needs an update to support passkey sign-in from the app. Use your email and password instead."
      case .disabledByServer:
        return
          "Browser passkey sign-in is disabled on this server. Use your email and password instead."
      case .serverChanged:
        return "The selected server changed before sign-in finished. Try again."
      case .invalidCallback, .presentationUnavailable:
        return "Passkey sign-in didn’t finish. Try again or use your password."
      }
    }
    guard let failure = error as? DoorFailure else {
      return error is ASAuthorizationError
        ? "Passkey sign-in didn’t finish. Try again or use your password."
        : error.plain
    }
    if failure.limited, step == .join { return "Too many sign-ups right now. Try again later." }
    if failure.limited { return "Too many attempts. Wait a minute and try again." }
    if failure.status >= 500 { return ReaderError.service.rawValue }
    switch step {
    case .passkey:
      return failure.code == "PASSKEY_NOT_FOUND"
        ? "That passkey isn’t connected to this reader. Choose another or use your password."
        : "Passkey sign-in didn’t finish. Try again or use your password."
    case .password: return "Couldn’t sign in. Check your email and password, or use your passkey."
    case .code, .recovery:
      return "That code wasn’t accepted. Try a fresh code or a recovery code."
    case .join:
      if failure.code?.hasPrefix("USER_ALREADY_EXISTS") == true {
        return "This email already has an account. Sign in instead."
      }
      switch failure.code {
      case "PASSWORD_TOO_LONG": return "This password is too long. Choose a shorter one."
      case "INVALID_EMAIL": return "Enter a valid email address."
      default:
        return failure.status == 403
          ? "This server isn’t accepting new accounts."
          : "Couldn’t create your account. Try again."
      }
    case .refused: return ReaderError.unreachable.rawValue
    }
  }
}

extension String {
  var trimmed: String { trimmingCharacters(in: .whitespacesAndNewlines) }
}

struct SignIn: View {
  @Environment(AccountReader.self) private var account
  @Environment(\.authorizationController) private var authorization
  @Environment(\.dismiss) private var dismiss
  @FocusState private var focus: SignInForm.Focus?
  @State private var form = SignInForm()
  @State private var choosingServer = false

  var body: some View {
    NavigationStack {
      ScrollView {
        VStack(alignment: .leading, spacing: 20) {
          heading
          Text(account.server.origin).font(.footnote).foregroundStyle(DeskColor.pencil)
          if account.missingBridge {
            Problem(ServerCheck.missing.reason)
          }
          if !account.signedIn && !form.busy && !form.waiting
            && (form.step == .passkey || form.step == .password)
          {
            Button(account.server == .hosted ? "Use your own server" : "Change server") {
              choosingServer = true
            }.buttonStyle(DeskLink())
          }
          fields
          actions
          if form.step == .passkey || form.step == .join {
            Text(
              "You can also host Lyrid yourself. The code is open source at [github.com/planetaryescape/lyrid](https://github.com/planetaryescape/lyrid)."
            ).font(.footnote).foregroundStyle(DeskColor.pencil)
          }
          Link("Privacy policy", destination: LegalPage.privacy.address).font(.footnote)
        }
        .frame(maxWidth: 420, alignment: .leading)
        .padding(.horizontal, 24).padding(.vertical, 32)
        .frame(maxWidth: .infinity)
      }
      .scrollDismissesKeyboard(.interactively)
      .background(DeskColor.page.ignoresSafeArea())
      .foregroundStyle(DeskColor.ink)
      .toolbar {
        ToolbarItem(placement: .cancellationAction) {
          Button("Close") { dismiss() }.disabled(form.busy)
        }
      }
      .onSubmit(next)
      .onChange(of: form.step) { _, step in
        focus =
          switch step {
          case .password: .email
          case .code, .recovery: .code
          case .join: .name
          case .passkey, .refused: nil
          }
      }
      .onChange(of: form.problem) { _, problem in
        if let problem { AccessibilityNotification.Announcement(problem).post() }
      }
    }
    .tint(DeskColor.ink)
    .sheet(isPresented: $choosingServer) { ReaderServerPicker() }
    .onChange(of: account.server) {
      form = SignInForm()
      focus = nil
    }
    .escape { if !form.busy { dismiss() } }
    .interactiveDismissDisabled(form.busy)
    .onChange(of: account.owner) { _, owner in if owner != nil, !form.busy { dismiss() } }
  }

  private var heading: some View {
    VStack(alignment: .leading, spacing: 10) {
      Text(title).font(.system(.largeTitle, design: .serif))
        .accessibilityAddTraits(.isHeader)
      Text(detail).font(.subheadline).foregroundStyle(DeskColor.pencil)
    }.fixedSize(horizontal: false, vertical: true)
  }

  private var title: String {
    switch form.step {
    case .passkey, .password: "Your reading desk"
    case .code, .recovery: "One more check"
    case .join: "Create your account"
    case .refused: "No access right now"
    }
  }

  private var detail: String {
    switch form.step {
    case .passkey, .password:
      "Signing in syncs your library, reading position, notes and ratings with Lyrid. You can read on this device without an account."
    case .code: "Enter the code from your authenticator app."
    case .recovery: "Enter one of the recovery codes you saved. Each works once."
    case .join:
      account.server == .hosted
        ? "Your library, reading position, notes and ratings sync across your devices. Lyrid can’t reset a password by email, so save yours in a password manager."
        : "This creates an account on your own server. Save your password in a password manager."
    case .refused:
      "This account can’t open the reader. It may be turned off. Ask the person who runs this server, or sign out to use a different account."
    }
  }

  @ViewBuilder private var fields: some View {
    switch form.step {
    case .password:
      email(.username)
      password(.password)
    case .code, .recovery:
      PaperField(form.step == .code ? "Authenticator code" : "Recovery code") {
        TextField("", text: $form.code).textContentType(.oneTimeCode)
          .keyboardType(form.step == .code ? .numberPad : .asciiCapable)
          .plainInput().focused($focus, equals: .code)
      }
    case .join:
      name
      email(.username)
      password(.newPassword)
      Text("Use at least \(SignInForm.shortest) characters.")
        .font(.footnote).foregroundStyle(DeskColor.pencil)
    case .passkey, .refused: EmptyView()
    }
    if form.step == .password {
      Text("Forgotten it? Use your passkey instead. Lyrid can’t reset a password yet.")
        .font(.footnote).foregroundStyle(DeskColor.pencil)
    }
    if let problem = form.problem { Problem(problem) }
  }

  private var name: some View {
    PaperField("Your name") {
      TextField("", text: $form.name).textContentType(.name).submitLabel(.next)
        .focused($focus, equals: .name)
    }
  }

  private func email(_ content: UITextContentType) -> some View {
    PaperField("Email") {
      TextField("", text: $form.email).textContentType(content).keyboardType(.emailAddress)
        .plainInput().submitLabel(.next).focused($focus, equals: .email)
    }
  }

  private func password(_ content: UITextContentType) -> some View {
    PaperField("Password") {
      SecureField("", text: $form.password).textContentType(content)
        .submitLabel(.go).focused($focus, equals: .password)
    }
  }

  @ViewBuilder private var actions: some View {
    VStack(alignment: .leading, spacing: 4) {
      switch form.step {
      case _ where form.waiting: primary("Open my library", action: submit)
      case .passkey:
        primary("Continue with a passkey", symbol: "person.badge.key", action: passkey)
        link("Use email and password", .password)
        link("Create an account", .join)
      case .password:
        primary("Sign in", action: submit)
        link("Use a passkey", .passkey)
      case .code:
        primary("Verify and sign in", action: submit)
        link("Use a recovery code", .recovery)
        link("Back to sign in", .passkey)
      case .recovery:
        primary("Verify and sign in", action: submit)
        link("Use an authenticator code", .code)
        link("Back to sign in", .passkey)
      case .join:
        primary("Create my account", action: submit)
        link("Back to sign in", .passkey)
      case .refused:
        primary("Sign out") { Task { await form.leave(account) } }
      }
    }.disabled(form.busy)
  }

  private func primary(_ title: String, symbol: String? = nil, action: @escaping () -> Void)
    -> some View
  {
    Button(action: action) {
      HStack(spacing: 10) {
        if form.busy {
          ProgressView().tint(DeskColor.page)
        } else if let symbol {
          Image(systemName: symbol)
        }
        Text(form.busy ? "Please wait…" : title)
      }.frame(maxWidth: .infinity)
    }
    .buttonStyle(DeskButton(primary: true))
    .disabled(form.step != .refused && !form.ready)
  }

  private func link(_ title: String, _ step: SignInForm.Step) -> some View {
    Button(title) { form.step = step }.buttonStyle(DeskLink())
      .frame(maxWidth: .infinity)
  }

  private func next() {
    switch focus {
    case .name: focus = .email
    case .email: focus = .password
    default: if form.ready { submit() }
    }
  }

  private func submit() {
    guard !form.busy else { return }
    focus = nil
    Task { if await form.submit(account) { dismiss() } }
  }

  private func passkey() {
    Task {
      let done = await form.passkey(account) { request in
        try await authorization.performRequest(request)
      }
      if done { dismiss() }
    }
  }
}

extension View {
  func plainInput() -> some View {
    textInputAutocapitalization(.never).autocorrectionDisabled()
  }
}
