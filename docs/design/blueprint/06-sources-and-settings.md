# 06: Sources and settings

Sources, Account and Readers are where the reader sets things up and then leaves them alone (D-DES-012). They move from the main navigation to the avatar menu (D-DES-024, D-DES-025, Q4) and share one form pattern (principle 8). Their behaviour is unchanged: feeds, OPML import, Readwise Reader, sign-in methods, provider keys, API tokens, touch feedback and reader approval.

## The avatar menu

The avatar sits at the right of the header. Its menu is a raised surface:

```
 reader…                       Owner
 Readwise synced 12 min ago · 1 feed
 ───────────────────────────────────
 Sources
 Readers                    2 waiting      ← owner only; count only when non-zero
 Settings
 ───────────────────────────────────
 Theme   Auto Paper Sepia Snow Dusk Night Ink   ← swatches, live (D-DES-065)
 ───────────────────────────────────
 Install app
 Keyboard shortcuts                 ?
 About Marginalia                          ← includes the source link (D-DES-022)
 ───────────────────────────────────
 Sign out
```

- The status line is the only place source health shows day to day ([02](02-design-concept.md#the-systems-own-state)).
- When a source has failed, a small `--danger` dot sits on the avatar, and the status line reads what failed in one sentence.
- Routes: `/account`, `/account/reading`, `/account/services`, `/account/device`, `/feeds` and `/readers`. These pages stay inside the desk frame (D-DES-008). In the header, a settings page shows as "Settings · Sources" so the reader knows where they are.

## One form pattern

Every settings page is one column, 680 px wide, made of **sections**:

```
 Sources

 Readwise Reader                                                     ● Synced 12 min ago
 Imports your Inbox, Later and Shortlist. Archive in Reader marks articles as read here.
 [ Readwise access token            ]   Connect
 Details ▸                                                  ← counts, phases, skip reasons

 ─────────────────────────────────────────────────────────────────────────────────────

 Feeds                                                                  Check now
 [ https://example.com/feed.xml     ]   Add            or  import an OPML file
 example.com          https://example.com/feed.xml       fetched today     Pause · Remove
```

A section is:

1. A heading in `--type-heading` with an optional status at the right: a dot plus a short phrase, with the dot coloured only for "in progress" (`--ink-muted`, gently pulsing, and static under reduced motion) or "failed" (`--danger`).
2. One sentence on what it does, in `--type-ui` `--ink-soft`.
3. Its controls.
4. Optional "Details ▸" for technical detail. Document counts, sync phases and skip reasons move here from the surface ("0 documents checked · 0 newly imported · 0 skipped…").

Sections are separated by a hairline and 48 px of space. There are no cards around sections.

Controls come in one set, replacing today's seven button styles ([01](01-current-state.md#controls-have-no-shared-language)):

| Role | Look | Examples |
|---|---|---|
| Primary (one per section at most) | Solid ink, page-coloured text, 6 px radius | Connect, Add, Add a passkey |
| Quiet | Ink-soft text on `--surface`, 6 px radius | Check now (today's "Poll now"), Sync now, Pause |
| Text action | Ink text, `--pencil-rule` underline | "import an OPML file", Details |
| Destructive | Quiet button reading "Remove", then confirm in place ("Remove this feed? Remove · Keep") | Remove feed, Remove passkey, Delete account |
| Field | 1 px `--reader-border-strong`, 6 px radius, `--type-ui` | Token, feed URL, password |

The bare "×" glyph disappears; every remove says Remove. Status pills ("Active") become meta text, and only a paused or failing feed says anything.

## Sources

- **Order:** Readwise Reader, then Feeds, then Sending from other apps (API tokens, today on Account). All three are ways articles arrive.
- **OPML import** is a text action beside the feed field, not a dashed drop zone. Dropping a file anywhere on the page still works.
- **Feed rows** follow the shared row pattern: name, URL in meta, "fetched today", and Pause · Remove as quiet actions on hover, focus and touch.

## Account, Reading, AI and voices, This device

This replaces the single Account page (22 December 2026). Every settings page shows the same menu: a column at the left from 1024 px, and a wrapped row above the title on smaller screens. Sources and Readers are in the menu too.

- **Account:** who is signed in with Sign out, then Signing in (passkeys, password, authenticator codes), then Delete my account. The owner does not see the last one. Each password form asks for the current password itself.
- **Reading:** the Look, Text and Answers controls that Aa shows in an article, then Bible reading.
- **AI and voices:** AI providers and models, then Reading aloud.
- **This device:** Offline reading, then Touch feedback.

## Readers (owner only)

Requests first ("2 waiting"), each with Approve as primary and Decline as quiet. Approved readers follow as rows with Disable as the destructive pattern. Invite links copy with a "Copied" mark in place.

## Done when (settings)

- Sources, Settings and Readers are reachable from the avatar menu and gone from the main navigation, and old URLs still work.
- Only the five control roles above appear on these pages, in all six themes.
- A failing Readwise sync shows a dot on the avatar and one sentence in the menu. Healthy sources show nothing beyond the status line.
- The design gate in [02](02-design-concept.md#the-design-gate) passes for journey 5 ("Add where my reading comes from").
