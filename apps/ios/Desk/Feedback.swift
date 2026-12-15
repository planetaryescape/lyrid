import AudioToolbox
import SwiftUI
import UIKit

@MainActor @Observable final class Feedback {
  static let shared = Feedback()

  var haptics: Bool { didSet { store.set(haptics, forKey: "touchHaptics") } }
  var sound: Bool { didSet { store.set(sound, forKey: "touchSound") } }
  @ObservationIgnored private let store: UserDefaults
  @ObservationIgnored var still: () -> Bool = { UIAccessibility.isReduceMotionEnabled }
  @ObservationIgnored var buzz: () -> Void = {
    UIImpactFeedbackGenerator(style: .light).impactOccurred()
  }
  @ObservationIgnored var click: () -> Void = { TapSound.play() }

  init(store: UserDefaults = .standard) {
    self.store = store
    haptics = store.object(forKey: "touchHaptics") as? Bool ?? true
    sound = store.bool(forKey: "touchSound")
  }

  func tap() {
    guard !still() else { return }
    if haptics { buzz() }
    if sound { click() }
  }
}

enum TapSound {
  static let rate = 44_100

  @MainActor private static let id: SystemSoundID? = {
    let file = FileManager.default.temporaryDirectory.appending(path: "tap.wav")
    var made: SystemSoundID = 0
    guard (try? wave().write(to: file, options: .atomic)) != nil,
      AudioServicesCreateSystemSoundID(file as CFURL, &made) == kAudioServicesNoError
    else { return nil }
    return made
  }()

  @MainActor static func play() {
    if let id { AudioServicesPlaySystemSound(id) }
  }

  static func wave() -> Data {
    let (loud, quiet, fade) = (0.012, 0.0001, 0.045)
    let samples = (0..<rate / 20).map { index -> Int16 in
      let time = Double(index) / Double(rate)
      let gain = loud * pow(quiet / loud, min(1, time / fade))
      return Int16(sin(2 * .pi * 680 * time) * gain * Double(Int16.max))
    }
    let size = UInt32(samples.count * 2)
    var data = Data()
    func add<Number: FixedWidthInteger>(_ number: Number) {
      withUnsafeBytes(of: number.littleEndian) { data.append(contentsOf: $0) }
    }
    data.append(contentsOf: "RIFF".utf8)
    add(size + 36)
    data.append(contentsOf: "WAVEfmt ".utf8)
    add(UInt32(16))
    add(UInt16(1))
    add(UInt16(1))
    add(UInt32(rate))
    add(UInt32(rate * 2))
    add(UInt16(2))
    add(UInt16(16))
    data.append(contentsOf: "data".utf8)
    add(size)
    samples.forEach { add($0) }
    return data
  }
}

struct FeedbackSection: View {
  @State private var feedback = Feedback.shared
  @State private var tested = false
  @Environment(\.accessibilityReduceMotion) private var reduceMotion

  var body: some View {
    Section {
      Toggle("Haptics", isOn: $feedback.haptics)
      Toggle("Soft tap sounds", isOn: $feedback.sound)
      Button("Test feedback") {
        feedback.tap()
        tested = true
      }.disabled(!feedback.haptics && !feedback.sound)
      if !feedback.haptics && !feedback.sound {
        Text("Turn on Haptics or Soft tap sounds to test.")
          .font(.footnote).foregroundStyle(DeskColor.muted)
      } else if tested {
        Text(
          reduceMotion
            ? "Touch feedback stays off while Reduce Motion is enabled."
            : "If you didn’t feel a tap, check Sounds & Haptics in your device settings, or try soft tap sounds."
        ).font(.footnote).foregroundStyle(DeskColor.muted)
      }
    } header: {
      Text("Touch feedback")
    } footer: {
      Text(
        "A brief response to your main actions, on this device only. There is none while Reduce Motion is on."
      ).foregroundStyle(DeskColor.muted)
    }
  }
}
