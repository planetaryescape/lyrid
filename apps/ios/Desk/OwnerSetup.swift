import AuthenticationServices
import SwiftUI

@MainActor @Observable final class OwnerSteps {
  enum Step: String, Decodable {
    case guest = "not-owner"
    case available, security, library, complete
  }

  private struct Status: Decodable { let step: Step }

  private(set) var step: Step?
  private(set) var failure: String?
  private(set) var busy = false
  private(set) var problem: String?

  func load(_ account: AccountReader) async {
    guard let owner = account.owner else { return }
    do {
      let status: Status = try await account.query("ownerSetup:status")
      guard account.owner == owner, !Task.isCancelled else { return }
      step = status.step
      failure = nil
    } catch {
      if account.owner == owner, !Task.isCancelled {
        failure = error.blocking("Couldn’t open owner setup.")
      }
    }
  }

  func trouble(_ error: Error) { problem = error.plain }

  func begin(_ account: AccountReader) async {
    await move(
      "ownerSetup:begin", "Couldn’t open setup. Try again. Your existing account is unchanged.",
      account)
  }

  func reviewed(_ account: AccountReader) async {
    await move(
      "ownerSetup:reviewSecurity", "Couldn’t save this step. Your account is safe. Try again.",
      account)
  }

  func finish(_ account: AccountReader) async -> Bool {
    await move(
      "ownerSetup:finish", "Couldn’t finish setup. Your progress is saved. Try again.", account)
  }

  @discardableResult private func move(
    _ path: String, _ fallback: String, _ account: AccountReader
  ) async -> Bool {
    guard !busy, let owner = account.owner else { return false }
    busy = true
    problem = nil
    defer { busy = false }
    do {
      try await account.send(path, [:])
      await load(account)
      return account.owner == owner
    } catch {
      if account.owner == owner { problem = (error as? Refusal)?.reason ?? fallback }
      return false
    }
  }
}

struct OwnerSetup: View {
  @Environment(AccountReader.self) private var account
  @Environment(\.authorizationController) private var authorization
  @Environment(\.openURL) private var openURL
  @Environment(\.dismiss) private var dismiss
  @State private var steps = OwnerSteps()
  @State private var methods = SignInMethods()
  @State private var sources = false
  @State private var adding = false
  @State private var choosing = false
  @State private var upload: BookUpload?
  @State private var waiting: BookUpload?
  @State private var signingIn = false

  var body: some View {
    ScrollView {
      VStack(alignment: .leading, spacing: 16) {
        switch steps.step {
        case _ where account.owner == nil: SignedOutBlank("Sign in to finish setup")
        case nil:
          if let failure = steps.failure {
            RetryRow(message: failure) { Task { await steps.load(account) } }
          } else {
            ProgressView("Opening owner setup…")
          }
        case .guest: guest
        case .available: available
        case .security: security
        case .library: library
        case .complete: complete
        }
        if let problem = steps.problem ?? methods.problem { Problem(problem) }
      }
      .disabled(steps.busy || methods.busy)
      .frame(maxWidth: 560, alignment: .leading).padding(24).frame(maxWidth: .infinity)
    }
    .onPaper().foregroundStyle(DeskColor.ink)
    .navigationTitle("Owner setup").navigationBarTitleDisplayMode(.inline)
    .task(id: account.owner) { await steps.load(account) }
    .navigationDestination(isPresented: $sources) { FeedSources() }
    .sheet(isPresented: $adding) { ImportView() }
    .fileImporter(isPresented: $choosing, allowedContentTypes: [.pdf, .epub]) { result in
      do { upload = BookUpload(file: try result.get()) } catch { steps.trouble(error) }
    }
    .sheet(
      isPresented: $signingIn,
      onDismiss: {
        if account.owner != nil { upload = waiting }
        waiting = nil
      }
    ) { SignIn() }
    .sheet(item: $upload) { file in
      BookUploadSheet(
        upload: file,
        open: { story in
          upload = nil
          DeskDoor.shared.errand = .story(story.id)
        },
        signIn: {
          waiting = file
          upload = nil
          signingIn = true
        },
        choose: {
          upload = nil
          choosing = true
        })
    }
  }

  @ViewBuilder private var guest: some View {
    top("This setup is for the reader owner")
    text("Your account already has its own library. You don’t need to claim this reader.")
  }

  @ViewBuilder private var available: some View {
    top("Finish making this reader yours")
    text(
      "Your owner account already exists. Review your sign-in options and choose how to start your library. Nothing here resets your account or existing reading."
    )
    Button("Continue setup") { Task { await steps.begin(account) } }
      .buttonStyle(DeskButton(primary: true))
  }

  @ViewBuilder private var security: some View {
    if account.server.supportsNativePasskey() {
      passkeySetup
    } else {
      top("Make the next visit easier", step: "Step 2 of 3 · Signing in")
      text(
        "Keep your password in your password manager. You can also add a passkey in Safari and use it to sign in on this device."
      )
      Button("Add a passkey in the browser", systemImage: "safari") {
        openURL(account.server.root.appending(path: "account"))
      }
      .buttonStyle(DeskButton())
      Button("Continue") { Task { await steps.reviewed(account) } }
        .buttonStyle(DeskButton(primary: true))
    }
  }

  @ViewBuilder private var passkeySetup: some View {
    top("Make the next visit easier", step: "Step 2 of 3 · Signing in")
    text(
      "Use this device or your password manager to create a passkey for this reader. Passkeys are specific to this reader’s address."
    )
    text(
      "Keep the password you chose in your password manager. It’s your fallback if you lose access to a passkey. There’s no email password reset."
    )
    Button(methods.notice == nil ? "Add a passkey" : "Continue") {
      Task {
        if methods.notice == nil {
          await methods.add(account) { try await authorization.performRequest($0) }
        }
        if methods.notice != nil { await steps.reviewed(account) }
      }
    }
    .buttonStyle(DeskButton(primary: true))
    Button("Not now, continue with my password") { Task { await steps.reviewed(account) } }
      .buttonStyle(DeskLink())
  }

  @ViewBuilder private var library: some View {
    top("Bring something to read", step: "Step 3 of 3 · Your library")
    text(
      "Start with a library you already have, a link, or a PDF or EPUB. You can read without connecting reading services. Integrations can wait."
    )
    Button("Import from Readwise Reader") { finish { sources = true } }
      .buttonStyle(DeskButton(primary: true))
    Button("Add an article") { finish { adding = true } }.buttonStyle(DeskButton())
    Button("Add a PDF or EPUB") { finish { choosing = true } }.buttonStyle(DeskButton())
    Button("Start empty") { finish { dismiss() } }.buttonStyle(DeskLink())
    text("Already have a library here? These choices won’t replace it.")
  }

  @ViewBuilder private var complete: some View {
    top("Your reader is ready")
    text(
      "You’re the owner. Add reading whenever you like, and see who has an account from Readers in Settings. Connecting reading services is optional."
    )
    Button("Done") { dismiss() }.buttonStyle(DeskButton(primary: true))
    NavigationLink("Manage readers") { ReaderAccessView() }.buttonStyle(DeskLink())
    NavigationLink("Manage sign-in options") { SigningIn() }.buttonStyle(DeskLink())
  }

  private func finish(_ next: @escaping () -> Void) {
    Task { if await steps.finish(account) { next() } }
  }

  @ViewBuilder private func top(_ title: String, step: String? = nil) -> some View {
    if let step {
      Text(step).font(.footnote).foregroundStyle(DeskColor.muted)
    }
    Text(title).font(.system(.title, design: .serif))
      .fixedSize(horizontal: false, vertical: true).accessibilityAddTraits(.isHeader)
  }

  private func text(_ words: String) -> some View {
    Text(words).font(.subheadline).foregroundStyle(DeskColor.soft)
      .fixedSize(horizontal: false, vertical: true)
  }
}
