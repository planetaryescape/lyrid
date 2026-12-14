import { ConvexError } from "convex/values";

export const SIGN_IN = "Sign in to your private reader.";
export const PART_MISSING = "That part isn't in this book.";
export const PART_CHANGED =
  "This part has changed. Reopen it to save your place.";
export const STATUS_CHANGED =
  "The reading status changed. Refresh your library before restoring.";

export const ARTICLE_NOT_FOUND = "ARTICLE_NOT_FOUND";
export const BOOK_NOT_FOUND = "BOOK_NOT_FOUND";
export const HIGHLIGHT_NOT_FOUND = "HIGHLIGHT_NOT_FOUND";
export const NOTE_NOT_FOUND = "NOTE_NOT_FOUND";
export const ANNOTATION_NOT_FOUND = "ANNOTATION_NOT_FOUND";
export const ANSWER_NOT_FOUND = "ANSWER_NOT_FOUND";
export const SESSION_NOT_FOUND = "SESSION_NOT_FOUND";

const MISSING = {
  [ARTICLE_NOT_FOUND]: "Article not found",
  [BOOK_NOT_FOUND]: "Book not found",
  [HIGHLIGHT_NOT_FOUND]: "Highlight not found",
  [NOTE_NOT_FOUND]: "Note not found",
  [ANNOTATION_NOT_FOUND]: "Annotation not found",
  [ANSWER_NOT_FOUND]: "Thread not found",
  [SESSION_NOT_FOUND]: "Session not found",
} as const;

export const FINAL_REFUSALS: ReadonlySet<string> = new Set([
  ...Object.keys(MISSING),
  PART_MISSING,
  PART_CHANGED,
  STATUS_CHANGED,
]);

export function missing(code: keyof typeof MISSING) {
  return new ConvexError({ code, message: MISSING[code] });
}
