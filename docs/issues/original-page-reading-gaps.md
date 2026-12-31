# Some passages cannot be marked on the original page

Status: open, 2026-12-31. Found on public sites while testing the reading tools.

## What a reader meets

- **A standfirst or a caption that extraction left out.** The page shows the words, but the saved article does not have them. Lyrid refuses the highlight with "That passage isn't in the saved article text." This happened on a Quanta Magazine standfirst.
- **A page that changed after the save.** A mark whose words are gone from the page is not shown there. It stays in the saved copy. There is no action to refresh the saved copy or to move the mark.
- **A mark on a later visit.** Chromium grants access when the reader clicks Lyrid, so marks do not come back by themselves on a new visit.
- **A dot for a line inside a box that scrolls.** The dot can stay on the screen after its line scrolls out of the box. It still opens the correct note.

## What would settle it

- Keep a mark with its quote when the saved text does not have the passage, and show it as a mark on the page only.
- Offer **Update the saved copy** when several marks of one article have no place.
- Ask once for access to a site, and keep a local list of the addresses that have marks.
- Hide a dot when its line is outside the visible part of a box that scrolls.
