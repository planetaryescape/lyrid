import AVFoundation
import SwiftUI

struct SpeechServices: Decodable {
  struct Connection: Decodable {
    struct Endpoint: Decodable {
      let baseUrl: String
      let model: String
      let voice: String
    }
    let provider: String
    let config: Endpoint?
    let last4: String
  }
  let providers: [String]
  let bases: [String]
  let saved: [Connection]

  var choices: [String] {
    ["xai", "deepgram", "compatible"].filter { id in
      providers.contains(id) || saved.contains { $0.provider == id }
    }
  }

  static func name(_ provider: String) -> String {
    switch provider {
    case "xai": "Grok Voice"
    case "deepgram": "Deepgram"
    default: "OpenAI-compatible"
    }
  }
}

@MainActor @Observable final class VoiceServices {
  private var loadedFor: String?
  private(set) var list: SpeechServices?
  private(set) var problem: String?
  private(set) var busy = false

  func load(_ account: AccountReader) async {
    problem = nil
    if loadedFor != account.owner { list = nil }
    loadedFor = nil
    guard let owner = account.owner else { return }
    do {
      let next: SpeechServices = try await account.query("speechConnections:list")
      if !Task.isCancelled, account.owner == owner {
        list = next
        loadedFor = owner
      }
    } catch {
      if !Task.isCancelled, account.owner == owner {
        list = nil
        problem = error.told("Couldn’t check your voice services. Try again.")
      }
    }
  }

  func connect(
    _ provider: String, key: String, base: String, model: String, voice: String,
    account: AccountReader
  ) async throws -> Data {
    guard !busy, let owner = account.owner, owner == loadedFor,
      list?.providers.contains(provider) == true, !key.trimmed.isEmpty
    else {
      throw ReaderError.login
    }
    busy = true
    defer { busy = false }
    var request: [String: Any] = [
      "provider": provider, "key": key.trimmed, "allowProcessing": true,
    ]
    if provider == "compatible" {
      guard list?.bases.contains(base) == true, !model.trimmed.isEmpty, !voice.trimmed.isEmpty
      else {
        throw Refusal(reason: "Choose a service and enter both the model and voice IDs.")
      }
      request["config"] = ["baseUrl": base, "model": model.trimmed, "voice": voice.trimmed]
    }
    let data: Data = try await account.invoke("action", "speechConnections:connect", request)
    guard owner == account.owner else { throw CancellationError() }
    await load(account)
    return data
  }

  func remove(_ provider: String, _ account: AccountReader) async throws {
    guard !busy, let owner = account.owner, owner == loadedFor,
      list?.saved.contains(where: { $0.provider == provider }) == true
    else { throw ReaderError.login }
    busy = true
    defer { busy = false }
    try await account.send("speechConnections:remove", ["provider": provider])
    guard owner == account.owner else { throw CancellationError() }
    await load(account)
  }
}

struct VoiceServiceForm: View {
  let services: VoiceServices
  let provider: String
  let changed: () async -> Void
  @Environment(AccountReader.self) private var account
  @Environment(Narrator.self) private var player
  @State private var key = ""
  @State private var base = ""
  @State private var model = ""
  @State private var voice = ""
  @State private var approval = false
  @State private var removing = false
  @State private var result: String?
  @State private var sample: SpokenClip?
  @State private var visible = false
  @State private var ticket = UUID()

  private var name: String { SpeechServices.name(provider) }
  private var saved: SpeechServices.Connection? {
    services.list?.saved.first { $0.provider == provider }
  }
  private var compatible: Bool { provider == "compatible" }
  private var recipient: String { compatible ? base : provider == "xai" ? "xAI" : name }
  private var complete: Bool {
    !key.trimmed.isEmpty
      && (!compatible || !base.isEmpty && !model.trimmed.isEmpty && !voice.trimmed.isEmpty)
  }

  var body: some View {
    PaperForm {
      if let saved {
        Section {
          LabeledContent("Key ending in", value: saved.last4)
          if let config = saved.config {
            LabeledContent("Service", value: config.baseUrl)
            LabeledContent("Model", value: config.model)
            LabeledContent("Voice", value: config.voice)
          }
          Button("Disconnect", role: .destructive) { removing = true }
            .foregroundStyle(DeskColor.loud)
        }
      }
      if let list = services.list, list.providers.contains(provider) {
        Section {
          if compatible {
            Picker("Service", selection: $base) {
              ForEach(list.bases, id: \.self) { Text($0).tag($0) }
            }.followsTheme()
            TextField("Model ID", text: $model, prompt: .quiet("Model ID"))
            TextField("Voice ID", text: $voice, prompt: .quiet("Voice ID"))
          }
          SecureField(
            saved == nil ? "API key" : "New API key", text: $key,
            prompt: .quiet(saved == nil ? "API key" : "New API key")
          )
            .privacySensitive()
          Button(saved == nil ? "Connect and play sample" : "Replace key and play sample") {
            approval = true
          }.disabled(!complete)
        } footer: {
          Text(
            "Connecting sends a sample to \(recipient). Your service may charge for the sample and for passages you listen to, including up to four clips ahead."
          )
          .foregroundStyle(DeskColor.muted)
        }
        .autocorrectionDisabled().textInputAutocapitalization(.never)
      }
      if services.busy { ProgressView("Updating voice service…") }
      if let result {
        if result.hasPrefix("Connected") || result == "Disconnected." {
          Text(result).foregroundStyle(DeskColor.pencil)
        } else {
          Problem(result)
        }
      }
      if sample != nil { Button("Stop sample") { stop() } }
    }
    .disabled(services.busy)
    .navigationTitle(name).navigationBarTitleDisplayMode(.inline)
    .question("Share text with \(recipient)?", isPresented: $approval) {
      Button("Allow and connect") { submit(connect: true) }
      Button("Cancel", role: .cancel) {}
    } message: {
      Text(
        "Marginalia encrypts your key in your account. \(recipient) receives a sample now. When you listen, it receives the passage and up to four clips ahead. Your service may charge for both. Disconnect here to stop future requests."
      )
    }
    .question("Disconnect \(name)?", isPresented: $removing) {
      Button("Disconnect", role: .destructive) { submit(connect: false) }
      Button("Cancel", role: .cancel) {}
    } message: {
      Text("Marginalia will remove this key from your account. Your device voices will still work.")
    }
    .onAppear {
      visible = true
      let config = saved?.config
      base =
        (services.list?.bases.contains(config?.baseUrl ?? "") == true ? config?.baseUrl : nil)
        ?? services.list?.bases.first ?? ""
      model = config?.model ?? ""
      voice = config?.voice ?? ""
    }
    .onDisappear {
      visible = false; key = ""; stop()
    }
    .onChange(of: account.owner) { _, _ in
      approval = false
      removing = false
      key = ""
      base = ""
      model = ""
      voice = ""
      result = nil
      stop()
    }
    .onChange(of: player.playing) { _, playing in if playing { stop() } }
    .onReceive(
      NotificationCenter.default.publisher(for: AVAudioSession.interruptionNotification).receive(
        on: DispatchQueue.main)
    ) { _ in stop() }
    .onReceive(
      NotificationCenter.default.publisher(for: AVAudioSession.routeChangeNotification).receive(
        on: DispatchQueue.main)
    ) { event in
      if event.userInfo?[AVAudioSessionRouteChangeReasonKey] as? UInt
        == AVAudioSession.RouteChangeReason.oldDeviceUnavailable.rawValue
      {
        stop()
      }
    }
  }

  private func stop() {
    ticket = UUID()
    sample?.stop()
    sample = nil
  }

  private func submit(connect: Bool) {
    guard !services.busy, let owner = account.owner, !connect || complete else { return }
    stop()
    let attempt = ticket
    result = nil
    Task {
      do {
        let bytes: Data?
        if connect {
          bytes = try await services.connect(
            provider, key: key, base: base, model: model, voice: voice, account: account)
        } else {
          try await services.remove(provider, account)
          bytes = nil
        }
        key = ""
        guard account.owner == owner else { return }
        await changed()
        guard visible, account.owner == owner else { return }
        result = connect ? "Connected. Choose a voice in Account voice." : "Disconnected."
        guard let bytes, ticket == attempt else { return }
        if player.playing { player.pause() }
        do {
          let sound = SpokenClip(bytes)
          sound.ended = { finished in
            guard ticket == attempt else { return }
            stop()
            if !finished { result = "Connected. The sample stopped. Try it in Account voice." }
          }
          sample = sound
          try await sound.play()
        } catch {
          guard ticket == attempt else { return }
          stop()
          result = "Connected. The sample couldn’t play. Try it in Account voice."
        }
      } catch {
        guard account.owner == owner, visible else { return }
        result = error.told("Couldn’t update this connection. Check the service and try again.")
      }
    }
  }
}
