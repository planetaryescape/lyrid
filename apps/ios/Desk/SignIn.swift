import AuthenticationServices
import SwiftUI

@MainActor @Observable final class SignInForm {
  enum Step: Equatable { case passkey, password, code, recovery, invite, request, sent, refused }
  enum Focus: Hashable { case name, email, password, code, link, note }

  private struct Entry: Decodable { let twoFactorRedirect: Bool? }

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
  var link = ""
  var note = ""
  private(set) var busy = false
  var problem: String?
  private(set) var answer = ""
  private(set) var waiting = false

  static func invitation(in text: String, server: ReaderServer = .hosted) -> String? {
    let text = text.trimmingCharacters(in: .whitespacesAndNewlines)
    guard let parts = URLComponents(string: text), parts.host != nil else {
      return text.count >= 20 && !text.contains(where: \.isWhitespace) ? text : nil
    }
    var query = URLComponents()
    query.percentEncodedQuery = parts.percentEncodedFragment
    guard let url = parts.url, server.contains(url) else { return nil }
    return query.queryItems?.first { $0.name == "invite" }?.value.flatMap { $0.isEmpty ? nil : $0 }
  }

  var ready: Bool {
    if waiting { return true }
    return switch step {
    case .passkey: true
    case .password: !email.trimmed.isEmpty && !password.isEmpty
    case .code, .recovery: !code.trimmed.isEmpty
    case .invite: !link.trimmed.isEmpty && !name.trimmed.isEmpty && !email.trimmed.isEmpty
    case .request: !name.trimmed.isEmpty && !email.trimmed.isEmpty
    case .sent, .refused: false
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
      case .invite:
        guard let invitation = Self.invitation(in: link, server: account.server) else {
          problem = "That isn’t a Marginalia invite link. Copy the whole link from your invitation."
          return false
        }
        guard password.utf16.count >= Self.shortest else {
          problem = "Use at least \(Self.shortest) characters in your password."
          return false
        }
        let _: Acknowledgement = try await account.auth(
          "/sign-up/email",
          ["email": email.trimmed, "password": password, "name": name.trimmed],
          headers: ["x-reader-invite": invitation])
        return await enter(account)
      case .request:
        answer = try await account.requestAccess(
          email: email.trimmed, name: name.trimmed, note: note.trimmed)
        step = .sent
        return false
      case .passkey, .sent, .refused: return false
      }
    }
  }

  func passkey(
    _ account: AccountReader,
    ask: (ASAuthorizationRequest) async throws -> ASAuthorizationResult
  ) async -> Bool {
    await run {
      let offer: PasskeyOffer = try await account.auth("/passkey/generate-authenticate-options")
      guard case .passkeyAssertion(let assertion) = try await ask(offer.signIn()) else {
        throw ReaderError.unreachable
      }
      let _: Acknowledgement = try await account.auth(
        "/passkey/verify-authentication", ["response": PasskeyOffer.answer(assertion)])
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
    } catch is CancellationError {
      return false
    } catch {
      problem = explain(error)
      return false
    }
  }

  private func explain(_ error: Error) -> String {
    guard let failure = error as? DoorFailure else {
      return error is ASAuthorizationError
        ? "Passkey sign-in didn’t finish. Try again or use your password."
        : error.plain
    }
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
    case .invite:
      switch failure.code {
      case "PASSWORD_TOO_LONG": return "This password is too long. Choose a shorter one."
      case "INVALID_EMAIL": return "Enter a valid email address."
      default:
        return failure.status == 403
          ? "This invitation can’t be used. Check that you’re using the invited email, or ask for a new link."
          : "Couldn’t create your account. Try again, or ask for a new invitation."
      }
    case .request, .sent, .refused: return ReaderError.unreachable.rawValue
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
            Problem("This address doesn’t serve /ios. Check the address or update your Marginalia web app.")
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
        ToolbarItem(placement: .cancellationAction) { Button("Close") { dismiss() } }
      }
      .onSubmit(next)
      .onChange(of: form.step) { _, step in
        focus =
          switch step {
          case .password: .email
          case .code, .recovery: .code
          case .invite: .link
          case .request: .name
          case .passkey, .sent, .refused: nil
          }
      }
      .onChange(of: form.problem) { _, problem in
        if let problem { AccessibilityNotification.Announcement(problem).post() }
      }
    }
    .tint(DeskColor.ink)
    .sheet(isPresented: $choosingServer) {
      ReaderServerPicker { server in
        guard account.select(server) else { return false }
        form = SignInForm()
        return true
      }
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
    case .invite: "Set up your reader"
    case .request, .sent: "Request access"
    case .refused: "No access right now"
    }
  }

  private var detail: String {
    switch form.step {
    case .passkey, .password:
      "Signing in syncs your library, reading position, notes and ratings with Marginalia. You can read on this device without an account."
    case .code: "Enter the code from your authenticator app."
    case .recovery: "Enter one of the recovery codes you saved. Each works once."
    case .invite:
      "Paste your invitation link and choose a password. Marginalia syncs your library, reading position, notes and ratings across devices."
    case .request:
      "Marginalia is a small, invite-only reader. Leave your details and the owner may send you an invite."
    case .sent: form.answer
    case .refused:
      "This account can’t open the reader. It may be turned off, or it was never approved. Ask the owner who invited you, or sign out to use a different account."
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
    case .invite:
      PaperField("Invite link") {
        TextField("", text: $form.link).keyboardType(.URL).plainInput()
          .focused($focus, equals: .link)
      }
      name
      email(.username)
      password(.newPassword)
      Text("Use at least \(SignInForm.shortest) characters.")
        .font(.footnote).foregroundStyle(DeskColor.pencil)
    case .request:
      name
      email(.emailAddress)
      PaperField("What you’d like to read with it (optional)") {
        TextField("", text: $form.note, axis: .vertical).lineLimit(3...6)
          .padding(.vertical, 12).focused($focus, equals: .note)
      }
    case .passkey, .sent, .refused: EmptyView()
    }
    if form.step == .password && account.server == .hosted {
      Text("Forgotten it? Use your passkey instead. Marginalia can’t reset a password yet.")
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
        if account.server == .hosted {
          primary("Continue with a passkey", symbol: "person.badge.key", action: passkey)
          link("Use email and password", .password)
        } else {
          primary("Use email and password") { form.step = .password }
        }
        link("I have an invite", .invite)
        link("Request access", .request)
      case .password:
        primary("Sign in", action: submit)
        link(account.server == .hosted ? "Use a passkey" : "Back to sign in", .passkey)
      case .code:
        primary("Verify and sign in", action: submit)
        link("Use a recovery code", .recovery)
        link("Back to sign in", .passkey)
      case .recovery:
        primary("Verify and sign in", action: submit)
        link("Use an authenticator code", .code)
        link("Back to sign in", .passkey)
      case .invite:
        primary("Create my account", action: submit)
        link("Back to sign in", .passkey)
      case .request:
        primary("Request access", action: submit)
        link("Back to sign in", .passkey)
      case .sent: link("Back to sign in", .passkey)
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
    case .link: focus = .name
    case .name: focus = .email
    case .email where form.step != .request: focus = .password
    case .email: focus = .note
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
