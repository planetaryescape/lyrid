import AuthenticationServices
import CoreImage.CIFilterBuiltins
import SwiftUI

@MainActor @Observable final class SignInMethods {
  struct Key: Decodable, Identifiable, Equatable {
    let id: String
    let name: String?
    var title: String { name.flatMap { $0.isEmpty ? nil : $0 } ?? "Reader passkey" }
  }

  struct Authenticator: Decodable, Equatable {
    let totpURI: String
    let backupCodes: [String]
    var secret: String? {
      URLComponents(string: totpURI)?.queryItems?.first { $0.name == "secret" }?.value
    }
  }

  private struct Session: Decodable {
    struct User: Decodable {
      let email: String?
      let twoFactorEnabled: Bool?
    }
    let user: User
  }

  private(set) var keys = [Key]()
  private(set) var email = ""
  private(set) var codesOn = false
  private(set) var loaded = false
  private(set) var failure: String?
  private(set) var busy = false
  var setup: Authenticator?
  var problem: String?
  private(set) var stale = false
  var notice: String?

  func load(_ account: AccountReader) async {
    failure = nil
    do {
      let session: Session? = try await account.auth("/get-session")
      guard let session else { throw ReaderError.login }
      keys = try await account.auth("/passkey/list-user-passkeys")
      email = session.user.email ?? ""
      codesOn = session.user.twoFactorEnabled == true
      loaded = true
    } catch { if !Task.isCancelled { failure = error.blocking("Couldn’t load your sign-in methods.") } }
  }

  func add(
    _ account: AccountReader,
    ask: (ASAuthorizationRequest) async throws -> ASAuthorizationResult
  ) async {
    await run("Passkey setup didn’t finish. Try again.") {
      let offer: PasskeyOffer = try await account.auth("/passkey/generate-register-options")
      guard case .passkeyRegistration(let made) = try await ask(offer.enrol()) else {
        throw ReaderError.unreachable
      }
      let name = UIDevice.current.model + " passkey"
      let _: Acknowledgement = try await account.auth(
        "/passkey/verify-registration", ["response": PasskeyOffer.answer(made), "name": name])
      notice = "Passkey added. Next time, choose Continue with a passkey."
      await load(account)
    }
  }

  func remove(_ key: Key, _ account: AccountReader) async {
    await run("Couldn’t remove this passkey.") {
      let _: Acknowledgement = try await account.auth("/passkey/delete-passkey", ["id": key.id])
      keys.removeAll { $0.id == key.id }
    }
  }

  func startCodes(password: String, _ account: AccountReader) async {
    await run("Couldn’t start setup. Check your password.") {
      setup = try await account.auth("/two-factor/enable", ["password": password])
    }
  }

  func verify(code: String, _ account: AccountReader) async -> Bool {
    await run("That code wasn’t accepted. Try the next one.") {
      let _: Acknowledgement = try await account.auth("/two-factor/verify-totp", ["code": code])
      setup = nil
      codesOn = true
      notice = "Authenticator codes are on."
    }
  }

  func stopCodes(password: String, _ account: AccountReader) async -> Bool {
    await run("Couldn’t turn off codes. Check your password.") {
      let _: Acknowledgement = try await account.auth(
        "/two-factor/disable", ["password": password])
      codesOn = false
      notice = "Authenticator codes are off."
    }
  }

  func leave(_ account: AccountReader) async {
    await run("Couldn’t sign out. Try again.") { try await account.signOut() }
  }

  func change(from old: String, to new: String, _ account: AccountReader) async -> Bool {
    await run("Couldn’t change your password. Check the current one.") {
      let _: Acknowledgement = try await account.auth(
        "/change-password",
        ["currentPassword": old, "newPassword": new, "revokeOtherSessions": true])
      notice = "Password changed. Other devices are signed out."
    }
  }

  @discardableResult private func run(_ failure: String, _ work: () async throws -> Void) async
    -> Bool
  {
    guard !busy else { return false }
    busy = true
    problem = nil
    stale = false
    notice = nil
    defer { busy = false }
    do {
      try await work()
      return true
    } catch let error as ASAuthorizationError where error.code == .canceled {
      return false
    } catch {
      let refusal = error as? DoorFailure
      stale = refusal?.stale == true
      problem =
        refusal?.stale == true
        ? "For your security, sign in again before you add a passkey."
        : refusal?.limited == true
          ? "Too many attempts. Wait a minute and try again."
          : error is ReaderError ? error.plain : failure
      return false
    }
  }
}

struct SigningIn: View {
  @Environment(AccountReader.self) private var account
  @Environment(\.authorizationController) private var authorization
  @Environment(\.openURL) private var openURL
  @Environment(\.scenePhase) private var phase
  @State private var methods = SignInMethods()
  @State private var removing: SignInMethods.Key?

  var body: some View {
    PaperForm {
      if let notice = methods.notice {
        Section { Text(notice).foregroundStyle(DeskColor.soft) }
      }
      if let problem = methods.problem {
        Section {
          Problem(problem)
          if methods.stale {
            Button("Sign out now") { Task { await methods.leave(account) } }
          }
        }
      }
      if methods.loaded {
        passkeys
        codes
        Section {
          NavigationLink("Change password") { ChangePassword(methods: methods) }
        } header: {
          Text("Password")
        } footer: {
          Text("Use your password when a passkey isn’t available.").foregroundStyle(DeskColor.muted)
        }
      } else if let failure = methods.failure {
        Section { RetryRow(message: failure) { Task { await methods.load(account) } } }
      } else {
        ProgressView("Loading…")
      }
    }
    .navigationTitle("Signing in")
    .disabled(methods.busy)
    .task { await methods.load(account) }
    .onChange(of: phase) { _, now in
      if now == .active, !methods.busy { Task { await methods.load(account) } }
    }
    .question(
      "Remove \(removing?.title ?? "this passkey")?",
      isPresented: Binding(get: { removing != nil }, set: { if !$0 { removing = nil } }),
      presenting: removing
    ) { key in
      Button("Remove", role: .destructive) { Task { await methods.remove(key, account) } }
      Button("Cancel", role: .cancel) {}
    } message: { _ in
      Text("You can still use your password.")
    }
  }

  private var passkeys: some View {
    Section {
      ForEach(methods.keys) { key in
        HStack {
          Label(key.title, systemImage: "person.badge.key")
          Spacer()
          Button("Remove") { removing = key }.buttonStyle(.borderless)
            .foregroundStyle(DeskColor.pencil).accessibilityLabel("Remove \(key.title)")
        }
      }
      if account.server.supportsNativePasskey() {
        Button("Add a passkey", systemImage: "plus") {
          Task {
            await methods.add(account) { try await authorization.performRequest($0) }
          }
        }
      } else {
        Button("Add a passkey in the browser", systemImage: "safari") {
          openURL(account.server.root.appending(path: "account"))
        }
      }
    } header: {
      Text("Passkeys")
    } footer: {
      Text(
        account.server.supportsNativePasskey()
          ? "Sign in with Face ID or Touch ID. You stay signed in between visits."
          : "Passkeys for your own server are added in Safari, then used to sign in here with Face ID or Touch ID."
      ).foregroundStyle(DeskColor.muted)
    }
  }

  private var codes: some View {
    Section {
      NavigationLink {
        AuthenticatorCodes(methods: methods)
      } label: {
        LabeledContent("Authenticator codes", value: methods.codesOn ? "On" : "Off")
      }
    } footer: {
      Text("An extra check when you sign in with your password. Passkeys don’t need it.")
        .foregroundStyle(DeskColor.muted)
    }
  }
}

struct AuthenticatorCodes: View {
  @Environment(AccountReader.self) private var account
  @Environment(\.dismiss) private var dismiss
  @Environment(\.openURL) private var openURL
  let methods: SignInMethods
  @State private var password = ""
  @State private var code = ""
  @State private var saved = false

  var body: some View {
    PaperForm {
      if let problem = methods.problem { Section { Problem(problem) } }
      if let setup = methods.setup {
        pairing(setup)
        recovery(setup)
        Section {
          TextField("Six-digit code", text: $code, prompt: .quiet("Six-digit code")).keyboardType(
            .numberPad
          )
          .textContentType(.oneTimeCode)
          Button("Turn on codes") {
            Task { if await methods.verify(code: code.trimmed, account) { dismiss() } }
          }.disabled(code.trimmed.isEmpty || !saved)
        } header: {
          Text("Check that it works")
        } footer: {
          Text("Save your recovery codes, then type the code your authenticator shows.")
            .foregroundStyle(DeskColor.muted)
        }
      } else {
        Section {
          SecureField("Current password", text: $password, prompt: .quiet("Current password"))
            .textContentType(.password)
          if methods.codesOn {
            Button("Turn off codes", role: .destructive) {
              Task {
                if await methods.stopCodes(password: password, account) { dismiss() }
                password = ""
              }
            }
            .foregroundStyle(DeskColor.loud)
            .disabled(password.isEmpty)
          } else {
            Button("Set up codes") {
              Task {
                await methods.startCodes(password: password, account)
                password = ""
              }
            }.disabled(password.isEmpty)
          }
        } footer: {
          Text("Confirm your password first.").foregroundStyle(DeskColor.muted)
        }
      }
    }
    .navigationTitle("Authenticator codes")
    .disabled(methods.busy)
    .onDisappear {
      methods.setup = nil
      methods.problem = nil
    }
  }

  private func pairing(_ setup: SignInMethods.Authenticator) -> some View {
    Section {
      if let url = URL(string: setup.totpURI) {
        Button("Open in my authenticator app", systemImage: "arrow.up.forward.app") {
          openURL(url)
        }
      }
      if let secret = setup.secret {
        Button("Copy the setup key", systemImage: "doc.on.doc") {
          UIPasteboard.general.setItems(
            [[UIPasteboard.typeAutomatic: secret]],
            options: [.localOnly: true, .expirationDate: Date.now.addingTimeInterval(120)])
        }
      }
      if let image = Self.square(setup.totpURI) {
        DisclosureGroup("Scan with another device") {
          Image(decorative: image, scale: 1).interpolation(.none).resizable()
            .frame(width: 180, height: 180).padding(16)
            .background(.white, in: .rect(cornerRadius: 6)).frame(maxWidth: .infinity)
            .accessibilityElement().accessibilityLabel("Authenticator setup code")
        }
      }
    } header: {
      Text("Add Lyrid to your authenticator")
    }
  }

  private func recovery(_ setup: SignInMethods.Authenticator) -> some View {
    Section {
      Text(setup.backupCodes.joined(separator: "\n")).font(.system(.body, design: .monospaced))
        .textSelection(.enabled)
      ShareLink("Save the codes", item: setup.backupCodes.joined(separator: "\n"))
      Toggle("I’ve saved my recovery codes", isOn: $saved)
    } header: {
      Text("Recovery codes")
    } footer: {
      Text("Keep these in your password manager. Each works once if you lose your authenticator.")
        .foregroundStyle(DeskColor.muted)
    }
  }

  private static func square(_ text: String) -> CGImage? {
    let filter = CIFilter.qrCodeGenerator()
    filter.message = Data(text.utf8)
    guard let image = filter.outputImage else { return nil }
    return CIContext().createCGImage(image, from: image.extent)
  }
}

struct ChangePassword: View {
  @Environment(AccountReader.self) private var account
  @Environment(\.dismiss) private var dismiss
  let methods: SignInMethods
  @State private var current = ""
  @State private var next = ""

  var body: some View {
    PaperForm {
      if let problem = methods.problem { Section { Problem(problem) } }
      Section {
        TextField("", text: .constant(methods.email)).textContentType(.username).disabled(true)
          .accessibilityLabel("Account")
        SecureField("Current password", text: $current, prompt: .quiet("Current password"))
          .textContentType(.password)
        SecureField("New password", text: $next, prompt: .quiet("New password")).textContentType(
          .newPassword)
        Button("Change password") {
          Task { if await methods.change(from: current, to: next, account) { dismiss() } }
        }.disabled(current.isEmpty || next.utf16.count < SignInForm.shortest)
      } footer: {
        Text(
          "Use at least \(SignInForm.shortest) characters. This signs out your other devices."
        ).foregroundStyle(DeskColor.muted)
      }
    }
    .navigationTitle("Change password")
    .disabled(methods.busy)
    .onDisappear { methods.problem = nil }
  }
}
