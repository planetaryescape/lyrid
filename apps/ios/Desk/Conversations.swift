import Foundation
import Observation

@MainActor @Observable final class Conversations {
  struct Live: Equatable {
    var preview = AnswerPreview()
    var text: String { preview.text }
    var model: String?
    var modelName: String?
    var working = true
    var blocked = false
    var problem: String?
    var history = [AnswerThread.Turn]()
  }

  private(set) var live = [String: Live]()
  @ObservationIgnored private var jobs = [String: Task<Void, Never>]()

  func working(_ id: String) -> Bool { live[id]?.working == true }

  func begin(
    _ thread: AnswerThread, history: [AnswerThread.Turn] = [], in story: Story,
    library: Library, account: AccountReader, options: AnswerOptions = AnswerOptions()
  ) {
    jobs[thread.id]?.cancel()
    live[thread.id] = Live(history: history)
    let id = thread.id
    if history.count > thread.turns.count, var asking = library.thread(id, in: story.id) {
      asking.asked = history.last?.content
      library.put(asking, in: story.id)
    }
    let owner = account.owner
    let request = thread.request(story, history: history, options: options)
    let registration = account.plan.active?.id
    let plan =
      account.canUsePlan(story) && !thread.onDevice
      && (thread.localOnly != true
        || registration != nil && registration == thread.planRegistration)
    let ask: (() async throws -> String)? =
      plan
      ? { [weak self] in
        guard account.owner == owner, registration == account.plan.active?.id,
          account.canUsePlan(story)
        else {
          throw CancellationError()
        }
        return try await account.plan.answer(
          instructions: Insights.instructions,
          input: thread.planPrompt(story, history: history, options: options)
        ) { fragment, model in
          guard !Task.isCancelled, owner == account.owner else { return }
          self?.live[id]?.preview.append(fragment)
          self?.live[id]?.model = model.id
          self?.live[id]?.modelName = "ChatGPT plan"
        }
      }
      : !account.plan.inUse && account.canAnswer(story) && !thread.onDevice
        && thread.localOnly != true
        ? { [weak self] in
          guard account.owner == owner else { throw CancellationError() }
          return try await account.stream("companion:respond", request) {
            if !Task.isCancelled, owner == account.owner { self?.hear($0, id) }
          }
        } : nil
    let device: (() async throws -> String)? =
      OfflineModels.shared.available && thread.allowsDevice(for: history)
      ? { [weak self] in
        if self?.live[id]?.preview.blocked == true { throw AnswerSafety.stopped }
        if self?.live[id]?.preview.received == true { throw PlanFailure.interrupted }
        self?.live[id]?.preview = AnswerPreview()
        self?.live[id]?.model = nil
        self?.live[id]?.modelName = nil
        return try await thread.onDevice(story, history: history)
      } : nil
    jobs[id] = Task { [weak self] in
      do {
        try AnswerSafety.checkQuestion(
          history.last(where: { !$0.answers })?.content ?? thread.question)
        let reply = try await Companion.answer(
          deviceOnly: account.deviceAnswers, cloud: ask, device: device)
        try Task.checkCancellation()
        guard let self, account.owner == owner else { return }
        if self.live[id]?.preview.blocked == true { throw AnswerSafety.stopped }
        var done = library.thread(id, in: story.id) ?? thread
        done.turns = history + [.answer(reply.text)]
        if done.asked == history.last?.content { done.asked = nil }
        done.model = reply.onDevice ? nil : self.live[id]?.model
        done.modelName = reply.onDevice ? nil : self.live[id]?.modelName
        done.onDevice = reply.onDevice
        if reply.onDevice || plan {
          done.planRegistration = reply.onDevice ? nil : registration
          done.localOnly = true
          done.remoteID = nil
        }
        done.dirty = done.kept && done.localOnly != true
        library.put(done, in: story.id)
        self.live[id] = nil
      } catch {
        guard let self, !Task.isCancelled, owner == account.owner else { return }
        let blocked = error is AnswerSafety || self.live[id]?.preview.blocked == true
        if blocked {
          self.live[id]?.history = thread.turns
          self.live[id]?.blocked = true
        }
        self.live[id]?.working = false
        self.live[id]?.preview = AnswerPreview()
        self.live[id]?.problem = blocked ? AnswerSafety.message : error.plain
      }
    }
  }

  func stop(_ id: String) {
    guard live[id]?.working == true else { return }
    jobs[id]?.cancel()
    live[id]?.working = false
    live[id]?.problem = "Stopped."
  }

  func stopAll() {
    for id in live.keys { stop(id) }
  }

  func forget(_ id: String) {
    jobs[id]?.cancel()
    live[id] = nil
  }

  private func hear(_ progress: ReplyProgress, _ id: String) {
    guard live[id]?.working == true else { return }
    if let model = progress.model {
      live[id]?.model = model
      live[id]?.modelName = progress.modelName
    }
    if let text = progress.text { live[id]?.preview.append(text) }
  }
}

extension Library {
  func thread(_ id: String, in story: UUID) -> AnswerThread? {
    stories.first { $0.id == story }?.threads?.first { $0.id == id }
  }

  func put(_ thread: AnswerThread, in story: UUID) {
    guard let index = stories.firstIndex(where: { $0.id == story }) else { return }
    stories[index].put(thread)
    save()
  }
}
