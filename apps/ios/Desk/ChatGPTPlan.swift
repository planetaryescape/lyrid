import AuthenticationServices
import SwiftUI

struct ChatGPTPlanSection: View {
  @Environment(AccountReader.self) private var account
  @Environment(\.webAuthenticationSession) private var browser
  @Environment(\.openURL) private var openURL
  @State private var problem: String?
  @State private var connecting = false
  @State private var welcome = false
  @State private var consent = false
  @State private var prior: PlanProfile?
  @State private var leaving = false
  @State private var removingSignedOut = false
  @State private var ahead = false
  @State private var job: Task<Void, Never>?

  private var plan: PlanSession { account.plan }
  private var busy: Bool { connecting || plan.changing }

  var body: some View {
    Section {
      if plan.locked {
        Text(PlanFailure.keychain.localizedDescription)
        Button("Try again") { plan.reload() }
      } else {
        if !plan.state.profiles.isEmpty { picker }
        if let profile = plan.active { connection(profile) }
        if plan.active == nil {
          signIn(
            plan.state.profiles.isEmpty ? "Continue with ChatGPT" : "Add a ChatGPT account", nil)
        } else if plan.active?.status != .limit {
          signIn("Add a ChatGPT account", nil)
        }
      }
      if connecting { ProgressView("Connecting…") }
      if let problem { Problem(problem) }
    } header: {
      Text("Use your ChatGPT plan")
    } footer: {
      Text(
        "Use an existing plan for Ask, Define and summaries on this device. If the connection fails, Marginalia can try an offline answer. Voice, search and library indexing use separate services."
      )
      .foregroundStyle(DeskColor.muted)
    }
    .task(id: plan.active?.status == .ready ? plan.active?.id : nil) {
      guard plan.active?.status == .ready else { return }
      problem = nil
      do { try await plan.loadModels() } catch {
        if !Task.isCancelled, plan.active?.status == .ready { problem = error.plain }
      }
    }
    .onChange(of: account.owner) { _, _ in
      job?.cancel()
      prior = nil
      problem = nil
      consent = false
      welcome = false
    }
    .onDisappear { if !plan.changing { job?.cancel() } }
    .question("Use your ChatGPT plan?", isPresented: $consent) {
      Button("Continue with ChatGPT") { connect(prior) }
      Button("Cancel", role: .cancel) { prior = nil }
    } message: {
      Text(
        "When you ask for help, Marginalia sends OpenAI your question, relevant text, notes and previous turns. Your connection stays in the Keychain on this device. You can disconnect at any time."
      )
    }
    .question("You’re using your ChatGPT plan", isPresented: $welcome) {
      Button("Got it") {}
      Button("Manage usage") { openURL(PlanSession.usage) }
    } message: {
      Text(
        "Eligible reading requests now count toward your ChatGPT plan. You can manage usage in ChatGPT settings."
      )
    }
    .question("Disconnect ChatGPT?", isPresented: $leaving) {
      Button("Sign out") { disconnect(remove: false) }
      Button("Remove account", role: .destructive) { disconnect(remove: true) }
      Button("Cancel", role: .cancel) {}
    } message: {
      Text(
        "Signing out keeps this account in the list. Removing it forgets the connection too. Your other connected services can answer new questions."
      )
    }
    .question("Remove ChatGPT account?", isPresented: $removingSignedOut) {
      Button("Remove account", role: .destructive) { disconnect(remove: true) }
      Button("Cancel", role: .cancel) {}
    } message: {
      Text(
        "This forgets the saved account on this device. You can connect ChatGPT again later."
      )
    }
    .question("Use your plan as you read?", isPresented: $ahead) {
      Button("Allow") { change { $0.prepare = true } }
      Button("Cancel", role: .cancel) {}
    } message: {
      Text(
        "Marginalia will send OpenAI nearby passages, up to three related notes and excerpts at the end of a piece. Suggestions and closing questions count toward your plan even if you don’t open them."
      )
    }
  }

  private var picker: some View {
    Picker(
      "Account",
      selection: Binding(
        get: { plan.active?.id ?? "" },
        set: { value in
          problem = nil
          do { try plan.select(value.isEmpty ? nil : value) } catch { problem = error.plain }
        }
      )
    ) {
      Text("Other reading services").tag("")
      ForEach(plan.state.profiles) { profile in
        let same = plan.state.profiles.filter { $0.label == profile.label }.count
        Text(profile.label + (same > 1 ? " · " + profile.id.suffix(5) : "")).tag(profile.id)
      }
    }.followsTheme().disabled(busy)
  }

  @ViewBuilder private func connection(_ profile: PlanProfile) -> some View {
    switch profile.status {
    case .ready:
      Text(account.deviceAnswers ? "Paused while using this device only" : "Using ChatGPT plan")
      if !plan.models.isEmpty {
        let first = PlanModel.choices(plan.models, preferred: nil).first
        Picker(
          "Reading model",
          selection: Binding(
            get: {
              plan.models.contains(where: { $0.id == profile.preferred })
                ? profile.preferred ?? "" : ""
            },
            set: { name in change { $0.preferred = name.isEmpty ? nil : name } }
          )
        ) {
          Text("Auto · " + (first?.display_name ?? "Available models")).tag("")
          ForEach(plan.models) { item in Text(item.display_name).tag(item.id) }
        }.followsTheme().disabled(busy || account.deviceAnswers)
      } else if problem != nil {
        Button("Check available models") {
          run { try await plan.loadModels() }
        }.disabled(busy)
      }
      Toggle(
        "Use plan for margin suggestions",
        isOn: Binding(
          get: { profile.prepare },
          set: { on in
            if on { ahead = true } else { change { $0.prepare = false } }
          }
        )
      ).disabled(busy || account.deviceAnswers)
    case .limit:
      Text(PlanFailure.limit.localizedDescription)
      Button("Manage usage") { openURL(PlanSession.usage) }.buttonStyle(DeskButton(primary: true))
      Button("Try again") { change { $0.status = .ready } }.disabled(busy)
    case .ineligible:
      Text(PlanFailure.ineligible.localizedDescription)
    case .signedOut:
      signIn("Continue with ChatGPT", profile)
    case .configuration, .permission, .reconnect:
      if let issue = profile.status.issue { Text(issue.localizedDescription) }
      signIn(profile.status == .permission ? "Allow plan usage" : "Continue with ChatGPT", profile)
    }
    if profile.status != .limit { Link("Manage usage", destination: PlanSession.usage) }
    if profile.status == .signedOut {
      Button("Remove account", role: .destructive) { removingSignedOut = true }
        .foregroundStyle(DeskColor.loud).disabled(busy)
    } else {
      Button("Disconnect ChatGPT", role: .destructive) { leaving = true }
        .foregroundStyle(DeskColor.loud).disabled(busy)
    }
  }

  private func signIn(_ title: String, _ profile: PlanProfile?) -> some View {
    Button(title) {
      prior = profile
      consent = true
    }.disabled(busy)
  }

  private func change(_ work: (inout PlanProfile) -> Void) {
    do {
      try plan.edit(work)
      problem = nil
    } catch { problem = error.plain }
  }

  private func connect(_ previous: PlanProfile?) {
    let id = plan.generation
    run {
      let listener = ChatGPTCallback()
      defer { listener.close() }
      let redirect = try await listener.open()
      try Task.checkCancellation()
      welcome = try await plan.connect(redirect: redirect, previous: previous, session: id) { url in
        try await browser.authenticate(
          using: url, callback: .customScheme(ChatGPTCallback.scheme), additionalHeaderFields: [:])
      }
    }
  }

  private func disconnect(remove: Bool) {
    run {
      if try await !plan.disconnect(remove: remove) {
        problem =
          "Signed out here. ChatGPT couldn’t confirm the change. Disconnect Marginalia in ChatGPT settings too."
      }
    }
  }

  private func run(_ work: @escaping @MainActor () async throws -> Void) {
    guard !busy else { return }
    connecting = true
    problem = nil
    job = Task {
      defer {
        connecting = false
        prior = nil
      }
      do { try await work() } catch let error as ASWebAuthenticationSessionError
        where error.code == .canceledLogin
      {} catch is CancellationError {} catch { problem = error.plain }
    }
  }
}
