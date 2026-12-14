import AuthenticationServices
import SwiftUI

struct ChatGPTPlan: Decodable {
  struct Limit: Decodable {
    let message: String
    let until: Double
    func reached(_ now: Date = .now) -> Bool { until / 1000 > now.timeIntervalSince1970 }
  }
  struct Connection: Decodable {
    let email: String?
    let status: String
    let message: String?
    let limit: Limit?
  }
  struct Start: Decodable { let url: URL }
  struct Finish: Decodable { let status: String }
  struct Ending: Decodable { let revoked: Bool }
  let signIn: String
  let connection: Connection?

  static let usage = URL(string: "https://chatgpt.com/settings/usage")!

  static func problem(_ status: String) -> String? {
    switch status {
    case "connected": nil
    case "plan_disabled":
      "ChatGPT is connected, but it didn’t allow Marginalia to use your plan. Choose Allow plan usage to try again."
    case "denied": "ChatGPT sign-in was cancelled."
    case "different_account":
      "That’s a different ChatGPT account. Disconnect the current one first."
    case "expired": "That sign-in took too long. Try again."
    case "unavailable": "Your account can’t use a ChatGPT plan here yet."
    default: "Couldn’t connect ChatGPT. Try again."
    }
  }
}

struct ChatGPTPlanSection: View {
  @Environment(AccountReader.self) private var account
  @Environment(\.webAuthenticationSession) private var browser
  @State private var plan: ChatGPTPlan?
  @State private var unavailable = false
  @State private var busy = false
  @State private var leaving = false
  @State private var problem: String?
  @State private var welcome = false
  let changed: () async -> Void

  var body: some View {
    Group {
      if let plan {
        Section {
          if let connection = plan.connection {
            connected(connection)
          } else {
            signIn("Continue with ChatGPT")
          }
          if busy { ProgressView("Connecting to ChatGPT…") }
          if let problem { Text(problem).foregroundStyle(DeskColor.pencil) }
        } header: {
          Text("Use your ChatGPT plan")
        } footer: {
          Text(
            "OpenAI models use your ChatGPT plan first, then your API keys. Search and account voices still need a key."
          ).foregroundStyle(DeskColor.muted)
        }
      } else if unavailable {
        Section("ChatGPT plan") {
          if let problem { Text(problem).foregroundStyle(DeskColor.pencil) }
          Text("Couldn’t check your ChatGPT plan.").foregroundStyle(DeskColor.pencil)
          Button("Try again") { Task { await load() } }
        }
      }
    }
    .task(id: account.owner) { await load() }
    .question("You’re using your ChatGPT plan", isPresented: $welcome) {
      Button("Got it") {}
      Link("Manage usage", destination: ChatGPTPlan.usage)
    } message: {
      Text(
        "OpenAI models in Marginalia now use your ChatGPT plan. You can manage usage in ChatGPT settings."
      )
    }
  }

  @ViewBuilder private func connected(_ connection: ChatGPTPlan.Connection) -> some View {
    switch connection.status {
    case "connected":
      LabeledContent("Using ChatGPT plan", value: connection.email ?? "Connected")
      if let limit = connection.limit, limit.reached() {
        Text(limit.message + " OpenAI models use your API keys for now.")
          .foregroundStyle(DeskColor.pencil)
      }
    case "plan_disabled":
      if let message = connection.message { Text(message) }
      signIn("Allow plan usage", consent: true)
    default:
      if let message = connection.message { Text(message) }
      signIn("Continue with ChatGPT")
    }
    Link("Manage usage", destination: ChatGPTPlan.usage)
    Button("Disconnect ChatGPT", role: .destructive) { leaving = true }.disabled(busy)
      .question(
        "Disconnect your ChatGPT plan?", isPresented: $leaving
      ) {
        Button("Disconnect", role: .destructive) { disconnect() }
        Button("Cancel", role: .cancel) {}
      } message: {
        Text("OpenAI models use your API keys until you connect again.")
      }
  }

  private func signIn(_ title: String, consent: Bool = false) -> some View {
    Button(title) { connect(consent: consent) }.disabled(busy)
  }

  private func load() async {
    guard account.owner != nil else {
      plan = nil
      unavailable = false
      return
    }
    do {
      plan = try await account.query("chatgpt:connection")
      unavailable = false
    } catch {
      guard !Task.isCancelled else { return }
      plan = nil
      unavailable = true
    }
  }

  private func connect(consent: Bool) {
    let first = plan?.connection == nil
    run("Couldn’t connect ChatGPT. Try again.") {
      let listener = plan?.signIn == "app" ? ChatGPTCallback() : nil
      defer { listener?.close() }
      var request: [String: Any] = ["consent": consent]
      if let listener { request["callback"] = try await listener.open().absoluteString }
      let start: ChatGPTPlan.Start = try await account.invoke("action", "chatgpt:start", request)
      let reply = try await browser.authenticate(
        using: start.url,
        callback: listener == nil
          ? .https(host: AccountReader.root.host() ?? "", path: ChatGPTCallback.page)
          : .customScheme(ChatGPTCallback.scheme),
        additionalHeaderFields: [:])
      let finish: ChatGPTPlan.Finish = try await account.invoke(
        "action", "chatgpt:complete", ChatGPTCallback.completion(reply))
      problem = ChatGPTPlan.problem(finish.status)
      welcome = first && finish.status == "connected"
    }
  }

  private func disconnect() {
    run("Couldn’t disconnect ChatGPT. Try again.") {
      let result: ChatGPTPlan.Ending = try await account.invoke("action", "chatgpt:disconnect", [:])
      if !result.revoked {
        problem =
          "Disconnected here, but ChatGPT didn’t confirm it. Disconnect Marginalia in ChatGPT settings too."
      }
    }
  }

  private func run(_ failure: String, _ work: @escaping @MainActor () async throws -> Void) {
    guard !busy else { return }
    busy = true
    problem = nil
    Task {
      defer { busy = false }
      do { try await work() } catch let error as ASWebAuthenticationSessionError
        where error.code == .canceledLogin
      {
        return
      } catch { problem = failure }
      await load()
      await changed()
    }
  }
}
