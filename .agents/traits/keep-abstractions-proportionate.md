---
name: keep-abstractions-proportionate
subject: New helpers, wrappers and generalized interfaces
requirement: Prefer the simplest implementation that serves current callers.
  Inline one-use helpers that only rename a straightforward expression or
  forward arguments unchanged. Remove speculative options and generic branches
  without a current use. Keep a single-use abstraction when it isolates policy,
  a resource lifetime, a real boundary or a complex step that is clearer in
  isolation.
purpose: Keep behavior easy to follow and limit unnecessary public surface.
---
