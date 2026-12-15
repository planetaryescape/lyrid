# Starting and stopping audio can delay the controls on iOS

On 15 December 2026, Xcode 27.2 warned about audio session calls on the main thread. The iPhone 17 Pro simulator ran iOS 27.0 and Marginalia build 19. [NarratorTests](../../apps/ios/Tests/AccountSpeechTests.swift) and the [account voice test](../../apps/ios/Journeys/DeeperJourneys.swift) passed. I saw no freeze.

[Narrator](../../apps/ios/Desk/Narrator.swift) and [SpokenClip](../../apps/ios/Desk/VoiceSamples.swift) change the shared audio session on the main actor. Test a physical phone with headphones and another app playing audio. Measure the time between tapping Play and the first sound. Pause while a clip loads. Switch voices, stop, then immediately start a different article. Verify the other app resumes only when Marginalia releases the session.

Check [Apple’s audio session API](https://developer.apple.com/documentation/avfaudio/avaudiosession) before changing this code. The iOS 27.2 SDK lists asynchronous activation and deactivation from iOS 27. Keep the iOS 26 path working. A late completion must never restart a paused article or stop a newer one.
