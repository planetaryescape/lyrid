# Crash reports may lack names for calls inside the local reading library

On 15 December 2026, Xcode reported the same upload warning for builds 18 and 19. The archive lacks the dSYM for the arm64 CLiteRTLM binary with UUID `2F172573-B5C1-33D1-BAE6-98042C91E5AC`. The app and both extensions have their own dSYMs. The app’s binary and dSYM have the same UUID.

[The Swift package](https://github.com/google-ai-edge/LiteRT-LM/blob/5a1cfa11ddc9c46c81a9641224ab4204c1ae8f83/Package.swift#L38-L42) downloads [the 0.20.1 framework](https://github.com/google-ai-edge/LiteRT-LM/releases/tag/v0.20.1). The downloaded archive has no matching dSYM. The framework binary has no DWARF sections.

Check for [symbols from the publisher](https://developer.apple.com/documentation/xcode/adding-identifiable-symbol-names-to-a-crash-report) on the next upgrade. Compare the binary and dSYM with `xcrun dwarfdump --uuid`. Only include a file if the UUID and architecture match. Check the upload log and keep the signed archive for crash reports.
