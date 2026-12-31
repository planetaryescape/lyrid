# Some passages cannot be marked on the original page

Status: open, 2026-12-31. Found on public sites while testing the reading tools.

## What a reader meets

- **A standfirst or a caption that extraction left out.** The page shows the words, but the saved article does not have them. Lyrid refuses the highlight with "That passage isn't in the saved article text." This happened on a Quanta Magazine standfirst.
- **A page that changed after the save.** A mark whose words are gone from the page is not shown there. It stays in the saved copy. There is no action to refresh the saved copy or to move the mark.
- **A mark on a later visit.** Chromium grants access when the reader clicks Lyrid, so marks do not come back by themselves on a new visit.
- **A dot for a line inside a box that scrolls.** The dot can stay on the screen after its line scrolls out of the box. It still opens the correct note.
- **An article with more than 200 notes.** The page shows the newest 200 notes, 200 kept answers and 200 margin notes, and at most 500 marks. The panel does not say that there are more. Lyrid still has all of them.
- **The same words changed in two places at once.** The last save wins. This happens when two tabs edit one note, and when a reader reloads the page during a slow save and edits the same words again before that save arrives. It also happens when a reload hides that a reply was saved, the reader changes the reply, and then edits its older text before the change arrives.
- **A delete that did not reach Lyrid.** Lyrid tries a failed delete again after three seconds. If the reader leaves the page before that, the note is still there on the next visit.
- **A margin note dismissed twice in a few seconds.** If the reader dismisses a note, uses Undo and dismisses it again before the first request fails, the note comes back on the next visit.
- **A kept answer that was removed in Lyrid after a failed save.** If a change to a kept answer did not reach Lyrid and the reader then removes the answer in Lyrid, the next visit in the same browser session keeps it again.
- **A deleted note whose text comes back.** This needs a reload during the first save of a new note, and then a delete of that note. The next new note on the same words in that browser session starts with the deleted text. The reader sees it in the field and can clear it.
- **A new meaning for a kept definition.** If the reader opens a kept definition again and uses **Try again**, the card and the kept answer change. The dictionary keeps its first meaning, because the kept answer does not hold the sentence that identifies the entry.
- **An answer over 12,000 characters.** Lyrid shows it but cannot keep it or use it for a follow-up. Answers stop at about 3,200 tokens, so this is rare.

## What would settle it

- Keep a mark with its quote when the saved text does not have the passage, and show it as a mark on the page only.
- Offer **Update the saved copy** when several marks of one article have no place.
- Ask once for access to a site, and keep a local list of the addresses that have marks.
- Hide a dot when its line is outside the visible part of a box that scrolls.
- Tell the reader when the page shows only a part of the notes, with a link to the article in Lyrid.
- Send the version that each edit started from, and let the server refuse a save that started from an older one.
