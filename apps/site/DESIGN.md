# Website design

The website looks and feels like Lyrid's reading desk. It takes its look from [the app's design record](../web/DESIGN.md) and from [Print, pencil and pen](../../docs/design/blueprint/02-design-concept.md). If the app changes its Paper or Night theme, change `styles.css` here too. This file records only what the website adds.

An earlier version with heavy gothic type and bright colour fields did not fit the app. Do not give the website its own palette or display face.

## The first screen is a pile of 1,000 sheets

The first screen is about the moment when read-later apps stop helping: 1,000 articles wait, and each visit starts with all of them.

- `hero/` draws the pile with WebGL2 and no library. There are exactly 1,000 sheets. The sheets show titles from the public Just Reflections newsletter. The lines under each title are drawn, not text.
- `heap.ts` puts each sheet on top of the sheets below it. `scene.ts` moves the sheets, the lamp shadow and the camera. `shaders.ts` lights the paper.
- When the visitor picks a time, the pile becomes one stack and one sheet comes forward. The title and buttons on that sheet are HTML, so a keyboard and a screen reader can use them.
- The pile lifts a little under the pointer. Drawing stops when nothing moves and when the pile is off the screen.
- With reduced motion, the pile changes to the stack at once. Without WebGL2 or JavaScript, `images/pile.webp` shows the pile and a plain sheet shows the article. Capture it again when the pile changes.

## The page is laid out like the reader

- Print sits on the left in Newsreader. Pencil notes sit in a 17rem right margin in DM Sans, joined to their sentence by a hairline. `main.ts` lowers each note to the line it is about. Below 700px, a note goes under its sentence.
- `.spread` is that pair. Use it for anything that has a comment beside it.
- The rail on the left is the article map. `main.ts` builds it from the text on the page. It is decoration, so it is hidden from screen readers and from windows narrower than 1320px.
- The page is Paper. The last section and the footer are Night, through `.lamp`.

## Colour belongs to a hand

- Ink is print and controls. `--pencil` is Lyrid. Note kinds use the app's `--push` and `--support` hues.
- The yellow highlighter marks what a reader would mark: the highlighted line and the visitor's own text selection.

## Type sizes

| Use | Size |
| --- | --- |
| Page title | Newsreader 300, up to 5.75rem |
| Section title | Newsreader 300, up to 3.875rem |
| Print | Newsreader 400, up to 1.625rem |
| Controls and text | DM Sans, 0.9375rem to 1.0625rem |
| Notes | DM Sans, 0.9375rem in pencil |

## Motion

The pile takes about 2.5 seconds to become a stack. Pencil lines draw as their sentence enters the window. With reduced motion, the lines are already drawn.

## Content rules

- The pitch and its notes were written for the page, and the page says so. Every other note, summary and answer is Lyrid's recorded output.
- A margin note is a prompt to check. Never say that Lyrid always finds a fallacy.
- `images/reader-note.webp` and `images/reader-note-phone.webp` are real captures of the web reader. `images/share.png` is a capture of this page. Take it again at 1200 by 630 when the top of the page changes.
