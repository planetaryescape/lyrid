# Guest text preparation

This is only the text-preparation part of P10. It does not create a Story, assign
an ID, save anything, read the clipboard or connect to a foreground route.
There is no account choice, link detection, HTML extraction or telemetry export.

## Ownership

- `apps/ios/Effect/GuestTextPreparation.swift` is a pure Foundation function.
- `LyridGuestTextPreparation.swift` and its Objective-C declaration expose only
  `prepareText(title, text)` to the Effect host.
- `apps/ios/src/intake/GuestTextPreparation.ts` owns the private input/output
  contract and finite errors.
- `NativeGuestTextPreparation.ts` is the platform adapter. Its Layer is not
  provided by `main.ts` and has no current foreground caller.

The operation accepts a redacted title/text draft and returns redacted prepared
title/paragraphs. Only the adapter unwraps private values. Native failures and
invalid responses become finite errors without preserving their payloads or
causes. A missing module fails explicitly rather than changing text rules.

## Swift behavior

The reference is `Desk/ArticleDraft.swift:43–48`, `Desk/Library.swift:76–79`
and the `String.trimmed` extension in `Desk/SignIn.swift`.

1. Trim the entire body with Foundation `.whitespacesAndNewlines`.
2. Split with `.components(separatedBy: .newlines)`.
3. Trim each part with `.whitespaces` and discard empty parts.
4. Reject a body with no remaining paragraphs, even when it has a title.
5. Trim the supplied title with `.whitespacesAndNewlines`.
6. When that title is empty, use the first 65 Swift `Character` values of the
   first paragraph, without an ellipsis or another trimming pass.

Interior whitespace and text order remain unchanged. A supplied title is not
limited to 65 characters. Text that resembles a URL or HTML remains plain text.

The helper scans Unicode scalars once after the whole-body trim. It records the
first and last non-whitespace scalar between Foundation newline scalars and
copies only nonempty paragraph spans. Scalar-view slices preserve exact bytes
even when a boundary falls inside a grapheme. There are no intermediate arrays
of blank components or separately trimmed strings.

This changes allocation behavior only. It adds no size limits, paragraph caps,
refusals or truncation. The input and required output still occupy memory, so
this is not a total memory bound.

## Why Foundation

The pinned dependency is React Native 0.88.1 with
`hermes-compiler@260318099.0.5`. On this Mac its `hermesc -version` reports HBC 99,
but trying to execute a `typeof Intl.Segmenter` probe fails with
`hermesc does not support -exec`.

This compiler check does not establish the iOS runtime's Segmenter support.
Node's implementation is not evidence for Hermes, and even another Unicode
segmenter would not establish Foundation parity. No `Intl` dependency, polyfill
or handwritten grapheme splitter was introduced. Foundation owns the exact
trimming sets, newline splitting and Swift character prefix through the narrow
native helper.

## Synthetic verification

From `apps/ios`, with Node 24 first on PATH:

```sh
GUEST_TEXT_FOUNDATION=1 bun run test test/GuestTextPreparation.test.ts
bun run typecheck
```

The opt-in test extracts the actual split function, trimming extension and
preparation statements from the Swift reference sources. It compiles those
expressions into a Foundation reference executable, separately compiles the new
pure helper, and compares the exact UTF-8 bytes of titles and paragraphs for
112 synthetic drafts through the TypeScript adapter.
It fails if the source fragments cannot be found.

Cases cover CRLF and every Foundation newline, Unicode whitespace, empty input,
interior whitespace, BOM/zero-width-space behavior, and 64/65/66-character
boundaries with combining accents, emoji modifiers/ZWJ sequences, flags,
keycaps, an Indic conjunct and decomposed Hangul. Further cases place combining
marks and whitespace on both sides of every newline form, mix separators, and
include modest newline-heavy input and a long combining sequence. Temporary
compiler files and module caches are removed in a `finally` block.

Without the opt-in flag, portable tests still cover the adapter contract,
redaction, empty results, malformed replies and unavailable/failed native calls.
They do not prove Foundation behavior. Neither mode builds an iOS application or
tests the React Native bridge in a running app. That integration remains
unverified and is not P10 acceptance.
