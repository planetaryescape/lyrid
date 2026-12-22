# The on-screen keyboard opens over the article menu

Status: open. Found 2026-12-22 on a new iPhone 17 Pro simulator with iOS 27.0 and no hardware keyboard. Not checked on a real iPhone.

Open an article and tap **Article options**. The on-screen keyboard opens with the menu and covers its lower part. **Delete article…** is then below the fold, and the menu must be scrolled to reach it.

The likely cause is `KeyHost` in `Keys.swift`. It becomes the first responder to receive single-key shortcuts, also when no keyboard is connected.

## Done when

- The keyboard does not open with the menu on an iPhone without a hardware keyboard.
- Single-key shortcuts still work on an iPad with a keyboard, also when the keyboard is connected after the article opens.
