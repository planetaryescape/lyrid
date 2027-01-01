import type { Native } from "@effect/ui-native";
import { alert, body, button, caption, colors } from "../kit";
import type { Action, Details } from "./ShelfCommands";

function confirmQuestion(action: Action, warning: string | null): string {
  switch (action) {
    case "delete":
      return warning ?? "Checking what you saved in it…";
    case "unsave":
      return "Remove this from Saved?";
    case "restore":
      return "Mark it unread? This can reset your reading place.";
    case "archive":
    case "finish":
    case "love":
    case "save":
    case "unlove":
      return "Do this to the whole book?";
  }
}

export function rowPanel<M>(
  h: Native.H<M>,
  panel: {
    readonly details: Details | null;
    readonly busy: boolean;
    readonly problem: string | null;
    readonly warning: string | null;
    readonly confirming: Action | null;
  },
  messages: {
    readonly act: (action: Action) => M;
    readonly confirm: (action: Action) => M;
    readonly cancel: M;
    readonly askDelete: M;
    readonly retry: M;
    readonly close: M;
  },
) {
  const { details, busy, confirming } = panel;
  const choice = (label: string, message: M, danger = false) =>
    button(h, label, message, { disabled: busy, danger });
  return h.view
    .style({
      paddingVertical: 8,
      gap: 4,
      borderBottomWidth: 1,
      borderColor: colors.line,
    })
    .children(
      panel.problem !== null && alert(h, panel.problem),
      details === null && panel.problem === null && caption(h, "Checking…"),
      details === null &&
        panel.problem !== null &&
        choice("Try again", messages.retry),
      busy && caption(h, "Working…"),
      ...(details === null || confirming !== null
        ? []
        : [
            details.saved
              ? choice("Remove from Saved", messages.confirm("unsave"))
              : choice("Save for later", messages.act("save")),
            details.loved
              ? choice("Remove from Loved", messages.act("unlove"))
              : choice("Love", messages.act("love")),
            ...(details.archived
              ? [choice("Mark unread", messages.confirm("restore"))]
              : [
                  choice(
                    "Finish",
                    details.book
                      ? messages.confirm("finish")
                      : messages.act("finish"),
                  ),
                  choice(
                    "Archive",
                    details.book
                      ? messages.confirm("archive")
                      : messages.act("archive"),
                  ),
                ]),
            choice("Delete", messages.askDelete, true),
          ]),
      confirming !== null &&
        body(h, confirmQuestion(confirming, panel.warning)),
      confirming !== null &&
        (confirming !== "delete" || panel.warning !== null) &&
        choice(
          confirming === "delete" ? "Delete for good" : "Yes",
          messages.act(confirming),
          true,
        ),
      confirming !== null && choice("Keep", messages.cancel),
      choice("Close", messages.close),
    );
}
