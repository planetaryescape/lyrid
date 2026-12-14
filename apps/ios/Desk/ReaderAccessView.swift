import SwiftUI

struct ReaderAccessView: View {
  @Environment(AccountReader.self) private var account
  @State private var model = ReaderAccess()
  @State private var blocking: ReaderAccess.Person?
  @State private var revoking: ReaderAccess.Invite?
  @State private var declining: ReaderAccess.Request?
  @State private var copied = false

  var body: some View {
    PaperForm {
      if let link = model.link { invitation(link) }
      if let problem = model.problem { Section { Problem(problem) } }
      if let failure = model.failure {
        Section {
          if model.forbidden {
            Problem(failure)
          } else {
            RetryRow(message: failure) { Task { await model.load(account) } }
          }
        }
      }
      if model.loaded {
        requests
        invites
        people
      } else if account.owner == nil {
        SignedOutBlank("Sign in to manage readers")
      } else if model.failure == nil {
        ProgressView("Loading…")
      }
    }
    .navigationTitle("Readers").navigationBarTitleDisplayMode(.inline)
    .disabled(model.busy)
    .task(id: account.owner) { await model.follow(account) }
    .refreshable { await model.load(account) }
    .onChange(of: model.link) { copied = false }
    .question(
      "Disable \(blocking?.email ?? "this reader")?",
      isPresented: shows($blocking), presenting: blocking
    ) { person in
      Button("Disable", role: .destructive) {
        Task { await model.allow(false, person, account) }
      }
      Button("Cancel", role: .cancel) {}
    } message: { _ in
      Text("They’re signed out everywhere until you enable them again.")
    }
    .question(
      "Revoke the invite for \(revoking?.email ?? "this person")?",
      isPresented: shows($revoking), presenting: revoking
    ) { invite in
      Button("Revoke", role: .destructive) { Task { await model.revoke(invite, account) } }
      Button("Cancel", role: .cancel) {}
    } message: { _ in
      Text("Their link stops working, and the request goes back to the list.")
    }
    .question(
      "Decline the request from \(declining?.email ?? "this person")?",
      isPresented: shows($declining), presenting: declining
    ) { request in
      Button("Decline", role: .destructive) { Task { await model.decline(request, account) } }
      Button("Cancel", role: .cancel) {}
    }
  }

  private func shows<Item>(_ item: Binding<Item?>) -> Binding<Bool> {
    Binding(get: { item.wrappedValue != nil }, set: { if !$0 { item.wrappedValue = nil } })
  }

  private func invitation(_ link: ReaderAccess.Link) -> some View {
    Section {
      Text(link.url.absoluteString).font(.system(.callout, design: .monospaced))
        .textSelection(.enabled).accessibilityLabel("Invite link")
      Button(copied ? "Copied" : "Copy link", systemImage: copied ? "checkmark" : "doc.on.doc") {
        UIPasteboard.general.url = link.url
        Feedback.shared.tap()
        copied = true
      }
      ShareLink("Share link", item: link.url)
      Button("Done") { model.link = nil }
    } header: {
      Text("Invite link for \(link.email)")
    } footer: {
      Text(
        "Copy it now. It isn’t shown again. If it’s lost, revoke the invite and approve the request again."
      ).foregroundStyle(DeskColor.muted)
    }
  }

  private var requests: some View {
    Section {
      if model.pending.isEmpty { Text("No one is waiting.").foregroundStyle(DeskColor.pencil) }
      ForEach(model.pending) { request in
        VStack(alignment: .leading, spacing: 6) {
          Text(request.name)
          Text(request.email).font(.footnote).foregroundStyle(DeskColor.pencil)
          if let note = request.note, !note.trimmed.isEmpty {
            Text(note).font(.subheadline).foregroundStyle(DeskColor.soft)
          }
          Text("Asked \(ReaderAccess.day(request.createdAt))").font(.footnote)
            .foregroundStyle(DeskColor.muted)
          HStack(spacing: 10) {
            Button("Approve") {
              Feedback.shared.tap()
              Task { await model.approve(request, account) }
            }
            .buttonStyle(DeskButton(primary: true))
            .accessibilityLabel("Approve \(request.name)")
            Button("Decline") { declining = request }.buttonStyle(DeskButton())
              .accessibilityLabel("Decline \(request.name)")
          }.padding(.top, 6)
        }.padding(.vertical, 6)
      }
      if !model.recent.isEmpty {
        DisclosureGroup("Decided") {
          ForEach(model.recent) { request in
            Text(request.decision).font(.footnote).foregroundStyle(DeskColor.pencil)
          }
        }
      }
    } header: {
      Text(model.pending.isEmpty ? "Requests" : "Requests · \(model.pending.count) waiting")
    } footer: {
      Text(
        "Approve a request to create a one-time invite link, valid for 7 days. Send it to the person yourself. It’s shown only once."
      ).foregroundStyle(DeskColor.muted)
    }
  }

  private var invites: some View {
    Section("Unused invites") {
      if model.invites.isEmpty { Text("None open.").foregroundStyle(DeskColor.pencil) }
      ForEach(model.invites) { invite in
        row(invite.email, invite.detail()) {
          Button("Revoke") { revoking = invite }
            .accessibilityLabel("Revoke the invite for \(invite.email)")
        }
      }
    }
  }

  private var people: some View {
    Section("Readers") {
      if model.people.isEmpty { Text("Only you so far.").foregroundStyle(DeskColor.pencil) }
      ForEach(model.people) { person in
        row(person.title, (person.title == person.email ? "" : person.email + "\n") + person.detail)
        {
          if !person.deleting {
            Button(person.active ? "Disable" : "Enable") {
              if person.active {
                blocking = person
              } else {
                Task { await model.allow(true, person, account) }
              }
            }.accessibilityLabel("\(person.active ? "Disable" : "Enable") \(person.email)")
          }
        }
      }
    }
  }

  private func row<Action: View>(
    _ title: String, _ detail: String, @ViewBuilder action: () -> Action
  ) -> some View {
    HStack {
      VStack(alignment: .leading, spacing: 4) {
        Text(title)
        Text(detail).font(.footnote).foregroundStyle(DeskColor.pencil)
      }
      Spacer(minLength: 12)
      action().buttonStyle(DeskLink())
    }
  }
}
