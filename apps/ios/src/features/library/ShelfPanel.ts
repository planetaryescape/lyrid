import type { Native } from "@effect/ui-native";
import { Modal, Pressable } from "@effect/ui-native/kit";
import {
  loading,
  problem,
  quietButton,
  symbol,
  text,
  textButton,
} from "../../ui/pieces";
import { theme } from "../../ui/theme";
import { serif, type } from "../../ui/type";
import { sheetSize } from "../../ui/native";
import { sheetBar } from "./libraryPieces";
import type { Action, Details } from "./ShelfCommands";

function confirmation(
  action: Action,
  book: boolean,
  warning: string | null,
): { readonly question: string; readonly answer: string } {
  switch (action) {
    case "delete":
      return {
        question: warning ?? "Checking what you saved in it…",
        answer: book ? "Delete book" : "Delete article",
      };
    case "unsave":
      return {
        question: book
          ? "Remove this book from Saved?"
          : "Remove this article from Saved?",
        answer: "Remove from Saved",
      };
    case "restore":
      return {
        question: book
          ? "Mark the whole book unread? This can reset your chapter progress."
          : "Start this article again? Your notes will stay.",
        answer: "Mark unread",
      };
    case "finish":
      return { question: "Finish the whole book?", answer: "Finish book" };
    case "archive":
    case "love":
    case "save":
    case "unlove":
      return { question: "Archive the whole book?", answer: "Archive book" };
  }
}

export function rowSheet<M>(
  h: Native.H<M>,
  panel: {
    readonly title: string;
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
  const choice = (label: string, icon: string, message: M, danger = false) =>
    Pressable(h, {
      props: { disabled: busy, pressedStyle: { opacity: 0.55 } },
      onPress: message,
    })
      .key(label)
      .prop("accessible", true)
      .prop("role", "button")
      .prop("accessibilityLabel", label)
      .style({ flexDirection: "row", alignItems: "center", gap: 10 })
      .children(
        h.view.style({ width: 28, alignItems: "center" }).children(
          symbol(h, icon, {
            size: 19,
            color: danger ? theme.loud : theme.ink,
          }),
        ),
        h.view
          .style({
            flex: 1,
            minHeight: 50,
            justifyContent: "center",
            borderTopWidth: 1,
            borderColor: theme.separator,
          })
          .children(text(h, label, type.body, danger ? theme.loud : theme.ink)),
      );
  const asked =
    confirming === null
      ? null
      : confirmation(confirming, details?.book === true, panel.warning);
  return Modal(h, {
    presentationStyle: "pageSheet",
    animationType: "slide",
    allowSwipeDismissal: !busy,
    onRequestClose: messages.close,
  }).children(
    h.view.style({ flex: 1, backgroundColor: theme.page }).children(
      sheetSize(h, "half"),
      sheetBar(h, {
        title: "Library",
        cancel: {
          id: "row-close",
          label: "Close",
          disabled: busy,
          onPress: messages.close,
        },
      }),
      h.scroll.style({ flex: 1 }).children(
        h.view.style({ padding: 16, gap: 16 }).children(
          h.view
            .style({
              backgroundColor: theme.surface,
              borderRadius: 26,
              paddingHorizontal: 16,
            })
            .children(
              text(h, panel.title, {
                fontFamily: serif,
                fontSize: 20,
                paddingVertical: 16,
              }),
              ...(details === null || confirming !== null
                ? []
                : [
                    details.saved
                      ? choice(
                          "Remove from Saved",
                          "bookmark.slash",
                          messages.confirm("unsave"),
                        )
                      : choice(
                          "Save for later",
                          "bookmark",
                          messages.act("save"),
                        ),
                    details.loved
                      ? choice(
                          "Remove from Loved",
                          "heart.slash",
                          messages.act("unlove"),
                        )
                      : choice("Love", "heart", messages.act("love")),
                    details.archived
                      ? choice(
                          "Mark unread",
                          "arrow.uturn.backward",
                          messages.confirm("restore"),
                        )
                      : choice(
                          "Archive",
                          "archivebox",
                          details.book
                            ? messages.confirm("archive")
                            : messages.act("archive"),
                        ),
                    !details.archived &&
                      choice(
                        "Finish",
                        "checkmark",
                        details.book
                          ? messages.confirm("finish")
                          : messages.act("finish"),
                      ),
                    !details.bible &&
                      choice("Delete", "trash", messages.askDelete, true),
                  ]),
            ),
          panel.problem !== null &&
            problem(
              h,
              panel.problem,
              details === null ? { onPress: messages.retry } : undefined,
            ),
          details === null &&
            panel.problem === null &&
            loading(h, "Checking your shelves"),
          busy && loading(h, "Updating library"),
          asked !== null && text(h, asked.question),
          asked !== null &&
            confirming !== null &&
            (confirming !== "delete" || panel.warning !== null) &&
            quietButton(h, {
              label: asked.answer,
              onPress: messages.act(confirming),
              disabled: busy,
              danger: true,
            }),
          asked !== null &&
            textButton(h, {
              label: confirming === "delete" ? "Keep" : "Cancel",
              onPress: messages.cancel,
              disabled: busy,
            }),
        ),
      ),
    ),
  );
}
