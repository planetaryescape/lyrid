# Web design conventions

This records the shipped visual system. It is the reference for new screens; change it in the same commit as the code it describes. The concept behind it is in `docs/design/blueprint/02-design-concept.md`. Home is an operating surface; article pages are reading surfaces.

## Layout

All primary destinations live under `src/app/(desk)`. Its layout owns the viewport-height frame, shared header, theme and mobile navigation. Content scrolls in the middle region; the header does not disappear. The desk fits one screen at the tested sizes; collection pages may be longer. The reader is a separate route outside that frame, with its own toolbar and a configurable text measure.

Align desk pages to a maximum width of `1180px`, with `20px` horizontal padding on small screens and `40px` from the medium breakpoint. Settings pages (Sources, Account, Readers) use `SettingsPage`: one 680px column, a "Settings · Page" eyebrow, sections separated by a hairline and 48px, not cards.

## Type

Newsreader (`font-serif`) is for print and headings: article text, the desk question, room titles, article titles in rows. DM Sans (`font-sans`) is for controls, meta, margin notes and reasons. JetBrains Mono is for keycaps only. Literata and Atkinson Hyperlegible are reader options, and decorative drop caps are reader settings. Fonts are self-hosted by `next/font` and exposed as `--font-*` variables.

There are no `--type-*` tokens. Sizes are set in place and should match their neighbours: desk title `text-[clamp(2.5rem,6vw,4.5rem)]` light; pick title 24px, 30px from `lg`; section heading 22px; controls 14.5px; meta 13.5px; labels 11.5px uppercase with `0.08em` tracking. Article body size, measure and leading are reader settings.

## Colour

The source of truth is `src/app/globals.css`. Each reader theme (paper, night, sepia, snow, dusk, ink) sets the `--reader-*` values on `html[data-reader-theme=…]`, which outranks the package's attribute-only selectors in `@planetaryescape/reader/reader.css`. Components use these names, not raw colours.

| Token | Use |
| --- | --- |
| `--reader-bg`, `--reader-surface`, `--reader-chip` | Page, raised content and quiet control or hover backgrounds |
| `--ink` (`--reader-fg`), `--ink-soft`, `--ink-muted` | Print and chrome text, secondary text, meta |
| `--reader-border`, `--reader-border-strong` | Hairlines and control boundaries |
| `--reader-focus` | Neutral visible keyboard focus |
| `--pencil`, `--pencil-rule` | Lyrid's voice (margin notes, reasons, answers) and its rules and connectors |
| `--pen`, `--highlighter` | The reader's chosen colours: their own marks only |
| `--kind-*` | Margin-note kind dots, lightened in the dark themes |
| `--danger` | A failure dot and the confirming half of a destructive action |

The colour rule is that colour belongs to a hand. Ink is the author and the chrome, pencil is Lyrid, and the reader's pen and highlighter colours appear only on the reader's own marks: highlights, underlines, the margin tick beside them, their rating and love. Nothing else is pen-coloured, links included. Each theme sets `color-scheme` on `<html>`, and `src/app/theme-contrast.test.ts` checks 4.5:1 contrast across all six themes for `--pencil` on `--reader-bg`, margin kind colours and `--reader-muted` on `--reader-bg` and `--reader-surface`, and `--danger` on `--reader-bg`, `--reader-surface`, and `--reader-chip`. `globals.css` also defines `@media (forced-colors: active)` overrides and standard `scrollbar-width`/`scrollbar-color` rules.

Controls floating over the page use `.reader-float` with dedicated light and dark surface tokens (`--float-active-bg`, `--float-active-fg`, `--float-chip-bg`): an ink pill on light themes, a raised surface on dark ones.

## Control roles

### Reader and answer panes

At widths of 1024px and above, the article and companion answer use separate columns with independent scrolling. Below 1024px, an answer occupies a full-width protected-focus pane with a clear **Back to passage** action. Preserve the reader's chosen font and size, with minimum body sizes of 18px on desktop and 16px on phones. Keep short annotations in the margin. The shared page-level pane owner flushes Notes before a pane switch; a failed save leaves the draft in place. Track the visible body block as the reading anchor through reflow. Comparison may temporarily yield the pane, then restores its prior preference. Ask follow-up drafts survive pane changes and resizing. Composite inputs need a wrapper focus outline so their nested controls do not produce duplicate outlines.

Bible passages use the standard article reader: the same header, summary entry point, bottom reflections and reading settings. Comparison is an optional toolbar icon; chapter navigation, browsing and word study live in its Bible-tools popover, without rearranging the reading column. Publisher attribution and the WEB AI-source disclosure follow the passage in legible 12px fine print. Adding a content source is not permission to hide or replace existing reader features.

Settings controls come from `src/components/settings-controls.ts`, not ad hoc styles:

- `primaryControl`: one per section at most, the action the section exists for.
- `quietControl`: everything else that acts (Check now, Pause, Copy).
- `destructiveControl`, then `confirmControl`: Remove and its confirmation, in place ("Remove this feed? Remove · Keep").
- `textControl`: inline underlined links such as "Details".
- `fieldControl`: text fields.
- `settingsRow`: a hairline-separated list row.

On the desk, the primary action is a solid ink button, Another is a chip, and the rest are quiet underlined text. Use native buttons, links and inputs, and native dialogs for the search picker and protected-focus panels (`useModalDialog` owns Tab containment and focus restoration). Global shortcuts pause while typing or while a modal is open. A button names its action even when it shows only an icon, and delete controls work from keyboard and touch, not just hover.

For the Home reading-source choice, use the visible tab-style radio group beside the finder; keep the selected source visible and support arrow-key navigation. Other compact mutually exclusive desk options may use a non-modal Radix `DropdownMenu.RadioGroup` on the shared `.reader-menu` surface.

## Shared patterns

A new feature reuses these.

- **Saved:** saving is silent and immediate. `SavedMark` (`src/components/in-place.tsx`) fades in at the control that changed, holds 1.6 s and fades away, with no toast. Where the result stays true (a saved article) it holds.
- **This changed:** `ChangeWash` gives a changed row a `--reader-chip` tint for 600 ms (`useChangeWash` in `src/lib/use-timed-flag.ts`). A value present on first render does not wash.
- **Errors:** `InlineError` puts one sentence and Retry where the action was, with a `--danger` dot. The page around it keeps working. Toasts are for background work with no place on screen, and for Undo.
- **Waiting:** a skeleton in the shape of the real layout, never a centred spinner. The pick's skeleton appears after 150 ms. Background checks use `SyncBar` with visible status text: shimmer for an unknown total, solid fill for a measured percentage, and no movement under reduced motion. Sources keeps the overall bar visible while scrolling and shows waiting/checking states beside each feed.

- **Row actions:** library rows keep actions out of the reading column. With a hovering pointer at 1024px and wider, they sit in the right margin beside the row and appear on hover or focus; a saved item keeps a small bookmark on the metadata line. On Saved, the bookmark opens a one-item menu, which is the confirmation. Elsewhere one "⋯" button on the metadata line opens them in a `.reader-menu` (`src/components/library-row-actions.tsx`). A row with margin actions must not clip its overflow, so no `overflow-hidden` or `content-visibility`.
- **Destructive:** a quiet button that turns into a confirmation in place. Deleting an article uses a dialog instead, because the reader must see what goes with it.

Reader loading uses the same column class, heading type, metadata slot, summary position and configured text size/leading as the loaded article. Keep a known heading visible during text delivery; deep links reserve its space. Authentication loading on a reader route uses that same structure but never reveals a remembered private heading before authorization. Desk pick loading reserves the metadata and action row as well as the title. Do not replace these with an unrelated stack of bars.

## Motion

Motion explains a change of place or state and never decorates. The tokens in `globals.css` are the only durations to use:

| Token | Time | Easing | Used for |
| --- | --- | --- | --- |
| `--motion-press` | 90 ms | ease-out | Button and row press |
| `--motion-quick` | 160 ms | `cubic-bezier(0.2, 0.8, 0.2, 1)` | Menus, dimming siblings, the pen tick |
| `--motion-move` | 240 ms | same | Margin notes, a pick sliding in, the reader body arriving |
| `--motion-page` | 320 ms | `cubic-bezier(0.4, 0, 0.2, 1)` | Desk and reader transitions, the title morph |
| `--motion-sweep` | 180 ms | linear | The highlighter sweep |

`--page-duration`, `--page-ease` and `--sweep-duration` are the bare values, for delays and View Transition group durations. Nothing bounces or glows.

**Desk and reader** use React's `<ViewTransition>` through `src/components/view-transition.tsx`, with no hand-written `startViewTransition` on those routes. The App Router bundles the React canary that exports it; the wrapper renders its children unchanged where it is missing, and a browser without View Transitions swaps instantly. Navigations carry a type (`open-article`, `finish-article`) that `globals.css` matches with `:active-view-transition-type()`.

- *Notes Map and List.* `src/app/(desk)/notes/page.tsx` mounts `NotesList` on the first switch to List (`listMounted`) and keeps both sibling views mounted afterward, hiding the inactive one with `content-visibility: hidden`, `inert`, `aria-hidden`, and a `@supports not (content-visibility: hidden)` fallback. Switching views calls `document.startViewTransition` and moves focus inside `updateCallbackDone`, while `globals.css` sets `::view-transition-*` duration and delay to `0s` under `prefers-reduced-motion: reduce`. `NotesList` applies `content-visibility: auto` from the fifth group onward (`offset + index >= 4`, keeping the first four groups eager) with paint-safe padding, and `globals.css` uses `contain: layout style` and `text-wrap: balance` / `pretty` on Notes headings and prose. `NotesGraph` arms up to 14 visible leaves in batches of five through `actions/ideaNeighbours:warm` so clicking a visible leaf swaps the complete tree and detail synchronously with reserved stage, legend, and history heights, and holds the promoted multi-node optimistic graph while semantic neighbours hydrate if an uncached base query returns a single node. `IdeaGraphView` animates centre changes along the clamped pan vector (`travelOffset`) inside `@media (prefers-reduced-motion: no-preference)`: persisting nodes glide with `--motion-page` while scaling `.idea-mark` and shifting `.idea-label`, departing leaves slide out as decorative ghosts, entering leaves arrive from the opposite side, `.idea-edge-trail` traces the walked link, and `.idea-panel-arrive` settles the detail panel upward by 6 px (or fades over 120 ms under `prefers-reduced-motion: reduce`).

- *Opening.* The desk title and the reader heading share the name `article-title-<id>` (`articleTitleName`). The desk writes the title to `src/lib/title-handoff.ts` when Read now is pressed, and the reader draws its heading from that map (`ReaderOpening`) in the same commit, so the morph has a destination while the body loads. A reload or deep link has no map entry and gets no morph. The desk dissolves, the toolbar (its own named group, above the title) fades in, then the body fades in. Only one element per id may be named at a time.
- *Finishing.* Done marks the article finished and pushes the desk with `finish-article`: the reader cross-fades to the desk over `--motion-page`, then the slot slides its next pick in by 16 px (`data-arrival="finish"`).
- *Highlighting.* `src/lib/highlight-sweep.ts` draws throwaway bars in `--highlighter` over a new highlight, line by line in proportion to length, in 180 ms linear. The saved mark is a CSS custom highlight and cannot animate, so the bars hand over to it. The pen tick (`.sidenote-tick`) then fades in.
- Keep `::view-transition { pointer-events: none }` and keep named elements to the title and the toolbar, since named elements are skipped by hit-testing during a transition.

**Reduced motion.** Every motion has a `prefers-reduced-motion: reduce` form, tested in `src/app/motion.test.ts`. Opening is an instant swap with the body fading in over 120 ms. Finishing is a 120 ms cross-fade, and the next pick fades in without sliding. The sweep becomes the final highlight and the tick appears at once. Saved fades in and out over 120 ms. The change wash holds for 600 ms and clears over 120 ms. Errors cross-fade over 120 ms. Nothing the reader needs is hidden behind an animation that has not finished.

## Verification

Before shipping, inspect desktop and mobile together, exercise loading, empty and error states, audit contrast and control names, and inspect the browser console. Perform each motion by hand with reduced motion on and off. The source tests cover behaviour; they do not substitute for rendered layout checks.
