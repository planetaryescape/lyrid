# The iPhone app can't copy a margin note or step between notes

Status: open. Found 2026-12-14 while adding both to the website reader.

- **No Copy.** The website copies an open margin note as the quoted passage, the note and a link to the article (`apps/web/src/lib/margin-copy.ts`). The margin note sheet of the app (`AnnotationSheet` in `apps/ios/Desk/Annotation.swift`) has no such control.
- **No steps.** The website goes from the open note to the previous or the next one, in the order of the text (`apps/web/src/lib/annotation-steps.ts`). In the app a reader must scroll to find the next mark.

Neither needs a server change. This comes from reading the Swift code. It was not run on a device.
