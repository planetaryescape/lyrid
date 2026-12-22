import SwiftUI

struct ReaderAccessView: View {
  @Environment(AccountReader.self) private var account
  @State private var model = ReaderAccess()
  @State private var blocking: ReaderAccess.Person?

  var body: some View {
    PaperForm {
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
  }

  private func shows<Item>(_ item: Binding<Item?>) -> Binding<Bool> {
    Binding(get: { item.wrappedValue != nil }, set: { if !$0 { item.wrappedValue = nil } })
  }

  private var people: some View {
    Section {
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
    } header: {
      Text("Readers")
    } footer: {
      Text(
        "Anyone can create an account from the sign-in screen. Disable an account to sign it out everywhere."
      ).foregroundStyle(DeskColor.muted)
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
