---
name: reuse-established-input-guarantees
subject: Validation, parsing and normalization in changed code
requirement: Use the existing schema, parser or platform API for guarantees it
  already provides. Pass the refined result inward. Do not repeat the same check
  or normalization downstream, or hand-code a second parser for the same
  guarantee. Keep additional checks when they enforce a distinct policy,
  preserve a required error, prevent data loss or protect a new trust boundary.
applicability: A TypeScript annotation alone does not establish runtime
  validation. Recheck when the input can have changed or the earlier guarantee
  no longer holds.
purpose: Keep policy visible and prevent duplicate checks from drifting apart.
---
