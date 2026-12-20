# Crash reports may lack names for calls inside the local reading library

On 15 December 2026, Xcode reported the same upload warning for builds 18 and 19. TestFlight 1.1 build 28 logged the same warning on 17 December. The archive lacks the dSYM for the arm64 CLiteRTLM binary with UUID `2F172573-B5C1-33D1-BAE6-98042C91E5AC`. The app and both extensions have their own dSYMs. The app’s binary and dSYM have the same UUID.

[The Swift package](https://github.com/google-ai-edge/LiteRT-LM/blob/5a1cfa11ddc9c46c81a9641224ab4204c1ae8f83/Package.swift#L38-L42) downloads [the 0.20.1 framework](https://github.com/google-ai-edge/LiteRT-LM/releases/tag/v0.20.1). The downloaded archive has no matching dSYM. The framework binary has no DWARF sections.

On 20 December I checked the [0.21.0 iOS archive](https://github.com/google-ai-edge/LiteRT-LM/releases/tag/v0.21.0) against the checksum in [Google’s Swift package](https://github.com/google-ai-edge/LiteRT-LM/blob/v0.21.0/Package.swift#L39-L43). Neither slice contains a dSYM or a privacy manifest. The arm64 device binary has UUID `C6C2B214-0A5C-3787-8595-D89565C72757` and no DWARF sections. It still imports file metadata functions. The [upstream issue](https://github.com/google-ai-edge/LiteRT-LM/issues/3863#issuecomment-6152659300) is closed. Keep the [build step](../../apps/ios/project.yml) for the current version and recheck the required reasons before upgrading.

Check for [symbols from the publisher](https://developer.apple.com/documentation/xcode/adding-identifiable-symbol-names-to-a-crash-report) on the next upgrade. Compare the binary and dSYM with `xcrun dwarfdump --uuid`. Only include a file if the UUID and architecture match. Check the upload log and keep the signed archive for crash reports.
